import './inventory-graph.css';
import { linkKind, linkKinds, memoryLinkTypes, yamlLinkTypes } from './link-types.js';
import { forceCenter, forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY } from 'd3-force';

const namespace = 'http://www.w3.org/2000/svg';
const colors = ['#255a50', '#946027', '#526b9a', '#865f86', '#427a87', '#867340', '#9a5757', '#60754c'];
const categoryOrder = ['experience', 'education', 'projects', 'skills', 'certifications', 'languages', 'volunteering', 'awards'];

function svgElement(name, attributes = {}, text) {
  const element = document.createElementNS(namespace, name);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
  if (text !== undefined) element.textContent = text;
  return element;
}

function element(name, text, className) {
  const result = document.createElement(name);
  if (text !== undefined) result.textContent = text;
  if (className) result.className = className;
  return result;
}

function shorten(text, length = 32) {
  return text.length > length ? `${text.slice(0, length - 1)}…` : text;
}

export function initInventoryGraph() {
  const panel = document.querySelector('#inventory-browser');
  const svg = document.querySelector('#inventory-graph');
  const status = document.querySelector('#inventory-status');
  const details = document.querySelector('#inventory-details');
  const search = document.querySelector('#inventory-search');
  const showPrivate = document.querySelector('#inventory-private');
  const reload = document.querySelector('#inventory-refresh');
  const panelToggle = document.querySelector('#inventory-panel-toggle');
  const layout = panel.querySelector('.inventory-layout');
  let data = { nodes: [], edges: [], issues: [] };
  let shownNodes = [];
  let shownEdges = [];
  let selected = null;
  let request = 0;
  let loaded = false;
  let camera = { x: 0, y: 0, width: 800, height: 450 };
  let pan = null;
  let suppressClick = false;
  let simulation = null;
  let positions = new Map();
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  const setCamera = () => svg.setAttribute('viewBox', `${camera.x} ${camera.y} ${camera.width} ${camera.height}`);

  function fit() {
    const rect = svg.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const points = [...positions.values()];
    const left = points.length ? Math.min(...points.map((node) => node.x)) - 100 : -250;
    const right = points.length ? Math.max(...points.map((node) => node.x)) + 100 : 250;
    const top = points.length ? Math.min(...points.map((node) => node.y)) - 80 : -150;
    const bottom = points.length ? Math.max(...points.map((node) => node.y)) + 100 : 150;
    const scale = Math.max((right - left) / rect.width, (bottom - top) / rect.height, 0.7);
    camera = {
      width: rect.width * scale,
      height: rect.height * scale,
      x: (left + right - rect.width * scale) / 2,
      y: (top + bottom - rect.height * scale) / 2,
    };
    setCamera();
  }

  function zoom(factor, anchor = { x: 0.5, y: 0.5 }) {
    const width = camera.width * factor;
    if (width < 100 || width > 30000) return;
    camera.x += (camera.width - width) * anchor.x;
    camera.y += (camera.height - camera.height * factor) * anchor.y;
    camera.width = width;
    camera.height *= factor;
    setCamera();
  }

  function showDetails() {
    details.replaceChildren();
    const node = shownNodes.find((entry) => entry.id === selected);
    if (!node) {
      details.append(element('span', 'EXPLORE THE CONNECTIONS', 'eyebrow'), element('h3', 'A dot, a story.'), element('p', 'Click a dot or focus it and press Enter to inspect its facts and connected IDs. Search by name, ID, or category to focus the graph.'));
      return;
    }
    const fromMemory = data.source === 'memory';
    details.append(element('span', node.category.toUpperCase(), 'eyebrow'), element('h3', node.label), element('code', node.id), element('p', `${fromMemory ? (node.kind === 'skill' ? 'Skill' : 'Memory entry') : node.file} · ${node.entry.visibility === 'private' ? 'Private' : 'Public'}`));
    const connections = shownEdges.filter((edge) => edge.source === node.id || edge.target === node.id);
    details.append(element('h4', `Connections (${connections.length})`));
    const list = element('ul');
    for (const edge of connections) {
      const outgoing = edge.source === node.id;
      const otherId = outgoing ? edge.target : edge.source;
      const other = shownNodes.find((entry) => entry.id === otherId);
      const item = element('li');
      const kind = linkKind(edge.kind).label;
      const button = element('button', `${outgoing ? `${kind} →` : `${kind} from ←`} ${other.label}`, 'text-button');
      button.type = 'button';
      button.addEventListener('click', () => select(otherId));
      item.append(button);
      list.append(item);
    }
    details.append(list);
    if (!connections.length) details.append(element('p', 'No connections in the current view.'));
    if (fromMemory) {
      // The memory editor fills this in with the entry's facts, links and edit controls.
      const holder = element('div');
      holder.id = 'memory-detail';
      details.append(holder);
      return;
    }
    details.append(element('h4', 'Recorded facts'));
    const fields = element('dl');
    for (const [key, value] of Object.entries(node.entry)) {
      if (['id', 'related_ids', 'evidence_ids', 'sources'].includes(key)) continue;
      fields.append(element('dt', key.replaceAll('_', ' ')));
      const fact = element('dd');
      if (value !== null && typeof value === 'object') fact.append(element('pre', JSON.stringify(value, null, 2)));
      else fact.textContent = value === null ? 'Unknown' : String(value);
      fields.append(fact);
    }
    details.append(fields, element('p', 'Supporting sources are not opened or rendered. A link alone does not establish evidence.', 'inventory-caution'));
  }

  function showSidePanel(open) {
    layout.classList.toggle('panel-closed', !open);
    panelToggle.setAttribute('aria-expanded', String(open));
  }

  // A dot chosen by the user shows its details, even if the side panel was closed.
  function choose(id) {
    showSidePanel(true);
    select(id);
  }

  function select(id) {
    selected = id;
    highlight(id);
    showDetails();
    window.dispatchEvent(new CustomEvent('inventory:selected', { detail: { id: shownNodes.some((node) => node.id === id) ? id : null, source: data.source || 'yaml' } }));
  }

  function highlight(id) {
    const connected = new Set([id]);
    for (const edge of shownEdges) {
      if (edge.source === id) connected.add(edge.target);
      if (edge.target === id) connected.add(edge.source);
    }
    for (const node of svg.querySelectorAll('.inventory-node')) {
      node.classList.toggle('is-selected', node.dataset.id === selected);
      node.classList.toggle('is-dimmed', Boolean(id) && !connected.has(node.dataset.id));
      node.setAttribute('aria-pressed', String(node.dataset.id === selected));
    }
    for (const edge of svg.querySelectorAll('.inventory-edge')) {
      edge.classList.toggle('is-dimmed', Boolean(id) && edge.dataset.source !== id && edge.dataset.target !== id);
    }
  }

  function drawLinkLegend() {
    const legend = document.querySelector('#inventory-link-legend');
    legend.replaceChildren(...(data.source === 'memory' ? memoryLinkTypes : yamlLinkTypes).map((kind) => {
      const item = element('span', linkKind(kind).label);
      item.className = 'legend-item';
      item.dataset.kind = kind;
      const sample = svgElement('svg', { width: '34', height: '10', 'aria-hidden': 'true', class: 'legend-sample' });
      sample.append(svgElement('path', { d: 'M 1 5 L 33 5', class: `legend-line ${kind}` }));
      item.prepend(sample);
      return item;
    }));
    const memory = data.source === 'memory';
    document.querySelector('#inventory-badge').textContent = memory ? 'Career memory · edits need your approval' : 'Read-only · force-directed graph';
    document.querySelector('#inventory-footer').textContent = memory
      ? 'Memory database · profile contacts excluded · nothing changes until you approve a shown diff.'
      : 'Read-only · agent/inventory · profile contacts excluded · nothing is saved or uploaded.';
  }

  function draw() {
    simulation?.stop();
    const available = data.nodes.filter((node) => showPrivate.checked || node.entry.visibility !== 'private');
    const availableIds = new Set(available.map((node) => node.id));
    const edges = data.edges.filter((edge) => availableIds.has(edge.source) && availableIds.has(edge.target));
    const query = search.value.trim().toLocaleLowerCase();
    const matches = available.filter((node) => `${node.label} ${node.id} ${node.category}`.toLocaleLowerCase().includes(query));
    const matchIds = new Set(matches.map((node) => node.id));
    const included = new Set(matchIds);
    for (const edge of edges) {
      if (matchIds.has(edge.source)) included.add(edge.target);
      if (matchIds.has(edge.target)) included.add(edge.source);
    }
    shownNodes = available.filter((node) => included.has(node.id));
    shownEdges = edges.filter((edge) => included.has(edge.source) && included.has(edge.target));
    if (!shownNodes.some((node) => node.id === selected)) selected = null;
    svg.replaceChildren();
    const definitions = svgElement('defs');
    for (const [kind, { color }] of Object.entries(linkKinds)) {
      const marker = svgElement('marker', { id: `inventory-arrow-${kind}`, viewBox: '0 0 10 10', refX: '9', refY: '5', markerWidth: '7', markerHeight: '7', orient: 'auto-start-reverse' });
      marker.append(svgElement('path', { d: 'M 0 0 L 10 5 L 0 10 z', fill: color }));
      definitions.append(marker);
    }
    svg.append(definitions);
    const categories = [...new Set(shownNodes.map((node) => node.category))].sort((a, b) => {
      const rank = (category) => categoryOrder.includes(category) ? categoryOrder.indexOf(category) : categoryOrder.length;
      return rank(a) - rank(b) || a.localeCompare(b);
    });
    const categoryColor = (category) => colors[(categoryOrder.includes(category) ? categoryOrder.indexOf(category) : categories.indexOf(category)) % colors.length];
    drawLinkLegend();
    const legend = document.querySelector('#inventory-categories');
    legend.replaceChildren(...categories.map((category) => {
      const item = element('span', category);
      const dot = element('i');
      dot.style.backgroundColor = categoryColor(category);
      item.prepend(dot);
      return item;
    }));
    const previous = positions;
    positions = new Map(shownNodes.map((node) => {
      const old = previous.get(node.id);
      return [node.id, { id: node.id, ...(old ? { x: old.x, y: old.y } : {}) }];
    }));
    const links = [];
    for (const edge of shownEdges) {
      const line = svgElement('path', { class: `inventory-edge ${edge.kind}`, 'data-source': edge.source, 'data-target': edge.target, 'marker-end': `url(#inventory-arrow-${edge.kind})` });
      line.append(svgElement('title', {}, `${edge.source} → ${edge.target} (${edge.kind})`));
      svg.append(line);
      links.push({ ...edge, element: line });
    }
    const groups = [];
    for (const node of shownNodes) {
      const degree = shownEdges.filter((edge) => edge.source === node.id || edge.target === node.id).length;
      const point = positions.get(node.id);
      point.radius = 7 + Math.min(8, degree * 1.5);
      const group = svgElement('g', { class: 'inventory-node', 'data-id': node.id, role: 'button', tabindex: '0', 'aria-label': `${node.label} (${node.id})`, 'aria-pressed': 'false' });
      group.append(svgElement('title', {}, `${node.label}\n${node.id}${node.entry.visibility === 'private' ? '\nPrivate entry' : ''}`));
      group.append(svgElement('rect', { x: '-60', y: '-20', width: '120', height: '62', fill: 'transparent' }));
      group.append(svgElement('circle', { r: point.radius, fill: categoryColor(node.category) }));
      group.append(svgElement('text', { x: '0', y: '29', 'text-anchor': 'middle', class: 'inventory-node-label' }, shorten(node.label, 24)));
      if (node.entry.visibility === 'private') group.append(svgElement('text', { x: '0', y: '42', 'text-anchor': 'middle', class: 'inventory-private-label' }, 'PRIVATE'));
      group.addEventListener('click', () => { if (!suppressClick) choose(node.id); });
      group.addEventListener('pointerenter', () => { if (!pan) highlight(node.id); });
      group.addEventListener('pointerleave', () => highlight(selected));
      group.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          choose(node.id);
        }
      });
      svg.append(group);
      groups.push({ element: group, point });
    }
    function updatePositions() {
      for (const { element, point } of groups) element.setAttribute('transform', `translate(${point.x} ${point.y})`);
      for (const link of links) {
        const from = positions.get(typeof link.source === 'string' ? link.source : link.source.id);
        const to = positions.get(typeof link.target === 'string' ? link.target : link.target.id);
        if (from === to) {
          link.element.setAttribute('d', `M ${from.x - 7} ${from.y} C ${from.x - 65} ${from.y - 65}, ${from.x + 65} ${from.y - 65}, ${from.x + 13} ${from.y - 3}`);
          continue;
        }
        const dx = to.x - from.x;
        const dy = to.y - from.y;
        const distance = Math.hypot(dx, dy) || 1;
        const offset = linkKind(link.kind).offset;
        link.element.setAttribute('d', `M ${from.x + dx / distance * from.radius} ${from.y + dy / distance * from.radius} Q ${(from.x + to.x) / 2 - dy / distance * offset} ${(from.y + to.y) / 2 + dx / distance * offset} ${to.x - dx / distance * (to.radius + 5)} ${to.y - dy / distance * (to.radius + 5)}`);
      }
    }
    simulation = forceSimulation([...positions.values()])
      .force('links', forceLink(links.filter((link) => link.source !== link.target)).id((node) => node.id).distance(130).strength(0.35))
      .force('charge', forceManyBody().strength(-450))
      .force('collide', forceCollide(48))
      .force('center', forceCenter(0, 0).strength(0.06))
      .force('x', forceX(0).strength(0.035))
      .force('y', forceY(0).strength(0.035))
      .alphaDecay(0.035)
      .on('tick', updatePositions)
      .stop();
    simulation.tick(reducedMotion.matches ? 180 : 50);
    updatePositions();
    if (!reducedMotion.matches && shownNodes.length) simulation.alpha(0.25).restart();
    if (!shownNodes.length) svg.append(svgElement('text', { x: '0', y: '0', 'text-anchor': 'middle', class: 'inventory-empty' }, data.nodes.length ? 'No entries match this view.' : 'No readable inventory entries yet.'));
    const hidden = data.nodes.length - available.length;
    status.textContent = `${shownNodes.length} entries · ${shownEdges.length} connections${query ? ` · ${matches.length} search matches + their neighbors` : ''}${hidden ? ` · ${hidden} private entries hidden` : ''}${data.issues.length ? ` · ${data.issues.length} inventory issues (see below)` : ''}`;
    select(selected);
    fit();
  }

  async function load({ keep = false } = {}) {
    const current = ++request;
    loaded = false;
    simulation?.stop();
    positions = new Map();
    data = { nodes: [], edges: [], issues: [] };
    shownNodes = [];
    shownEdges = [];
    if (!keep) selected = null;
    svg.replaceChildren();
    details.replaceChildren();
    document.querySelector('#inventory-issues').hidden = true;
    status.textContent = 'Loading local inventory…';
    reload.disabled = true;
    try {
      const response = await fetch('/__cv-preview/inventory', { cache: 'no-store', headers: { 'X-CV-Studio': 'memory' } });
      if (!response.headers.get('content-type')?.includes('application/json')) throw new Error('Inventory is available with npm run dev or npm run preview, not a standalone static page.');
      const result = await response.json();
      if (current !== request) return;
      if (!response.ok) throw new Error(result.error || 'Inventory could not be loaded.');
      data = result;
      loaded = true;
      window.dispatchEvent(new CustomEvent('inventory:loaded', { detail: { data } }));
      const issues = document.querySelector('#inventory-issues');
      issues.hidden = !data.issues.length;
      issues.querySelector('summary').textContent = `Inventory issues (${data.issues.length})`;
      issues.querySelector('ul').replaceChildren(...data.issues.map((issue) => element('li', issue)));
      draw();
      if (panel.hidden) simulation?.stop();
    } catch (error) {
      if (current === request) {
        status.textContent = error.message;
        window.dispatchEvent(new CustomEvent('inventory:loaded', { detail: { data: null } }));
      }
    } finally {
      if (current === request) reload.disabled = false;
    }
  }

  window.addEventListener('studio:workspace', ({ detail }) => {
    const inventory = detail.workspace === 'inventory';
    stopPan();
    if (inventory) {
      if (!loaded && !reload.disabled) load();
      else if (loaded) { fit(); if (!reducedMotion.matches && simulation.alpha() > simulation.alphaMin()) simulation.restart(); }
    } else {
      simulation?.stop();
    }
  });
  reload.addEventListener('click', () => load());
  panelToggle.addEventListener('click', () => showSidePanel(layout.classList.contains('panel-closed')));
  window.addEventListener('inventory:reload', ({ detail }) => { if (detail?.select) selected = detail.select; load({ keep: true }); });
  search.addEventListener('input', () => { if (loaded) draw(); });
  showPrivate.addEventListener('change', () => { if (loaded) draw(); });
  document.querySelector('#inventory-fit').addEventListener('click', fit);
  document.querySelector('#inventory-zoom-in').addEventListener('click', () => zoom(0.75));
  document.querySelector('#inventory-zoom-out').addEventListener('click', () => zoom(1 / 0.75));
  svg.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    suppressClick = false;
    const target = event.target.closest('.inventory-node');
    const node = target ? positions.get(target.dataset.id) : null;
    pan = { id: event.pointerId, x: event.clientX, y: event.clientY, camera: { ...camera }, node, start: node ? { x: node.x, y: node.y } : null };
    if (node) { node.fx = node.x; node.fy = node.y; }
  });
  svg.addEventListener('pointermove', (event) => {
    if (!pan || event.pointerId !== pan.id) return;
    const dx = event.clientX - pan.x;
    const dy = event.clientY - pan.y;
    if (Math.hypot(dx, dy) < 4 && !suppressClick) return;
    if (!suppressClick) svg.setPointerCapture(event.pointerId);
    suppressClick = true;
    const rect = svg.getBoundingClientRect();
    if (pan.node) {
      pan.node.fx = pan.start.x + dx * camera.width / rect.width;
      pan.node.fy = pan.start.y + dy * camera.height / rect.height;
      simulation.alphaTarget(0.2).restart();
    } else {
      camera.x = pan.camera.x - dx * camera.width / rect.width;
      camera.y = pan.camera.y - dy * camera.height / rect.height;
      setCamera();
    }
  });
  const stopPan = () => {
    if (pan?.node) {
      pan.node.fx = null;
      pan.node.fy = null;
      simulation.alphaTarget(0);
      if (reducedMotion.matches) { simulation.stop().tick(180); simulation.on('tick')(); }
    }
    pan = null;
  };
  svg.addEventListener('pointerup', stopPan);
  svg.addEventListener('pointercancel', stopPan);
  svg.addEventListener('lostpointercapture', stopPan);
  svg.addEventListener('wheel', (event) => {
    event.preventDefault();
    const rect = svg.getBoundingClientRect();
    zoom(Math.exp(Math.max(-0.25, Math.min(0.25, event.deltaY * 0.002))), { x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height });
  }, { passive: false });
  new ResizeObserver(() => { if (!panel.hidden && loaded) fit(); }).observe(svg);
}
