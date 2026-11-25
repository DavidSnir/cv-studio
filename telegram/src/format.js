const namedEntities = new Map([
  ['amp', '&'], ['lt', '<'], ['gt', '>'], ['quot', '"'], ['apos', "'"], ['nbsp', ' '],
  ['ndash', '–'], ['mdash', '—'], ['hellip', '…'], ['bull', '•'], ['middot', '·'],
  ['rsquo', '’'], ['lsquo', '‘'], ['rdquo', '”'], ['ldquo', '“'], ['copy', '©'],
  ['reg', '®'], ['trade', '™'], ['euro', '€'], ['pound', '£'], ['deg', '°'],
]);

function decodeEntities(value) {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (match, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    })
    .replace(/&#(\d+);/g, (match, decimal) => {
      const code = Number(decimal);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    })
    .replace(/&([a-z][a-z0-9]+);/gi, (match, name) => namedEntities.get(name.toLowerCase()) ?? match);
}

export function htmlToText(value) {
  if (typeof value !== 'string') return '';
  let text = value
    .replace(/<!doctype[^>]*>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|section|article|header|footer|h[1-6]|tr|ul|ol|blockquote)\s*>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '• ')
    .replace(/<\/li\s*>/gi, '\n')
    .replace(/<\/(td|th)\s*>/gi, ' — ')
    .replace(/<[^>]*>/g, '');
  text = decodeEntities(text)
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return text;
}

export function inlineText(value, limit = 300) {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, limit);
}

export function truncate(value, limit) {
  const text = String(value ?? '');
  if (text.length <= limit) return text;
  return `${text.slice(0, Math.max(0, limit - 1)).trimEnd()}…`;
}

function boundary(text, limit) {
  const minimum = Math.floor(limit * 0.45);
  for (const token of ['\n\n', '\n', ' ']) {
    const index = text.lastIndexOf(token, limit);
    if (index >= minimum) return index;
  }
  return limit;
}

export function splitText(value, limit = 3900) {
  if (typeof value !== 'string') return [];
  const width = Math.max(1, Math.floor(limit));
  let remaining = value.replace(/\r\n?/g, '\n').trim();
  const chunks = [];
  while (remaining.length > width) {
    const found = boundary(remaining, width);
    const cut = found > 0 ? found : width;
    const chunk = remaining.slice(0, cut).trimEnd();
    if (chunk) chunks.push(chunk);
    remaining = remaining.slice(cut).replace(/^\s+/, '');
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

export function formatDateTime(value, timezone) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return 'unknown';
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    year: 'numeric', month: 'short', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(date);
}

export function relativeTo(root, target) {
  const normalizedRoot = String(root).replace(/\\/g, '/').replace(/\/$/, '');
  const normalizedTarget = String(target).replace(/\\/g, '/');
  if (normalizedTarget.startsWith(`${normalizedRoot}/`)) return normalizedTarget.slice(normalizedRoot.length + 1);
  return normalizedTarget.split('/').pop() || normalizedTarget;
}

export function shortId(value, length = 8) {
  return String(value).replace(/[^a-z0-9]/gi, '').slice(0, length);
}
