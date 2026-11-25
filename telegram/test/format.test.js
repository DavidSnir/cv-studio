import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatDateTime, htmlToText, inlineText, relativeTo, shortId, splitText, truncate,
} from '../src/format.js';

test('htmlToText removes active content and decodes safe entities', () => {
  const html = [
    '<!doctype html><html><head><style>.secret{}</style><script>alert(1)</script></head>',
    '<body><h1>Senior &amp; Junior</h1>',
    '<p>First&nbsp;line<br>Second &lt;line&gt;</p>',
    '<ul><li>Docker</li><li>Kubernetes</li></ul>',
    '<table><tr><td>A</td><td>B</td></tr></table>',
    '<div>Emoji &#x1F600; and decimal &#169;</div>',
    '<template>hidden</template><!-- comment --></body></html>',
  ].join('');
  const text = htmlToText(html);
  assert.match(text, /Senior & Junior/);
  assert.match(text, /First line\nSecond <line>/);
  assert.match(text, /• Docker\n• Kubernetes/);
  assert.match(text, /A — B/);
  assert.match(text, /😀 and decimal ©/);
  assert.doesNotMatch(text, /alert|hidden|secret|comment/);
});

test('htmlToText normalizes non-string input and whitespace', () => {
  assert.equal(htmlToText(null), '');
  assert.equal(htmlToText('<p>  a \n\n\n b  </p>'), 'a\n\nb');
  assert.equal(htmlToText('a\u0000b\tc'), 'ab c');
});

test('inlineText collapses whitespace, strips controls, and limits length', () => {
  assert.equal(inlineText('  a\n\t b  ', 100), 'a b');
  assert.equal(inlineText('abcdef', 3), 'abc');
  assert.equal(inlineText(null), '');
  assert.equal(inlineText('a\u0001b'), 'ab');
});

test('truncate keeps short text and reserves one character for the ellipsis', () => {
  assert.equal(truncate('short', 10), 'short');
  assert.equal(truncate('abcdefghij', 5), 'abcd…');
  assert.equal(truncate('abcdefghij', 0), '…');
});

test('splitText preserves all content and respects the limit', () => {
  const text = `${'word '.repeat(1200)}final`;
  const chunks = splitText(text, 500);
  assert.ok(chunks.length > 1);
  for (const chunk of chunks) assert.ok(chunk.length <= 500, `chunk was ${chunk.length} characters`);
  assert.equal(chunks.join(' ').replace(/\s+/g, ' ').trim(), text.replace(/\s+/g, ' ').trim());
});

test('splitText handles boundaries, tiny limits, and empty text', () => {
  assert.deepEqual(splitText('', 100), []);
  assert.deepEqual(splitText('one', 100), ['one']);
  assert.deepEqual(splitText('abcdef', 1), ['a', 'b', 'c', 'd', 'e', 'f']);
  const chunks = splitText(`first\n\nsecond ${'x'.repeat(40)}`, 20);
  assert.ok(chunks.every((chunk) => chunk.length <= 20));
  assert.equal(chunks.join('').replace(/\s+/g, ''), `firstsecond${'x'.repeat(40)}`);
});

test('formatDateTime uses the requested timezone and handles invalid values', () => {
  const formatted = formatDateTime('2026-07-15T05:00:00.000Z', 'Asia/Jerusalem');
  assert.match(formatted, /15 Jul 2026/);
  assert.match(formatted, /08:00/);
  assert.equal(formatDateTime('not a date', 'UTC'), 'unknown');
});

test('relativeTo prefers a clean project-relative path', () => {
  assert.equal(relativeTo('C:\\repo', 'C:\\repo\\agent\\resumes\\a\\v1\\resume.md'), 'agent/resumes/a/v1/resume.md');
  assert.equal(relativeTo('/repo', '/repo/agent/resume.md'), 'agent/resume.md');
  assert.equal(relativeTo('/repo', '/elsewhere/resume.md'), 'resume.md');
  assert.equal(shortId('abc-123_DEF', 6), 'abc123');
});
