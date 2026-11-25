import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

// <CV_STUDIO_DATA or <repo>/data>/memory.sqlite3
export function resolveMemoryPath(env = process.env) {
  const dir = env.CV_STUDIO_DATA ? path.resolve(env.CV_STUDIO_DATA) : path.join(REPO_ROOT, 'data');
  return path.join(dir, 'memory.sqlite3');
}
