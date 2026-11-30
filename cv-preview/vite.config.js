import { fileURLToPath } from 'node:url';
import { resolveStudioPath } from '@cv-studio/core/apps';
import { defineConfig } from 'vite';
import { resumeLibraryPlugin } from './server/resume-library.js';
import { inventoryLibraryPlugin } from './server/inventory-library.js';
import { createMemoryGraphReader, memoryLibraryPlugin } from './server/memory-library.js';
import { jobSearchPlugin } from './server/job-search.js';
import { jobApplicationPlugin } from './server/job-application.js';

const studioPath = resolveStudioPath();

export default defineConfig({
  plugins: [
    resumeLibraryPlugin(fileURLToPath(new URL('../agent/resumes/', import.meta.url))),
    inventoryLibraryPlugin(fileURLToPath(new URL('../agent/inventory/', import.meta.url)), { memoryGraph: createMemoryGraphReader() }),
    memoryLibraryPlugin(),
    jobSearchPlugin(fileURLToPath(new URL('../job-hub/', import.meta.url)), { studioPath }),
    jobApplicationPlugin(fileURLToPath(new URL('./.local/', import.meta.url)), { studioPath }),
  ],
});
