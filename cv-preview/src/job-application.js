import './job-application.css';

const endpoint = '/__cv-preview/applications';
const messages = {
  ready: 'Complete the form locally. Nothing you type or select is sent to Comeet until you confirm submission.',
  submitting: 'Submitting once. Do not close the application browser or send another application.',
  verification_required: 'Check the separate application browser. Complete any CAPTCHA manually. Do not click Submit again. Then check status here.',
  submitted: 'Comeet displayed its submission confirmation. Your application was submitted.',
  validation_failed: 'The application could not be completed. Check the form manually. CV Studio will not retry it.',
  unknown: 'The outcome is unknown or still pending. Do not resubmit. Check the application browser and status; verify with the employer if it remains uncertain.',
  cancelled: 'The application browser closed before a submission request was sent.',
};
const element = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
};

async function api(route, payload) {
  const response = await fetch(endpoint + route, { method: payload === undefined ? 'GET' : 'POST', cache: 'no-store',
    headers: { 'X-CV-Studio': 'job-application', ...(payload === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(payload === undefined ? {} : { body: JSON.stringify(payload) }) });
  if (!response.headers.get('content-type')?.includes('application/json')) throw new Error('Applications require the local npm run dev or npm run preview server.');
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Check application status before retrying.');
  return result;
}

export function initJobApplication() {
  const panel = document.querySelector('#job-application');
  const startForm = document.querySelector('#application-start');
  const status = document.querySelector('#application-status');
  const workspace = document.querySelector('#application-workspace');
  const fields = document.querySelector('#application-fields');
  const form = document.querySelector('#application-form');
  const review = document.querySelector('#application-review');
  const reviewButton = document.querySelector('#application-review-button');
  const submitButton = document.querySelector('#application-submit');
  const checkButton = document.querySelector('#application-check');
  const closeButton = document.querySelector('#application-close');
  let session = null;
  let snapshot = null;
  let busy = false;
  let initialized = false;
  const controls = new Map();

  function updateButtons() {
    const ready = session?.state === 'ready';
    startForm.querySelector('button').disabled = busy || !!session;
    startForm.elements.url.disabled = busy || !!session;
    reviewButton.disabled = busy || !ready || !!session?.schema.unsupported.length;
    submitButton.disabled = busy || !snapshot || !ready || !document.querySelector('#application-approved').checked;
    checkButton.disabled = busy || !session;
    closeButton.disabled = busy || !session;
    fields.disabled = busy || !ready;
    document.querySelector('#application-approved').disabled = busy || !ready;
  }
  function invalidate() {
    snapshot = null; review.hidden = true;
    document.querySelector('#application-approved').checked = false;
    updateButtons();
  }
  function renderSession(value) {
    const same = session?.id === value?.id;
    session = value;
    workspace.hidden = !session;
    if (!session) { fields.replaceChildren(); controls.clear(); invalidate(); status.textContent = 'No active application browser. Load a posting to begin; uncertain earlier attempts are still protected against resubmission.'; updateButtons(); return; }
    document.querySelector('#application-target').textContent = `${session.company} — ${session.title}`;
    const posting = document.querySelector('#application-posting');
    posting.href = session.url;
    status.textContent = [messages[session.state] || 'Check the application browser.', session.message].filter(Boolean).join(' ');
    if (!same) {
      fields.replaceChildren(); controls.clear(); invalidate();
      const notice = element('details');
      notice.append(element('summary', 'Original form text and privacy links'), element('p', session.schema.notice, 'ja-original'));
      for (const link of session.schema.links) {
        try {
          const url = new URL(link.url);
          if (url.protocol !== 'https:' || url.username || url.password) continue;
          const anchor = element('a', link.label); anchor.href = url.href; anchor.target = '_blank'; anchor.rel = 'noopener noreferrer';
          const row = element('p'); row.append(anchor); notice.append(row);
        } catch {}
      }
      fields.append(notice);
      if (session.schema.unsupported.length) fields.append(element('p', `Unsupported form: ${session.schema.unsupported.join(', ')}. Nothing will be submitted. Use the posting link to apply manually.`, 'js-warning'));
      for (const field of session.schema.fields) {
        const labelText = `${field.label}${field.required ? ' *' : ''}`;
        if (field.kind === 'radio') {
          const group = element('fieldset'); group.append(element('legend', labelText));
          const options = [];
          for (const option of field.options) {
            const label = element('label', undefined, 'ja-choice'); const input = element('input');
            input.type = 'radio'; input.name = field.id; input.value = option.id; input.required = field.required;
            label.append(input, document.createTextNode(option.label)); group.append(label); options.push(input);
          }
          fields.append(group); controls.set(field.id, options);
          continue;
        }
        const label = element('label', labelText);
        const input = element(field.kind === 'textarea' ? 'textarea' : field.kind === 'select' ? 'select' : 'input');
        input.name = field.id; input.required = field.required;
        if (field.kind === 'select') {
          const blank = element('option', 'Choose an option'); blank.value = ''; input.append(blank);
          for (const option of field.options.filter((item) => item.id !== '')) {
            const node = element('option', option.label); node.value = option.id; node.disabled = !!option.disabled; input.append(node);
          }
        } else if (field.kind !== 'textarea') input.type = field.kind;
        if (field.maxLength) input.maxLength = field.maxLength;
        if (field.kind === 'file') { input.accept = '.pdf,application/pdf'; input.required = true; }
        if (field.kind === 'tel') { input.placeholder = '+972…'; input.title = 'Include + and your country code'; }
        // Third-party regexes are not executed locally; Comeet validates its own constraints after approval.
        for (const key of ['min', 'max', 'step']) if (field[key]) input[key] = field[key];
        if (field.kind === 'checkbox') { label.className = 'ja-choice'; label.textContent = ''; label.append(input, document.createTextNode(labelText)); }
        else label.append(input);
        fields.append(label); controls.set(field.id, input);
      }
    }
    if (session.state !== 'ready') { snapshot = null; review.hidden = true; }
    updateButtons();
  }

  async function run(action) {
    if (busy) return;
    busy = true; updateButtons();
    try { await action(); }
    catch (error) { status.textContent = `${error.message} Nothing will be retried automatically.`; }
    finally { busy = false; updateButtons(); }
  }

  startForm.addEventListener('submit', (event) => {
    event.preventDefault();
    run(async () => {
      status.textContent = 'Opening a separate Comeet browser and reading the form. No candidate details or PDF are sent.';
      renderSession((await api('/start', { url: startForm.elements.url.value.trim() })).session);
    });
  });
  fields.addEventListener('input', invalidate);
  fields.addEventListener('change', invalidate);
  document.querySelector('#application-approved').addEventListener('change', updateButtons);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (busy || session?.state !== 'ready' || !form.reportValidity()) return;
    const answers = {};
    let file;
    const summary = element('dl');
    for (const field of session.schema.fields) {
      const input = controls.get(field.id);
      let value;
      let displayed;
      if (field.kind === 'file') {
        file = input.files[0];
        if (!file || !/\.pdf$/i.test(file.name) || file.size > 5 * 1024 * 1024) { status.textContent = 'Choose an existing PDF under 5 MB.'; return; }
        displayed = `${file.name} (${file.size.toLocaleString()} bytes)`;
      } else {
        value = field.kind === 'radio' ? input.find((option) => option.checked)?.value || '' : field.kind === 'checkbox' ? input.checked : input.value;
        if (field.kind === 'tel' && value && !value.startsWith('+')) { status.textContent = 'Use an international phone number starting with + and your country code.'; return; }
        answers[field.id] = value;
        displayed = ['radio', 'select'].includes(field.kind) ? field.options.find((option) => option.id === value)?.label || 'Not provided' : field.kind === 'checkbox' ? value ? 'Yes — selected' : 'No — not selected' : value || 'Not provided';
      }
      summary.append(element('dt', field.label), element('dd', displayed));
    }
    snapshot = { id: session.id, answers, file };
    document.querySelector('#application-review-values').replaceChildren(summary);
    document.querySelector('#application-approved').checked = false;
    review.hidden = false; updateButtons();
    review.querySelector('h3').focus();
  });
  submitButton.addEventListener('click', () => {
    if (!snapshot || !document.querySelector('#application-approved').checked || busy) return;
    const reviewed = snapshot;
    run(async () => {
      status.textContent = 'Sending your reviewed application once. Check the separate browser for verification.';
      // Mark locally before any asynchronous file read/network work. An uncertain response must never enable a second Submit.
      session.state = 'submitting'; snapshot = null; review.hidden = true; updateButtons();
      const bytes = new Uint8Array(await reviewed.file.arrayBuffer());
      let binary = '';
      for (let offset = 0; offset < bytes.length; offset += 32768) binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
      renderSession((await api('/submit', { id: reviewed.id, answers: reviewed.answers,
        pdf: { name: reviewed.file.name, base64: btoa(binary) }, submission_approved: true })).session);
      // Remove local answers and the selected file after handing the request to the server.
      form.reset();
    });
  });
  checkButton.addEventListener('click', () => run(async () => renderSession((await api('/active')).session)));
  closeButton.addEventListener('click', () => run(async () => {
    if (!window.confirm('Close this application browser and discard local form answers? This cannot undo a sent application. An uncertain attempt will not be resubmitted.')) return;
    renderSession((await api('/cancel', { id: session.id })).session);
    status.textContent = 'Application browser closed. A sent or uncertain application cannot be undone or automatically retried.';
  }));
  window.addEventListener('studio:apply', ({ detail }) => {
    panel.scrollIntoView({ block: 'start', behavior: 'instant' });
    if (!session && !busy) { startForm.elements.url.value = detail.url; startForm.elements.url.focus(); }
    else status.textContent = 'Close the current application before opening another job.';
  });
  window.addEventListener('studio:workspace', ({ detail }) => {
    if (detail.workspace === 'jobs' && !initialized) { initialized = true; run(async () => renderSession((await api('/active')).session)); }
  });
  window.addEventListener('beforeunload', (event) => {
    if (session && (['submitting', 'unknown', 'verification_required'].includes(session.state) ||
        (session.state === 'ready' && [...controls.values()].some((control) => Array.isArray(control) ? control.some((input) => input.checked) : control.type === 'checkbox' ? control.checked : !!control.value)))) {
      event.preventDefault(); event.returnValue = '';
    }
  });
  updateButtons();
}
