import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// One fresh temp folder per Playwright run (synthetic data only). The main process creates it and
// the workers inherit it through the environment, so runs never share or reuse state.
process.env.CV_PREVIEW_E2E_DIR ??= mkdtempSync(join(tmpdir(), 'cv-preview-e2e-'));
export const memoryDataDir = join(process.env.CV_PREVIEW_E2E_DIR, 'memory');
export const emptyDataDir = join(process.env.CV_PREVIEW_E2E_DIR, 'empty');
