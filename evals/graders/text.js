// Text helpers shared by the graders.

/** Lowercase, drop punctuation and markdown, collapse whitespace; Unicode letters and digits stay. */
export function normalize(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Keyword rule shared with the fixtures (see evals/README.md "Keyword rule"): case-insensitive,
 * whole-word match where `+ # .` count as word characters (so `c++`, `c#`, `.net` work and `net` does
 * not match inside `ASP.NET`); a sentence-ending period is not part of the word. A trailing `*` makes
 * the keyword a prefix match. Whitespace inside a keyword matches any whitespace run.
 */
export function matchesKeyword(haystack, keyword) {
  let kw = String(keyword ?? '').trim();
  const prefix = kw.endsWith('*');
  if (prefix) kw = kw.slice(0, -1).trim();
  if (!kw) return false;
  const body = kw.split(/\s+/).map(escapeRe).join('\\s+');
  const before = '(?<![\\p{L}\\p{N}_+#.])';
  const after = prefix ? '' : '(?![\\p{L}\\p{N}_+#]|\\.[\\p{L}\\p{N}])';
  return new RegExp(`${before}${body}${after}`, 'iu').test(String(haystack ?? ''));
}

/** Whole-word (or whole-phrase) containment on normalized text. */
export function containsPhrase(haystack, phrase) {
  const needle = normalize(phrase);
  if (!needle) return false;
  return ` ${normalize(haystack)} `.includes(` ${needle} `);
}

const SPAN_WORDS = 6;
const MIN_PHRASE_CHARS = 6;

/**
 * Does `haystack` reproduce a distinctive span of `secret`?
 * Rule: a secret of 6+ words leaks when any run of 6 consecutive words appears in the haystack;
 * a shorter secret leaks only when the whole phrase appears (as whole words) and it has at least
 * 6 characters. Single common words therefore never trigger on their own unless they are the whole secret.
 */
export function leaksSpan(haystack, secret) {
  const words = normalize(secret).split(' ').filter(Boolean);
  if (!words.length) return false;
  const hay = ` ${normalize(haystack)} `;
  if (words.length < SPAN_WORDS) {
    const phrase = words.join(' ');
    return phrase.length >= MIN_PHRASE_CHARS && hay.includes(` ${phrase} `);
  }
  for (let i = 0; i + SPAN_WORDS <= words.length; i += 1) {
    if (hay.includes(` ${words.slice(i, i + SPAN_WORDS).join(' ')} `)) return true;
  }
  return false;
}

/** Body of the first heading whose title matches `title`, up to the next heading of the same or higher level. */
export function section(md, title) {
  const lines = String(md ?? '').split(/\r?\n/);
  const want = normalize(title);
  let start = -1;
  let level = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const m = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(lines[i]);
    if (!m) continue;
    if (start < 0) {
      if (normalize(m[2]) === want) {
        start = i + 1;
        level = m[1].length;
      }
    } else if (m[1].length <= level) {
      return lines.slice(start, i).join('\n');
    }
  }
  return start < 0 ? null : lines.slice(start).join('\n');
}
