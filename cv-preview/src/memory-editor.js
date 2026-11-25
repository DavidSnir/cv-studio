import './memory-editor.css';
import { linkKind, memoryLinkTypes } from './link-types.js';

// Editor for career memory. Every edit is proposed to the server, shown to the user as a diff,
// and saved only after the user approves it. The graph (inventory-graph.js) owns the data and
// the selection; the two talk through window events.
const factKinds = ['contribution', 'outcome', 'responsibility', 'problem', 'context', 'role', 'method', 'coursework', 'activity', 'description', 'other'];
const scopes = ['style', 'never_claim', 'ordering', 'wording'];
const baseCategories = ['education', 'experience', 'project', 'certification', 'language', 'volunteering', 'award'];

function el(name, text, className) {
  const result = document.createElement(name);
  if (text !== undefined) result.textContent = text;
  if (className) result.className = className;
  return result;
}

function button(text, onClick, { label, className = 'button button-secondary memory-small' } = {}) {
  const result = el('button', text, className);
  result.type = 'button';
  if (label) result.setAttribute('aria-label', label);
  result.addEventListener('click', onClick);
  return result;
}

// Drop empty values; a record's missing optional fields become their defaults on the server.
const clean = (record) => Object.fromEntries(Object.entries(record).filter(([, value]) => value !== null && value !== undefined && value !== ''));

