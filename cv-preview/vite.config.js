import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { resumeLibraryPlugin } from './server/resume-library.js';

export default defineConfig({
  plugins: [resumeLibraryPlugin(fileURLToPath(new URL('../agent/resumes/', import.meta.url)))],
});
