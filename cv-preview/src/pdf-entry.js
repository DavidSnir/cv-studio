import './styles.css';
import { renderMarkdown } from './render.js';

// Minimal browser entry for the CLI: the same renderer and print styles, no editor or file API.
export function renderCV(markdown, { style, spacing }) {
  const resume = document.querySelector('#resume');
  resume.dataset.style = style;
  resume.dataset.density = spacing;
  resume.replaceChildren(renderMarkdown(markdown));
  const name = resume.querySelector('h1')?.textContent?.trim();
  document.title = name ? `${name} — CV` : 'Resume';
}
