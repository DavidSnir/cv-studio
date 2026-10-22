import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { resumeLibraryPlugin } from './server/resume-library.js';
import { inventoryLibraryPlugin } from './server/inventory-library.js';

export default defineConfig({
  plugins: [
    resumeLibraryPlugin(fileURLToPath(new URL('../agent/resumes/', import.meta.url))),
    inventoryLibraryPlugin(fileURLToPath(new URL('../agent/inventory/', import.meta.url))),
  ],
});
