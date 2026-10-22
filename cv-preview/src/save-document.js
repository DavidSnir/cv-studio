const maxBytes = 1024 * 1024;

export async function saveDocument(source, text, filename) {
  if (new TextEncoder().encode(text).length > maxBytes || text.includes('\0')) {
    throw new Error('Save a text document under 1 MB. Your edits are still in the editor.');
  }

  if (source?.kind === 'project') {
    const response = await fetch(`/__cv-preview/resumes?path=${encodeURIComponent(source.path)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'text/plain;charset=utf-8', 'If-Match': `"${source.revision}"` },
      body: text,
    });
    if (!response.headers.get('content-type')?.includes('application/json')) {
      throw new Error('Saving project files requires the local app server. Your edits are still in the editor.');
    }
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'The file could not be saved. Your edits are still in the editor.');
    return { ...source, revision: result.revision };
  }

  let handle = source?.handle;
  if (!handle) {
    if (typeof window.showSaveFilePicker !== 'function') {
      throw new Error('This browser cannot overwrite imported files. Use Download .md, or reopen the file in Chrome/Edge.');
    }
    // A file input does not expose a writable path. Let the user choose the original file.
    handle = await window.showSaveFilePicker({
      id: 'cv-studio-resumes',
      suggestedName: filename,
      types: [{ description: 'Markdown and text documents', accept: { 'text/markdown': ['.md', '.markdown'], 'text/plain': ['.txt'] } }],
    });
  }
  if (await handle.requestPermission({ mode: 'readwrite' }) !== 'granted') {
    throw new Error('Write permission was denied. Your edits are still in the editor; you can Download .md instead.');
  }
  if (source?.kind === 'native' && await (await handle.getFile()).text() !== source.diskText) {
    throw new Error('The original file changed outside this editor. Reopen it or download your edits before saving.');
  }

  const writable = await handle.createWritable();
  try {
    await writable.write(text);
    await writable.close();
  } catch (error) {
    await writable.abort().catch(() => {});
    throw error;
  }
  return { kind: 'native', handle, diskText: text };
}
