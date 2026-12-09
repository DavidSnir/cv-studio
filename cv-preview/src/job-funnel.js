import './job-funnel.css';
import { jobsApi } from './jobs-api.js';

// The job board funnel: every saved Indeed and LinkedIn posting, and which filter removes each one.
// Counts come from Job Hub (job-hub/src/job_hub/boards.py funnel); this file only draws them.
const svgNs = 'http://www.w3.org/2000/svg';
const POLL_MS = 10_000;
const WIDTH = 960;
const NODE_W = 14;
const COLUMNS = [16, 262, 508, 754];
const TOP = 64;
const BODY = 230;
const GAP = 8;
const MIN_H = 3;

// Each step keeps the postings that pass and sends the rest to its drop nodes.
const STEPS = [
  { keep: 'Not a senior title', drops: [['senior', 'Senior, lead or manager title'], ['graded', 'Graded title (II, III, IV)']] },
  { keep: 'Level fits', drops: [['years', 'Asks for more than 2 years'], ['degree', 'Requires a PhD']] },
  { keep: 'Matches', drops: [['off_topic', 'Not software, DevOps or AI work']] },
];
const NAMES = Object.fromEntries(STEPS.flatMap((step) => step.drops));
const SITE_NAMES = { indeed: 'Indeed', linkedin: 'LinkedIn' };
const WINDOWS = [[24, 'Past 24 hours'], [168, 'Past 7 days'], [0, 'All saved']];

const html = (tag, text, className) => {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
};
const svg = (tag, attributes = {}, parent) => {
  const element = document.createElementNS(svgNs, tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  parent?.append(element);
  return element;
};
const percent = (count, total) => (total ? `${Math.round((count / total) * 100)}%` : '0%');
const safeLink = (value) => {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password ? parsed.href : null;
  } catch { return null; }
};

const STAGES = ['senior', 'graded', 'years', 'degree', 'off_topic', 'match'];
/** A count the server did not send, or sent as something else, is 0: an older page never shows NaN. */
export function cleanCounts(counts) {
  return Object.fromEntries(STAGES.map((stage) => [stage, Math.max(0, Math.floor(Number(counts?.[stage])) || 0)]));
}

/** Pure layout: where every node and ribbon goes for these counts. */
export function layout(counts, total) {
  const scale = total ? BODY / total : 0;
  const height = (count) => (count > 0 ? Math.max(count * scale, MIN_H) : 0);
  const nodes = [];
  const ribbons = [];
  // Heights add up from the end, so every ribbon leaves and arrives with the same thickness.
  const kept = [];
  kept[STEPS.length] = height(counts.match);
  for (let index = STEPS.length - 1; index >= 0; index -= 1) {
    kept[index] = kept[index + 1] + STEPS[index].drops.reduce((sum, [stage]) => sum + height(counts[stage]), 0);
  }
  const remaining = [];
  let left = total;
  remaining[0] = total;
  STEPS.forEach((step, index) => {
    left -= step.drops.reduce((sum, [stage]) => sum + counts[stage], 0);
    remaining[index + 1] = left;
  });
  nodes.push({ id: 'main0', x: COLUMNS[0], y: TOP, h: kept[0], count: total, name: 'Found on job boards', kind: 'main' });
  let bottom = TOP + kept[0];
  STEPS.forEach((step, index) => {
    const from = COLUMNS[index] + NODE_W;
    const to = COLUMNS[index + 1];
    const middle = (from + to) / 2;
    const target = `main${index + 1}`;
    const final = index === STEPS.length - 1;
    nodes.push({
      id: target, x: to, y: TOP, h: kept[index + 1], count: remaining[index + 1], name: step.keep,
      kind: 'main', stage: final ? 'match' : undefined,
    });
    const ribbon = (id, y0, y1, thickness, kind) => {
      const d = `M${from} ${y0} C${middle} ${y0},${middle} ${y1},${to} ${y1} L${to} ${y1 + thickness} C${middle} ${y1 + thickness},${middle} ${y0 + thickness},${from} ${y0 + thickness} Z`;
      ribbons.push({ id, d, kind, h: thickness });
    };
    ribbon(`r-main${index}-${target}`, TOP, TOP, kept[index + 1], 'keep');
    let source = TOP + kept[index + 1];
    let destination = TOP + kept[index + 1] + (kept[index + 1] ? GAP : 0);
    for (const [stage, name] of step.drops) {
      const thickness = height(counts[stage]);
      nodes.push({ id: `drop-${stage}`, x: to, y: destination, h: thickness, count: counts[stage], name, kind: 'drop', stage });
      ribbon(`r-main${index}-${stage}`, source, destination, thickness, 'drop');
      source += thickness;
      destination += thickness + (thickness ? GAP : 0);
      bottom = Math.max(bottom, destination);
    }
  });
  return { nodes, ribbons, height: Math.ceil(bottom + 24) };
}