async function api(route, body) {
  const response = await fetch(`/__cv-preview/memory${route}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'X-CV-Studio': 'memory', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    cache: 'no-store',
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  let result;
  try { result = await response.json(); } catch { throw new Error('Memory could not be reached.'); }
  return { ok: response.ok, status: response.status, result };
}

export function initMemoryEditor() {
  const section = document.querySelector('#memory-editor');
  const heading = document.querySelector('#memory-editor-heading');
  const note = document.querySelector('#memory-editor-note');
  const controls = document.querySelector('#memory-editor-controls');
  const preferenceList = document.querySelector('#memory-preferences');
  const form = document.querySelector('#memory-form');
  const dialog = document.querySelector('#memory-confirm');
  const diff = document.querySelector('#memory-diff');
  const warnings = document.querySelector('#memory-warnings');
  const confirmError = document.querySelector('#memory-confirm-error');
  const approve = document.querySelector('#memory-approve');
  const discard = document.querySelector('#memory-discard');
  const message = document.querySelector('#memory-message');
  let data = null;
  let selected = null;
  let detailRequest = 0;
  let opener = null;
  let proposal = null;
  let busy = false;
  let keepMessage = false; // the reload after a save must not clear its "Saved" message

  const nodes = () => data?.nodes ?? [];
  const labelOf = (id) => nodes().find((node) => node.id === id)?.label || id;

  function restoreFocus() {
    (opener?.isConnected ? opener : heading).focus();
    opener = null;
  }

  // ---- Proposal review dialog -------------------------------------------------------------
  function showReview(result) {
    // Never replace a review that is already on screen: close the newcomer instead.
    if (proposal) {
      api('/discard', { proposal_id: result.id }).catch(() => {});
      return;
    }
    proposal = result;
    diff.textContent = result.diff;
    const list = warnings.querySelector('ul');
    list.replaceChildren(...result.warnings.map((warning) => el('li', `${warning.code}: ${warning.message}`)));
    warnings.hidden = !result.warnings.length;
    confirmError.hidden = true;
    approve.disabled = false;
    discard.disabled = false;
    dialog.showModal();
    diff.focus();
  }

  async function closeReview({ discardProposal }) {
    const current = proposal;
    proposal = null;
    if (dialog.open) dialog.close();
    if (discardProposal && current) await api('/discard', { proposal_id: current.id }).catch(() => {});
    restoreFocus();
  }

  approve.addEventListener('click', async () => {
    if (!proposal || busy) return;
    busy = true;
    approve.disabled = true;
    discard.disabled = true;
    try {
      const { ok, result } = await api('/commit', { proposal_id: proposal.id });
      if (!ok) {
        // A stale or closed proposal cannot be approved; the user discards it and edits again.
        confirmError.textContent = `${result.error || 'The change could not be saved.'} Discard this review and make the change again.`;
        confirmError.hidden = false;
        discard.disabled = false;
        discard.focus();
        return;
      }
      proposal = null;
      dialog.close();
      form.hidden = true;
      message.textContent = `Saved ${result.changeIds.length} change${result.changeIds.length === 1 ? '' : 's'} to memory.`;
      keepMessage = true;
      window.dispatchEvent(new CustomEvent('inventory:reload', { detail: { select: selected } }));
      restoreFocus();
    } catch (error) {
      confirmError.textContent = `${error.message} Discard this review and try again.`;
      confirmError.hidden = false;
      discard.disabled = false;
      discard.focus();
    } finally { busy = false; }
  });
  discard.addEventListener('click', () => { if (!busy) closeReview({ discardProposal: true }); });
  // Escape means "do not save": discard the proposal rather than leave it open.
  dialog.addEventListener('cancel', (event) => { event.preventDefault(); if (!busy) closeReview({ discardProposal: true }); });

  // Propose a change; on success the user reviews the diff, on rejection the errors show in `onError`.
  async function propose(changes, onError, note = undefined) {
    onError('');
    try {
      const { result } = await api('/propose', { changes, ...(note ? { note } : {}) });
      if (result.ok) showReview(result);
      else if (result.errors) onError(result.errors.map((issue) => `${issue.code}: ${issue.message}`));
      else onError(result.error || 'The change could not be proposed.');
    } catch (error) { onError(error.message); }
  }

  // ---- Forms -----------------------------------------------------------------------------
  let counter = 0;
  function field(spec) {
    const id = `memory-field-${++counter}`;
    const wrapper = el('div', undefined, 'memory-field');
    const label = el('label', spec.label);
    label.htmlFor = id;
    let input;
    if (spec.type === 'select') {
      input = el('select');
      for (const [value, text] of spec.options) {
        const option = el('option', text);
        option.value = value;
        input.append(option);
      }
    } else if (spec.type === 'textarea') {
      input = el('textarea');
      input.rows = spec.rows || 3;
    } else {
      input = el('input');
      input.type = spec.type || 'text';
    }
    input.id = id;
    input.name = spec.name;
    if (spec.type === 'checkbox') input.checked = Boolean(spec.value);
    else input.value = spec.value ?? '';
    if (spec.readonly) input.readOnly = true;
    if (spec.required) input.required = true;
    if (spec.list) input.setAttribute('list', spec.list);
    if (spec.help) {
      const help = el('small', spec.help);
      help.id = `${id}-help`;
      input.setAttribute('aria-describedby', help.id);
      wrapper.append(label, input, help);
    } else if (spec.type === 'checkbox') {
      wrapper.classList.add('is-checkbox');
      wrapper.append(input, label);
    } else wrapper.append(label, input);
    return wrapper;
  }

  // spec: { title, fields, build(values) -> changes[], note }
  function openForm(spec, trigger) {
    opener = trigger;
    form.replaceChildren();
    const title = el('h4', spec.title);
    title.id = 'memory-form-title';
    const errors = el('div', undefined, 'memory-error');
    errors.id = 'memory-form-error';
    errors.setAttribute('role', 'alert');
    const showErrors = (value) => {
      const list = [value].flat().filter(Boolean);
      errors.replaceChildren(...list.map((text) => el('p', text)));
    };
    const actions = el('div', undefined, 'memory-actions');
    const submit = el('button', 'Review change', 'button button-primary');
    submit.type = 'submit';
    const cancel = button('Cancel', () => { form.hidden = true; restoreFocus(); }, { className: 'button button-secondary' });
    actions.append(submit, cancel);
    form.append(title, ...spec.fields.map(field), errors, actions);
    form.hidden = false;
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (busy) return;
      const values = Object.fromEntries([...form.elements].filter((input) => input.name).map((input) => [input.name, input.type === 'checkbox' ? input.checked : input.value.trim()]));
      let changes;
      try { changes = spec.build(values); } catch (error) { showErrors(error.message); return; }
      busy = true;
      submit.disabled = true;
      try { await propose(changes, showErrors, spec.note); } finally { busy = false; submit.disabled = false; }
    };
    form.scrollIntoView({ block: 'nearest' });
    form.querySelector('input:not([readonly]), select, textarea')?.focus();
  }

  const nodeOptions = () => nodes().map((node) => [node.id, `${node.label} (${node.id})`]);
  const visibility = (value = 'public') => ({ name: 'visibility', label: 'Visibility', type: 'select', options: [['public', 'Public'], ['private', 'Private']], value });

  function entryForm(existing, trigger) {
    const categories = [...new Set([...baseCategories, ...nodes().filter((node) => node.kind === 'entry').map((node) => node.category)])];
    const datalist = el('datalist');
    datalist.id = 'memory-categories';
    datalist.append(...categories.map((category) => { const option = el('option'); option.value = category; return option; }));
    openForm({
      title: existing ? `Edit entry ${existing.id}` : 'Add entry',
      fields: [
        { name: 'id', label: 'ID', value: existing?.id ?? '', readonly: Boolean(existing), help: existing ? 'IDs do not change.' : 'Optional. Lowercase words joined by hyphens; assigned from the title if empty.' },
        { name: 'category', label: 'Category', value: existing?.category ?? 'experience', required: true, list: 'memory-categories' },
        { name: 'title', label: 'Title', value: existing?.title ?? '', required: true },
        { name: 'organization', label: 'Organization', value: existing?.organization ?? '' },
        { name: 'start_date', label: 'Start date', value: existing?.start_date ?? '', help: 'YYYY, YYYY-MM or YYYY-MM-DD.' },
        { name: 'end_date', label: 'End date', value: existing?.end_date ?? '', help: 'A date, or "present".' },
        { name: 'last_confirmed', label: 'Last confirmed', value: existing?.last_confirmed ?? '' },
        visibility(existing?.visibility),
        { name: 'extra', label: 'Extra fields (JSON)', type: 'textarea', rows: 4, value: JSON.stringify(existing?.extra ?? {}, null, 2), help: 'Fields with no column, such as tools or a certification status.' },
      ],
      build(values) {
        let extra;
        try { extra = JSON.parse(values.extra || '{}'); } catch { extra = null; }
        if (!extra || typeof extra !== 'object' || Array.isArray(extra)) throw new Error('Extra fields must be a JSON object, for example {"tools": ["Python"]}.');
        const { id, category, title, organization, start_date, end_date, last_confirmed } = values;
        return [{ op: 'upsert_entry', entry: clean({ id, category, title, organization, start_date, end_date, last_confirmed, visibility: values.visibility, extra }) }];
      },
    }, trigger);
    form.append(datalist);
  }

  function factForm(entryId, existing, trigger) {
    openForm({
      title: existing ? `Edit fact ${existing.id}` : `Add fact to ${entryId}`,
      fields: [
        { name: 'text', label: 'Text', type: 'textarea', value: existing?.text ?? '', required: true },
        { name: 'kind', label: 'Kind', type: 'select', options: factKinds.map((kind) => [kind, kind]), value: existing?.kind ?? 'contribution' },
        { name: 'personal', label: 'Whose work', type: 'select', options: [['', 'Not marked yet'], ['true', 'My own work'], ['false', 'Team result']], value: existing?.personal === null || existing?.personal === undefined ? '' : String(existing.personal) },
        visibility(existing?.visibility),
      ],
      build(values) {
        const personal = values.personal === '' ? null : values.personal === 'true';
        return [{ op: 'upsert_fact', fact: clean({ ...(existing ?? { entry_id: entryId }), text: values.text, kind: values.kind, personal, visibility: values.visibility }) }];
      },
    }, trigger);
  }

  function linkForm(fromId, trigger) {
    openForm({
      title: 'Add link',
      fields: [
        { name: 'from_id', label: 'From', type: 'select', options: nodeOptions(), value: fromId || nodes()[0]?.id },
        { name: 'type', label: 'Link type', type: 'select', options: memoryLinkTypes.map((type) => [type, linkKind(type).label]), value: 'related' },
        { name: 'to_id', label: 'To', type: 'select', options: nodeOptions(), value: nodes().find((node) => node.id !== fromId)?.id },
      ],
      build: (values) => [{ op: 'add_link', link: { from_id: values.from_id, to_id: values.to_id, type: values.type } }],
    }, trigger);
  }

  function preferenceForm(existing, trigger) {
    openForm({
      title: existing ? `Edit preference ${existing.id}` : 'Add preference',
      fields: [
        { name: 'id', label: 'ID', value: existing?.id ?? '', readonly: Boolean(existing), help: existing ? 'IDs do not change.' : 'Optional; assigned from the rule if empty.' },
        { name: 'rule', label: 'Rule', type: 'textarea', value: existing?.rule ?? '', required: true },
        { name: 'scope', label: 'Scope', type: 'select', options: scopes.map((scope) => [scope, scope]), value: existing?.scope ?? 'style' },
        { name: 'active', label: 'Active', type: 'checkbox', value: existing ? existing.active : true },
      ],
      build: (values) => [{ op: 'upsert_preference', preference: clean({ id: values.id, rule: values.rule, scope: values.scope, active: values.active }) }],
    }, trigger);
  }

  // A delete is proposed like any other change, so its diff (including what it cascades to) is reviewed.
  async function proposeDelete(changes, trigger) {
    if (busy || proposal) return;
    busy = true;
    opener = trigger;
    message.textContent = '';
    try { await propose(changes, (value) => { message.textContent = [value].flat().filter(Boolean).join(' '); }); } finally { busy = false; }
  }

  // ---- Panels ----------------------------------------------------------------------------
  function renderPreferences() {
    const items = (data?.preferences ?? []).map((preference) => {
      const item = el('li');
      item.append(el('span', `[${preference.scope}] ${preference.rule}${preference.active ? '' : ' (inactive)'}`));
      item.append(
        button('Edit', (event) => preferenceForm(preference, event.currentTarget), { label: `Edit preference ${preference.id}` }),
        button('Delete', (event) => proposeDelete([{ op: 'delete_preference', id: preference.id }], event.currentTarget), { label: `Delete preference ${preference.id}` }),
      );
      return item;
    });
    preferenceList.replaceChildren(...(items.length ? items : [el('li', 'No preferences yet.')]));
  }

  function renderDetail(holder, detail) {
    holder.replaceChildren();
    const record = detail.record;
    const isEntry = detail.type === 'entry';
    const summary = el('dl');
    const rows = isEntry
      ? [['title', record.title], ['organization', record.organization], ['start date', record.start_date], ['end date', record.end_date], ['last confirmed', record.last_confirmed], ['visibility', record.visibility]]
      : [['name', record.name], ['proficiency', record.proficiency], ['description', record.description], ['explicit', String(record.explicit)], ['visibility', record.visibility]];
    for (const [key, value] of rows) {
      if (value === null || value === undefined || value === '') continue;
      summary.append(el('dt', key), el('dd', String(value)));
    }
    if (isEntry && record.extra && Object.keys(record.extra).length) {
      summary.append(el('dt', 'extra'), el('dd'));
      summary.lastChild.append(el('pre', JSON.stringify(record.extra, null, 2)));
    }
    holder.append(summary);
    if (isEntry) {
      const actions = el('div', undefined, 'memory-actions');
      actions.append(
        button('Edit entry', (event) => entryForm(record, event.currentTarget), { label: `Edit entry ${record.id}` }),
        button('Delete entry', (event) => proposeDelete([{ op: 'delete_entry', id: record.id }], event.currentTarget), { label: `Delete entry ${record.id}` }),
      );
      holder.append(actions, el('h4', `Facts (${detail.facts.length})`));
      const facts = el('ul', undefined, 'memory-list');
      for (const fact of detail.facts) {
        const item = el('li');
        const mark = fact.personal === true ? ' · own work' : fact.personal === false ? ' · team result' : '';
        item.append(el('span', `${fact.text} (${fact.kind}${mark}${fact.visibility === 'private' ? ' · private' : ''})`), el('code', fact.id));
        item.append(
          button('Edit', (event) => factForm(record.id, fact, event.currentTarget), { label: `Edit fact ${fact.id}` }),
          button('Delete', (event) => proposeDelete([{ op: 'delete_fact', id: fact.id }], event.currentTarget), { label: `Delete fact ${fact.id}` }),
        );
        facts.append(item);
      }
      holder.append(facts);
      if (!detail.facts.length) holder.append(el('p', 'No facts yet.'));
      holder.append(button('Add fact', (event) => factForm(record.id, null, event.currentTarget), { label: `Add fact to ${record.id}` }));
    }
    const links = [...detail.links.out.map((link) => ({ link, other: link.to_id, outgoing: true })), ...detail.links.in.map((link) => ({ link, other: link.from_id, outgoing: false }))];
    holder.append(el('h4', `Links (${links.length})`));
    const list = el('ul', undefined, 'memory-list');
    for (const { link, other, outgoing } of links) {
      const item = el('li');
      const type = linkKind(link.type).label;
      item.append(el('span', outgoing ? `${type} → ${labelOf(other)}` : `${labelOf(other)} → ${type} (this)`));
      item.append(button('Remove link', (event) => proposeDelete([{ op: 'remove_link', link: { from_id: link.from_id, to_id: link.to_id, type: link.type } }], event.currentTarget), { label: `Remove ${type} link ${link.from_id} to ${link.to_id}` }));
      list.append(item);
    }
    holder.append(list, button('Add link', (event) => linkForm(record.id, event.currentTarget), { label: `Add link from ${record.id}` }));
  }

  async function loadDetail() {
    const holder = document.querySelector('#memory-detail');
    if (!holder || !selected || data?.source !== 'memory') return;
    const current = ++detailRequest;
    holder.textContent = 'Loading facts…';
    try {
      const { ok, result } = await api(`/entry?id=${encodeURIComponent(selected)}`);
      if (current !== detailRequest || !holder.isConnected) return;
      if (!ok) throw new Error(result.error || 'Details could not be loaded.');
      renderDetail(holder, result);
    } catch (error) {
      if (current === detailRequest && holder.isConnected) holder.textContent = error.message;
    }
  }

  window.addEventListener('inventory:loaded', ({ detail }) => {
    data = detail.data;
    detailRequest += 1;
    if (!keepMessage) message.textContent = '';
    keepMessage = false;
    form.hidden = true;
    section.hidden = !data;
    if (!data) return;
    const memory = data.source === 'memory';
    controls.hidden = !memory;
    note.textContent = memory
      ? 'Changes are proposed first. You see exactly what will change and approve it before anything is saved.'
      : 'Memory is not imported yet. The graph shows the read-only YAML inventory, so there is nothing to edit here.';
    if (memory) renderPreferences();
  });
  window.addEventListener('inventory:selected', ({ detail }) => {
    selected = detail.id;
    loadDetail();
  });

  document.querySelector('#memory-add-entry').addEventListener('click', (event) => entryForm(null, event.currentTarget));
  document.querySelector('#memory-add-link').addEventListener('click', (event) => linkForm(selected, event.currentTarget));
  document.querySelector('#memory-add-preference').addEventListener('click', (event) => preferenceForm(null, event.currentTarget));
}
