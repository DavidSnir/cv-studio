import { Compartment, EditorState } from '@codemirror/state';
import { EditorView, keymap, placeholder } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, redo } from '@codemirror/commands';
import { markdownLanguage, markdownKeymap } from '@codemirror/lang-markdown';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags } from '@lezer/highlight';

const markdownStyles = HighlightStyle.define([
  { tag: tags.heading1, class: 'md-heading-1' },
  { tag: tags.heading2, class: 'md-heading-2' },
  { tag: tags.heading3, class: 'md-heading-3' },
  { tag: [tags.heading4, tags.heading5, tags.heading6], class: 'md-heading-small' },
  { tag: tags.strong, class: 'md-strong' },
  { tag: tags.emphasis, class: 'md-emphasis' },
  { tag: tags.strikethrough, class: 'md-strikethrough' },
  { tag: tags.link, class: 'md-link' },
  { tag: tags.url, class: 'md-url' },
  { tag: tags.monospace, class: 'md-code' },
  { tag: tags.quote, class: 'md-quote' },
  { tag: tags.processingInstruction, class: 'md-marker' },
]);

// Style the source itself: no HTML execution or Markdown-to-text round trips.
export function createMarkdownEditor({ parent, text, onChange }) {
  const directionConfig = new Compartment();
  let direction = 'auto';
  const extensions = [
    markdownLanguage,
    syntaxHighlighting(markdownStyles),
    history(),
    keymap.of([{ key: 'Mod-Shift-z', run: redo }, ...markdownKeymap, ...defaultKeymap, ...historyKeymap]),
    EditorView.lineWrapping,
    EditorView.contentAttributes.of({
      'aria-label': 'Resume Markdown',
      'aria-describedby': 'editor-help',
      'aria-multiline': 'true',
      spellcheck: 'false',
      autocapitalize: 'off',
      autocomplete: 'off',
    }),
    placeholder('Choose a CV above, or paste your Markdown here…'),
    EditorView.updateListener.of((update) => {
      if (update.docChanged) onChange();
    }),
  ];

  function createState(source) {
    return EditorState.create({
      doc: source,
      extensions: [extensions, directionConfig.of(EditorView.contentAttributes.of({ dir: direction })), EditorState.lineSeparator.of(source.includes('\r\n') ? '\r\n' : '\n')],
    });
  }

  const view = new EditorView({ parent, state: createState(text) });
  return {
    get value() { return view.state.sliceDoc(); },
    setDirection(value) {
      direction = value;
      view.dispatch({ effects: directionConfig.reconfigure(EditorView.contentAttributes.of({ dir: direction })) });
    },
    setDocument(source) {
      // Opening a file starts fresh history, so Undo cannot restore another document.
      view.setState(createState(source));
      view.scrollDOM.scrollTop = 0;
    },
  };
}