export function initJobFunnel() {
  const section = document.querySelector('#job-funnel');
  if (!section) return { refresh() {} };
  const chart = section.querySelector('#jf-chart');
  const pill = section.querySelector('#jf-live');
  const stamp = section.querySelector('#jf-updated');
  const fresh = section.querySelector('#jf-new');
  const windowRow = section.querySelector('#jf-window');
  const table = section.querySelector('#jf-table tbody');
  const list = section.querySelector('#jf-list');
  const tip = section.querySelector('#jf-tip');
  const empty = section.querySelector('#jf-empty');

  let hours = 24;
  let data = null;
  let selected = null;
  let timer = null;
  let active = false;
  let sequence = 0;
  let lastTotal = null;
  let freshTimer = null;
  const drawn = new Map();
  let root = null;
  let flows = null;
  let blocks = null;
  let labels = null;

  function ensureCanvas() {
    if (root) return;
    root = svg('svg', { viewBox: `0 0 ${WIDTH} 320`, role: 'img', 'aria-label': 'Flow of job board postings through the filters', class: 'jf-svg' }, chart);
    flows = svg('g', { class: 'jf-flows' }, root);
    blocks = svg('g', { class: 'jf-nodes' }, root);
    labels = svg('g', { class: 'jf-labels' }, root);
  }

  function showTip(event, key, node) {
    const samples = node.stage ? data.samples[node.stage] || [] : [];
    tip.replaceChildren(html('strong', String(node.count)), html('span', ` ${node.name}`),
      html('small', `${percent(node.count, data.total)} of ${data.total} found`));
    for (const sample of samples.slice(0, 3)) {
      const row = html('small', sample.title, 'jf-tip-row');
      row.dir = 'auto';
      tip.append(row);
    }
    tip.hidden = false;
    const box = section.getBoundingClientRect();
    const x = Math.min(event.clientX - box.left + 14, box.width - 250);
    tip.style.left = `${Math.max(8, x)}px`;
    tip.style.top = `${event.clientY - box.top + 14}px`;
    for (const [id, parts] of drawn) parts.rect?.classList.toggle('is-hot', id === key);
  }
  function hideTip() {
    tip.hidden = true;
    for (const parts of drawn.values()) parts.rect?.classList.remove('is-hot');
  }

  function pick(node) {
    if (!node.stage) return;
    selected = selected === node.stage ? null : node.stage;
    renderList();
    for (const [id, parts] of drawn) parts.rect?.classList.toggle('is-picked', id === `drop-${selected}` || (selected === 'match' && id === 'main3'));
  }

  function renderList() {
    list.replaceChildren();
    list.hidden = !selected;
    if (!selected || !data) return;
    const items = data.samples[selected] || [];
    const name = selected === 'match' ? 'Matches' : NAMES[selected];
    list.append(html('h3', `${name} · ${data.counts[selected]}`));
    if (!items.length) list.append(html('p', 'Nothing here right now.', 'js-note'));
    const rows = html('ul');
    for (const item of items) {
      const entry = html('li');
      const title = html('span', item.title, 'jf-title');
      title.dir = 'auto';
      entry.append(title, html('small', [item.company, SITE_NAMES[item.source], item.experience && `asks ${item.experience}`, selected === 'match' && !item.junior && 'level not stated'].filter(Boolean).join(' · ')));
      const href = safeLink(item.job_url);
      if (href) {
        const link = html('a', 'Open posting');
        link.href = href; link.target = '_blank'; link.rel = 'noopener noreferrer';
        entry.append(link);
      }
      rows.append(entry);
    }
    list.append(rows);
    if (data.counts[selected] > items.length) list.append(html('p', `Showing the first ${items.length}.`, 'js-note'));
  }

  function draw() {
    ensureCanvas();
    const { nodes, ribbons, height } = layout(data.counts, data.total);
    root.setAttribute('viewBox', `0 0 ${WIDTH} ${height}`);
    for (const ribbon of ribbons) {
      let parts = drawn.get(ribbon.id);
      if (!parts) {
        parts = { path: svg('path', { class: `jf-ribbon is-${ribbon.kind}` }, flows) };
        drawn.set(ribbon.id, parts);
      }
      parts.path.style.d = `path("${ribbon.d}")`;
      parts.path.setAttribute('d', ribbon.d);
      parts.path.style.opacity = ribbon.h ? '' : '0';
    }
    for (const node of nodes) {
      let parts = drawn.get(node.id);
      if (!parts) {
        const rect = svg('rect', { width: NODE_W, rx: 3, class: `jf-node is-${node.kind}`, tabindex: node.stage ? 0 : -1 }, blocks);
        const count = svg('text', { class: 'jf-count' }, labels);
        const name = svg('text', { class: 'jf-name' }, labels);
        parts = { rect, count, name, shown: 0 };
        drawn.set(node.id, parts);
        rect.addEventListener('pointermove', (event) => showTip(event, node.id, parts.node));
        rect.addEventListener('pointerleave', hideTip);
        rect.addEventListener('focus', () => { const box = rect.getBoundingClientRect(); showTip({ clientX: box.right, clientY: box.top }, node.id, parts.node); });
        rect.addEventListener('blur', hideTip);
        rect.addEventListener('click', () => pick(parts.node));
        rect.addEventListener('keydown', (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); pick(parts.node); } });
      }
      parts.node = node;
      parts.rect.setAttribute('x', node.x);
      parts.rect.style.y = `${node.y}px`;
      parts.rect.style.height = `${node.h}px`;
      parts.rect.setAttribute('y', node.y);
      parts.rect.setAttribute('height', node.h);
      parts.rect.style.opacity = node.h ? '' : '0';
      parts.rect.style.pointerEvents = node.h ? '' : 'none';
      parts.rect.setAttribute('aria-label', `${node.name}: ${node.count} of ${data.total}`);
      parts.rect.toggleAttribute('data-empty', !node.h);
      const above = node.kind === 'main';
      const x = above ? node.x : node.x + NODE_W + 8;
      const y = above ? TOP - 30 : node.y + Math.max(node.h / 2, 8) - 2;
      for (const [text, size] of [[parts.count, 0], [parts.name, 1]]) {
        text.setAttribute('x', x);
        text.setAttribute('y', above ? y + size * 18 : y + size * 14);
        text.style.opacity = node.h || above ? '' : '0';
      }
      parts.name.textContent = node.name;
      tween(parts, node.count);
    }
  }

  function tween(parts, to) {
    const from = parts.shown;
    parts.shown = to;
    if (from === to || matchMedia('(prefers-reduced-motion: reduce)').matches) { parts.count.textContent = String(to); return; }
    const started = performance.now();
    const step = (now) => {
      const progress = Math.min(1, (now - started) / 600);
      parts.count.textContent = String(Math.round(from + (to - from) * progress));
      if (progress < 1 && parts.shown === to) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  function drawTable() {
    table.replaceChildren();
    const rows = [['Found on job boards', data.total], ...STEPS.flatMap((step) => step.drops.map(([stage, name]) => [`Removed: ${name}`, data.counts[stage]])), ['Matches', data.counts.match]];
    for (const [name, count] of rows) {
      const row = html('tr');
      row.append(html('td', name), html('td', String(count)), html('td', percent(count, data.total)));
      table.append(row);
    }
  }

  function setLive(state) {
    pill.dataset.state = state;
    pill.textContent = state === 'live' ? 'Live' : state === 'paused' ? 'Paused' : 'Offline';
  }

  async function load() {
    const mine = ++sequence;
    chart.classList.add('is-loading');
    try {
      const next = await jobsApi(`/funnel?hours=${hours}`);
      if (mine !== sequence) return;
      const counts = cleanCounts(next.counts);
      data = { ...next, counts, total: Object.values(counts).reduce((sum, value) => sum + value, 0), samples: next.samples || {} };
      empty.hidden = data.total > 0;
      chart.hidden = data.total === 0;
      if (data.total > 0) draw();
      drawTable();
      renderList();
      stamp.textContent = `Updated ${new Date().toLocaleTimeString()}`;
      if (lastTotal !== null && data.total > lastTotal) {
        fresh.textContent = `+${data.total - lastTotal} new`;
        fresh.hidden = false;
        clearTimeout(freshTimer);
        freshTimer = setTimeout(() => { fresh.hidden = true; }, 8000);
      }
      lastTotal = data.total;
      setLive(active ? 'live' : 'paused');
    } catch (error) {
      if (mine === sequence) { setLive('offline'); stamp.textContent = error.message; }
    } finally {
      if (mine === sequence) chart.classList.remove('is-loading');
    }
  }

  function schedule() {
    clearTimeout(timer);
    if (!active || document.hidden) return;
    timer = setTimeout(async () => { await load(); schedule(); }, POLL_MS);
  }
  function start() {
    if (active) return;
    active = true;
    load().then(schedule);
  }
  function stop() {
    active = false;
    clearTimeout(timer);
    if (data) setLive('paused');
  }

  for (const [value, label] of WINDOWS) {
    const button = html('button', label);
    button.type = 'button';
    button.setAttribute('aria-pressed', String(value === hours));
    button.addEventListener('click', () => {
      hours = value; lastTotal = null; selected = null;
      for (const other of windowRow.children) other.setAttribute('aria-pressed', String(other === button));
      load();
    });
    windowRow.append(button);
  }
  window.addEventListener('studio:workspace', ({ detail }) => (detail.workspace === 'jobs' ? start() : stop()));
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { clearTimeout(timer); if (active) setLive('paused'); } else if (active) { setLive('live'); load().then(schedule); }
  });
  return { refresh: () => { if (active) load(); } };
}
