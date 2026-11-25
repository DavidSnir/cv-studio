import js from '@eslint/js';
import globals from 'globals';

export default [
  { ignores: ['node_modules/', '.local/'] },
  js.configs.recommended,
  {
    languageOptions: { ecmaVersion: 2024, sourceType: 'module', globals: globals.node },
    rules: {
      // Best-effort cleanup (message edits, deletes) is intentionally silent.
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', caughtErrors: 'none' }],
      // Sanitizers strip control characters on purpose.
      'no-control-regex': 'off',
      'preserve-caught-error': 'off',
    },
  },
];
