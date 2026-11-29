import { InlineKeyboard } from 'grammy';

export const terminalApplicationStates = new Set(['submitted', 'manual', 'needs_check']);

export function withTimeout(promise, milliseconds, message = 'timed out') {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ error: message }), milliseconds);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export function duration(milliseconds) {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  if (minutes < 60) return `${minutes}m ${rest}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export function stateLabel(state) {
  return ({
    drafting: 'drafting',
    drafting_failed: 'draft failed',
    awaiting_reply: 'waiting for your reply',
    pdf_ready: 'PDF ready for approval',
    approved: 'approved',
    applying: 'applying',
    awaiting_profile: 'waiting for /setup',
    needs_check: 'needs verification',
    submitted: 'submitted',
    manual: 'manual application needed',
    revision_requested: 'waiting for change request',
    cancelled: 'cancelled',
  })[state] || state;
}

export function safeUrl(value) {
  try {
    const url = new URL(String(value));
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

export function parseVacancy(text) {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  let company = '';
  let role = '';
  for (const line of lines.slice(0, 20)) {
    if (!company) {
      const m = /^(?:company|employer|organization)[:\s]+(.+)/i.exec(line);
      if (m) { company = m[1].trim().slice(0, 200); continue; }
    }
    if (!role) {
      const m = /^(?:role|position|job title|title)[:\s]+(.+)/i.exec(line);
      if (m) { role = m[1].trim().slice(0, 200); continue; }
    }
    if (company && role) break;
  }
  if (!company || !role) {
    for (const line of lines.slice(0, 3)) {
      const m = /^(.+?)\s+(?:at|@)\s+(.+)$/i.exec(line);
      if (m) {
        if (!role) role = m[1].trim().slice(0, 200);
        if (!company) company = m[2].trim().slice(0, 200);
        break;
      }
    }
  }
  return { company, role };
}

export function extractUrl(text) {
  const m = /https?:\/\/[^\s<>"']+/.exec(text);
  return m ? m[0] : null;
}

export function applicationJobUrl(app) {
  return safeUrl(app?.job_url) || safeUrl(app?.apply_url);
}

export function applicationKeyboard(app, { check = false } = {}) {
  const keyboard = new InlineKeyboard();
  if (check) keyboard.text('Check status', `check:${app.id}`).row();
  const url = applicationJobUrl(app);
  if (url) keyboard.url('Open posting', url);
  return keyboard;
}

export function approvalKeyboard(app) {
  const version = Number(app.version);
  const prefix = String(app.pdf_hash || '').slice(0, 8);
  const keyboard = new InlineKeyboard()
    .text('Approve & apply', `ap:${app.id}:${version}:${prefix}`).row()
    .text('Request changes', `rc:${app.id}:${version}`).row()
    .text('View gaps', `gaps:${app.id}:${version}`);
  const url = applicationJobUrl(app);
  if (url) keyboard.row().url('Open posting', url);
  return keyboard;
}

export function applicationLine(app, { message = true } = {}) {
  if (!app) return 'No application records.';
  return `#${app.id} ${app.company || 'unknown company'} — ${app.title || 'role'}\nVersion v${app.version} · ${stateLabel(app.state)}${message && app.message ? `\n${app.message}` : ''}`;
}

export function applicationResultText(app, result) {
  const lines = [applicationLine(app, { message: false })];
  const detail = result?.message || app?.message || '';
  if (result?.state === 'submitted') {
    lines.push('', detail || 'Comeet showed its success panel and the application request succeeded.');
  } else if (result?.state === 'needs_check') {
    lines.push('', detail || 'The outcome is uncertain. Check the visible browser or the employer.');
    if (!/do not resubmit/i.test(detail)) lines.push('Do not resubmit. Use Check status after you verify, or check the employer directly.');
  } else if (result?.state === 'manual') {
    lines.push('', detail || 'Complete this application manually from the posting link.');
    if (Array.isArray(result.labels) && result.labels.length) lines.push(`Unresolved required fields: ${result.labels.join('; ')}`);
  } else if (result?.state === 'awaiting_profile') {
    lines.push('', detail || 'Run /setup to finish the application profile.');
  } else if (detail) {
    lines.push('', detail);
  }
  return lines.join('\n').slice(0, 3900);
}
