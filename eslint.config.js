// Lint for web/src/ alone: nothing there is `any`, and no type is claimed that wasn't checked. An exception
// goes on its own line (eslint-disable-next-line <rule> -- <reason>); one for a whole file is refused by
// tests/server/test_web_lint.py, which also shows each rule at work.
'use strict';
const { defineConfig } = require('eslint/config');
const tseslint = require('typescript-eslint');

// Vite and tsc find './part/x' too, and './part/x.js' when there is only x.ts. Node doesn't, and the tests run on Node.
const fileName = {
  create(context) {
    const check = ({ source }) => {
      if (source && /^\.{1,2}(\/|$)/.test(source.value) && !/\.(tsx?|css)$/.test(source.value))
        context.report({ node: source, message: "Name the file as it is: './part/x.ts'." });
    };
    return {
      ImportDeclaration: check,
      ExportNamedDeclaration: check,
      ExportAllDeclaration: check,
      ImportExpression: check
    };
  }
};

// `{}` finds things nobody put there (`{}['constructor']`), and people choose the keys (usernames, emote names).
// A map is what a string can index: {} where such a type is expected, {} with no type yet, { [key]: x }, and what
// Object.fromEntries() and Object.assign({}, ...) make.
const noPlainMap = {
  create(context) {
    const { program, esTreeNodeToTSNodeMap } = context.sourceCode.parserServices;
    const types = program.getTypeChecker();
    const isMap = t => !!t && (t.isUnion() ? t.types : [t]).some(x => x.getStringIndexType());
    const message = 'A plain object is no map: use a Map.';
    return {
      CallExpression(node) {
        const made = context.sourceCode.getText(node.callee);
        const first = node.arguments[0];
        const fresh = made === 'Object.assign' && !!first && first.type === 'ObjectExpression';
        if (made !== 'Object.fromEntries' && !fresh) return;
        const at = esTreeNodeToTSNodeMap.get(node);
        if (isMap(types.getContextualType(at)) || isMap(types.getTypeAtLocation(at))) context.report({ node, message });
      },
      ObjectExpression(node) {
        const empty = !node.properties.length;
        if (!empty && !node.properties.some(p => p.computed)) return;
        const at = esTreeNodeToTSNodeMap.get(node);
        const wanted = types.getContextualType(at);
        if (isMap(wanted) || isMap(types.getTypeAtLocation(at)) || (empty && !wanted))
          context.report({ node, message });
      }
    };
  }
};

module.exports = defineConfig({
  files: ['web/src/**/*.{ts,tsx}'],
  extends: [tseslint.configs.recommendedTypeChecked],
  languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: __dirname } },
  plugins: { wp: { rules: { 'file-name': fileName, 'no-plain-map': noPlainMap } } },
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
    // `let x!: T`, and `x!: T` or `declare x: T` in a class, are `x!` once more
    'no-restricted-syntax': [
      'error',
      {
        selector: '[definite=true], PropertyDefinition[declare=true]',
        message: 'Give it a value, or a type with null.'
      }
    ],
    // A switch over a union names every member, those it does nothing for too, and a `default` doesn't stand in for
    // one: a message that is new in messages.py is then refused until somebody says who hears it
    '@typescript-eslint/switch-exhaustiveness-check': 'error',
    'wp/file-name': 'error',
    'wp/no-plain-map': 'error'
  }
});
