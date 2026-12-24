// Lint for web/src/ alone: nothing there is `any`, and no type is claimed that wasn't checked. An exception
// goes on its own line (eslint-disable-next-line <rule>) with the reason.
'use strict';
const { defineConfig } = require('eslint/config');
const tseslint = require('typescript-eslint');

module.exports = defineConfig({
  files: ['web/src/**/*.{ts,tsx}'],
  extends: [tseslint.configs.recommendedTypeChecked],
  languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: __dirname } },
  linterOptions: { reportUnusedDisableDirectives: 'error' },
  rules: {
    // `as X` and `<X>` (not `as const`), `x!` and @ts-expect-error all silence the type checker; recommended
    // already refuses `any`, written or let in from JSON.parse and the like (no-unsafe-*)
    '@typescript-eslint/consistent-type-assertions': ['error', { assertionStyle: 'never' }],
    '@typescript-eslint/no-non-null-assertion': 'error',
    '@typescript-eslint/ban-ts-comment': [
      'error',
      { 'ts-expect-error': true, 'ts-ignore': true, 'ts-nocheck': true, 'ts-check': false }
    ],
    // Vite and tsc would find './part/x' too, Node doesn't, and the tests run on Node
    'no-restricted-imports': [
      'error',
      { patterns: [{ regex: '^\\.{1,2}/(?!.*\\.[a-z]+$)', message: "Name the file: './part/x.ts'." }] }
    ]
  }
});
