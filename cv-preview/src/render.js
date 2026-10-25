import { marked } from 'marked';
import DOMPurify from 'dompurify';

function escapeHtml(value) {
  return value.replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]);
}

// Markdown is document data, never executable HTML or remote resources.
const renderer = new marked.Renderer();
renderer.html = ({ text }) => escapeHtml(text);
renderer.image = ({ text }) => escapeHtml(text);

export function renderMarkdown(markdown) {
  const html = marked.parse(markdown, { renderer, gfm: true, breaks: false });
  const sanitized = DOMPurify.sanitize(html, {
    ALLOWED_TAGS: ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'br', 'strong', 'em', 'del', 'ul', 'ol', 'li', 'blockquote', 'pre', 'code', 'hr', 'a', 'table', 'thead', 'tbody', 'tr', 'th', 'td'],
    ALLOWED_ATTR: ['href', 'title', 'start'],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
  });
  const template = document.createElement('template');
  template.innerHTML = sanitized;
  for (const link of template.content.querySelectorAll('a')) {
    // Isolate mixed-language labels and URLs from surrounding punctuation.
    link.dir = 'auto';
    try {
      const url = new URL(link.getAttribute('href'));
      if (!['https:', 'http:', 'mailto:', 'tel:'].includes(url.protocol)) {
        throw new Error('Unsupported link');
      }
      link.setAttribute('target', '_blank');
      link.setAttribute('rel', 'noopener noreferrer');
    } catch {
      link.removeAttribute('href');
    }
  }
  return template.content;
}

export function renderResume(resume, markdown, { direction = 'auto' } = {}) {
  // Native first-strong detection uses rendered text, not Markdown syntax.
  resume.dir = direction;
  resume.replaceChildren(renderMarkdown(markdown));
}
