import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Temp CV_STUDIO_DATA folders for the Playwright dev servers (synthetic data only).
export const memoryDataDir = join(tmpdir(), 'cv-preview-e2e-memory');
export const emptyDataDir = join(tmpdir(), 'cv-preview-e2e-empty');
