import js from '@eslint/js';
import globals from 'globals';

// Lints packages/*. CV Preview and Telegram keep their own configs.
export default [
  { ignores: ['**/node_modules/', 'evals/.local/', 'cv-preview/', 'telegram/', 'job-hub/', 'agent/', 'data/', '.local/'] },
  js.configs.recommended,
  {
    languageOptions: { ecmaVersion: 2024, sourceType: 'module', globals: globals.node },
    rules: {
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', caughtErrors: 'none' }],
    },
  },
];
