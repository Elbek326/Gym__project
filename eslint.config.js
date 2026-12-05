import js from '@eslint/js';
import globals from 'globals';

export default [
  { ignores: ['**/dist/**', '**/node_modules/**', 'legacy/**', 'docs/**', 'client/public/**', 'client/src/core/__tests__/**/_*.js'] },
  js.configs.recommended,
  {
    languageOptions: { ecmaVersion: 'latest', sourceType: 'module' },
    rules: {
      'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none' }],
      // The client still has ~766 `var` (artifact-era code): not rewritten, so no-var is OFF for client/src. The server has none, so the
      // override at the end turns it on as an error for server/ (new server code cannot add one).
      'no-var': 'off',
      'prefer-const': 'off',
      eqeqeq: ['error', 'smart'],
    },
  },
  { files: ['client/src/**/*.js'], ignores: ['client/src/**/__tests__/**', 'client/src/face/worker*.js'], languageOptions: { globals: { ...globals.browser } } },
  { files: ['client/src/face/worker*.js'], languageOptions: { globals: { ...globals.worker } } },
  { files: ['client/scripts/**', 'client/vite.config.js', 'server/**/*.js', 'server/**/*.mjs', 'eslint.config.js'], languageOptions: { globals: { ...globals.node } } },
  { files: ['client/src/**/__tests__/**'], languageOptions: { globals: { ...globals.node, ...globals.browser } } },
  // no-var: error for the server
  { files: ['server/**/*.{js,mjs}'], rules: { 'no-var': 'error' } },
];
