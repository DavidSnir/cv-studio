const endpoint = '/__cv-preview/jobs';

async function api(route, payload) {
  const response = await fetch(endpoint + route, {
    method: payload === undefined ? 'GET' : 'POST',
    cache: 'no-store',
    credentials: 'same-origin',
    headers: {
      'X-CV-Studio': 'job-search',
      ...(payload === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
  });
  if (!response.headers.get('content-type')?.includes('application/json'))
    throw new Error('Resume tracker requires the local npm run dev or npm run preview server.');
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Resume tracker request failed.');
  return result;
}

const todayStr = () => new Date().toLocaleDateString('en-CA');
const fmtDay = (v) => {
  const [y, m, d] = String(v).split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
};
const STATUSES = ['interested', 'applied', 'interview', 'offer', 'rejected', 'withdrawn'];

export function initResumeTracker() {
  const panel = document.querySelector('#resume-tracker');
  if (!panel) return;
  const statusEl = document.querySelector('#rt-status');
  const tbody = document.querySelector('#rt-body');
  const reloadBtn = document.querySelector('#rt-reload');

  async function load() {
    statusEl.textContent = 'Loading…';
    tbody.replaceChildren();
    try {
      const [savedData, trackerData] = await Promise.all([
        api('/saved?source=resume'),
        api('/tracker'),
      ]);
      const trackerMap = new Map(trackerData.items.map((item) => [item.identity, item]));
      const jobs = savedData.jobs;
      jobs.sort((a, b) => {
        const ta = trackerMap.get(a.identity);
        const tb = trackerMap.get(b.identity);
        if (ta && !tb) return -1;
        if (!ta && tb) return 1;
        if (ta && tb) return ta.status_date > tb.status_date ? -1 : ta.status_date < tb.status_date ? 1 : 0;
        return (a.company || '').localeCompare(b.company || '');
      });
      statusEl.textContent = `${jobs.length} ${jobs.length === 1 ? 'resume' : 'resumes'}`;
      if (!jobs.length) {
        const tr = document.createElement('tr');
        const td = document.createElement('td');
        td.colSpan = 7;
        td.className = 'rt-empty';
        td.textContent = 'No resume jobs found. Run import_resumes.py from job-hub/ to sync.';
        tr.append(td);
        tbody.append(tr);
        return;
      }
      for (const job of jobs) tbody.append(buildRow(job, trackerMap.get(job.identity)));
    } catch (err) {
      statusEl.textContent = err.message;
    }
  }

  function buildRow(job, tracked) {
    const tr = document.createElement('tr');
    tr.dataset.identity = job.identity;

    const tdCompany = document.createElement('td');
    tdCompany.className = 'rt-company';
    tdCompany.textContent = job.company || '—';
    tdCompany.dir = 'auto';

    const tdRole = document.createElement('td');
    tdRole.className = 'rt-role';
    tdRole.dir = 'auto';
    const roleText = document.createElement('span');
    roleText.className = 'rt-role-text';
    roleText.textContent = job.title || '—';
    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'text-button rt-edit-btn';
    editBtn.textContent = 'Edit';
    editBtn.setAttribute('aria-label', `Edit company and job title for ${job.company || job.title}`);
    const roleMsg = document.createElement('span');
    roleMsg.className = 'rt-msg';
    roleMsg.setAttribute('role', 'status');
    tdRole.append(roleText, editBtn, roleMsg);

    editBtn.addEventListener('click', () => {
      const form = document.createElement('form');
      form.className = 'rt-title-form';
      const input = document.createElement('input');
      input.type = 'text';
      input.maxLength = 200;
      input.required = true;
      input.value = job.title || '';
      input.dir = 'auto';
      input.setAttribute('aria-label', 'Job title');
      const companyInput = document.createElement('input');
      companyInput.type = 'text';
      companyInput.maxLength = 200;
      companyInput.value = job.company || '';
      companyInput.dir = 'auto';
      companyInput.placeholder = 'Company';
      companyInput.setAttribute('aria-label', 'Company');
      const save = document.createElement('button');
      save.type = 'submit';
      save.className = 'button button-secondary rt-save-btn';
      save.textContent = 'Save';
      const cancel = document.createElement('button');
      cancel.type = 'button';
      cancel.className = 'text-button';
      cancel.textContent = 'Cancel';
      form.append(companyInput, input, save, cancel);
      tdRole.replaceChildren(form);
      companyInput.focus();
      companyInput.select();
      const restore = () => {
        tdRole.replaceChildren(roleText, editBtn, roleMsg);
        editBtn.focus();
      };
      cancel.addEventListener('click', restore);
      form.addEventListener('keydown', (event) => { if (event.key === 'Escape') restore(); });
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const title = input.value.trim();
        if (!title) return;
        save.disabled = true;
        try {
          const result = await api('/rename', { identity: job.identity, title, company: companyInput.value.trim() });
          job.title = result.title;
          job.company = result.company;
          roleText.textContent = result.title;
          tdCompany.textContent = result.company || '—';
          roleMsg.textContent = '✓';
          setTimeout(() => { roleMsg.textContent = ''; }, 1800);
          restore();
        } catch (err) {
          save.disabled = false;
          roleMsg.textContent = err.message;
          if (!form.contains(roleMsg)) form.append(roleMsg);
        }
      });
    });

    const tdStatus = document.createElement('td');
    tdStatus.className = 'rt-status-cell';
    if (tracked) {
      const badge = document.createElement('span');
      badge.className = `js-status js-status-${tracked.status}`;
      badge.textContent = tracked.status;
      const when = document.createElement('span');
      when.className = 'rt-since';
      when.textContent = fmtDay(tracked.status_date);
      tdStatus.append(badge, when);
    } else {
      const none = document.createElement('span');
      none.className = 'rt-none';
      none.textContent = '—';
      tdStatus.append(none);
    }

    const tdSel = document.createElement('td');
    tdSel.className = 'rt-select-cell';
    const sel = document.createElement('select');
    sel.setAttribute('aria-label', `New status for ${job.company || job.title}`);
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = tracked ? 'Change…' : 'Set status…';
    placeholder.disabled = true;
    placeholder.selected = true;
    sel.append(placeholder);
    for (const s of STATUSES) {
      const opt = document.createElement('option');
      opt.value = s;
      opt.textContent = s;
      sel.append(opt);
    }
    tdSel.append(sel);

    const tdDate = document.createElement('td');
    tdDate.className = 'rt-date-cell';
    const dateInput = document.createElement('input');
    dateInput.type = 'date';
    dateInput.value = todayStr();
    dateInput.setAttribute('aria-label', 'Status date');
    tdDate.append(dateInput);

    const tdNote = document.createElement('td');
    tdNote.className = 'rt-note-cell';
    const noteInput = document.createElement('input');
    noteInput.type = 'text';
    noteInput.maxLength = 500;
    noteInput.placeholder = 'Note (optional)';
    noteInput.setAttribute('aria-label', 'Note');
    tdNote.append(noteInput);

    const tdSave = document.createElement('td');
    tdSave.className = 'rt-save-cell';
    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'button button-secondary rt-save-btn';
    saveBtn.textContent = 'Log';
    saveBtn.disabled = true;
    const msg = document.createElement('span');
    msg.className = 'rt-msg';
    msg.setAttribute('role', 'status');
    tdSave.append(saveBtn, msg);

    sel.addEventListener('change', () => { saveBtn.disabled = !sel.value; });

    saveBtn.addEventListener('click', async () => {
      if (!sel.value) return;
      saveBtn.disabled = true;
      msg.textContent = '…';
      try {
        await api('/track', {
          identity: job.identity,
          status: sel.value,
          event_date: dateInput.value,
          note: noteInput.value.trim() || undefined,
        });
        const newTracked = { status: sel.value, status_date: dateInput.value };
        // Update status cell in place
        tdStatus.replaceChildren();
        const badge = document.createElement('span');
        badge.className = `js-status js-status-${newTracked.status}`;
        badge.textContent = newTracked.status;
        const when = document.createElement('span');
        when.className = 'rt-since';
        when.textContent = fmtDay(newTracked.status_date);
        tdStatus.append(badge, when);
        // Reset form
        sel.value = '';
        placeholder.textContent = 'Change…';
        placeholder.selected = true;
        dateInput.value = todayStr();
        noteInput.value = '';
        saveBtn.disabled = true;
        msg.textContent = '✓';
        setTimeout(() => { msg.textContent = ''; }, 1800);
      } catch (err) {
        msg.textContent = err.message;
        saveBtn.disabled = false;
      }
    });

    tr.append(tdCompany, tdRole, tdStatus, tdSel, tdDate, tdNote, tdSave);
    return tr;
  }

  reloadBtn?.addEventListener('click', load);

  window.addEventListener('studio:workspace', ({ detail }) => {
    if (detail.workspace === 'tracker') load();
  });
}
