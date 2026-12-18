const js = require('@eslint/js');
const globals = require('globals');
const react = require('eslint-plugin-react');

module.exports = [
  { ignores: ['**/dist/**', '**/coverage/**', '**/playwright-report/**', '**/test-results/**', 'frontend/e2e/.tmp/**'] },
  js.configs.recommended,
  {
    files: ['**/*.{js,jsx,cjs,mjs}'],
    languageOptions: { sourceType: 'commonjs' },
    rules: { 'no-unused-vars': ['error', { argsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_', ignoreRestSiblings: true }] },
  },
  { files: ['**/*.{js,cjs,mjs}'], ignores: ['frontend/src/**'], languageOptions: { globals: globals.node } },
  { files: ['tests/**/*.js'], languageOptions: { globals: globals.jest } },
  {
    files: ['frontend/**/*.{js,mjs,jsx}'],
    languageOptions: { sourceType: 'module', parserOptions: { ecmaFeatures: { jsx: true } } },
  },
  {
    files: ['frontend/src/**/*.{js,jsx}', 'frontend/e2e/**/*.js'],
    languageOptions: { globals: { ...globals.browser } },
    plugins: { react, 'react-hooks': require('eslint-plugin-react-hooks') },
    rules: { 'react-hooks/rules-of-hooks': 'error', 'react-hooks/exhaustive-deps': 'error', 'react/jsx-uses-vars': 'error', 'react/jsx-no-undef': 'error', 'react/jsx-no-duplicate-props': 'error' },
  },
  {
    files: ['frontend/src/pwa/sw.js'],
    languageOptions: { globals: { ...globals.serviceworker } },
  },
];
