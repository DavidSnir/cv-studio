import js from '@eslint/js';
import globals from 'globals';

export default [
  { ignores: ['dist/', 'node_modules/', 'playwright-report/', 'test-results/', '.local/'] },
  js.configs.recommended,
  {
    languageOptions: { ecmaVersion: 2024, sourceType: 'module', globals: globals.node },
    rules: {
      // Best-effort cleanup (browser close, optional launch) is intentionally silent.
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', caughtErrors: 'none' }],
      // Sanitizers strip control characters on purpose.
      'no-control-regex': 'off',
      // Stylistic: rethrown errors deliberately replace the low-level message.
      'preserve-caught-error': 'off',
    },
  },
  {
    files: ['src/**/*.js'],
    languageOptions: { globals: globals.browser },
  },
  {
    // page.evaluate() callbacks run in the browser, so these files also see DOM globals.
    files: ['cli/**/*.js', 'server/**/*.js', 'tests/**/*.spec.js'],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },
];
