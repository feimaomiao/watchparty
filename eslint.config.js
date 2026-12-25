// Lint for web/src/ alone: nothing there is `any`, and no type is claimed that wasn't checked. An exception
// goes on its own line (eslint-disable-next-line <rule> -- <reason>); one for a whole file is refused by
// tests/server/test_web_lint.py, which also shows each rule at work.
'use strict';
const { defineConfig } = require('eslint/config');
const hooks = require('eslint-plugin-react-hooks');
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

// What the syntax alone gives away. A later block's list of `no-restricted-syntax` would replace this one: every
// selector is in it, and one for a view says so by what it looks for.
const COLOR =
  '/(?:^|[\\s:(\\[,])#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})(?![\\w-])|\\b(?:rgba?|hsla?|hwb|(?:ok)?l(?:ch|ab)|color(?:-mix)?)\\(/i';
// a word that could name one: `white`, `1px solid red`
const COLOR_WORD = '/(?<![\\w.-])(?!(?:var|none|transparent|currentcolor|inherit|solid|dashed|dotted)\\b)[a-z]{3,}/i';
const SET_HTML = 'AssignmentExpression[left.property.name=/^(inner|outer)HTML$/]';
const refused = [
  // `let x!: T`, and `x!: T` or `declare x: T` in a class, are `x!` once more
  ['[definite=true], PropertyDefinition[declare=true]', 'Give it a value, or a type with null.'],
  [
    'CallExpression[callee.name=/^use(Layout|Insertion)?Effect$/] > ArrowFunctionExpression[expression=true]',
    'React calls what an effect returns when it is over, and scrollTo() and others return something: give it braces.'
  ],
  [
    "JSXOpeningElement[name.property.name='Portal']:matches(:has(> JSXAttribute[name.name='container']), " +
      ":not(:has(> JSXSpreadAttribute[argument.callee.name='usePopupPlace'])))",
    'A popup lies over the whole window, in fullscreen too, and is dark over the picture: {...usePopupPlace(anchor)}.'
  ],
  // (under another name, the line above wouldn't know it; `X.Portal` in a type is none)
  [
    "Identifier[name='Portal']:not(TSQualifiedName > Identifier), Literal[value='Portal']",
    'Write it where it is drawn: <Dialog.Portal {...usePopupPlace(anchor)}>.'
  ],
  [
    "ImportExpression[source.type='TemplateLiteral'], ImportExpression[source.value=/^[^.\\u002f]/]",
    'No browser finds a package by its name, and ours go by a plain string: import it at the top.'
  ],
  ["JSXAttribute[name.name='dangerouslySetInnerHTML']", 'Text goes in as text.'],
  // (what is written there whole may be HTML)
  [
    `:matches(${SET_HTML} > .right, ${SET_HTML} BinaryExpression > *):not(Literal, BinaryExpression), ` +
      "MemberExpression[property.name='insertAdjacentHTML']",
    'Text goes in as text: textContent, or an element of its own.'
  ]
];
const refusedInViews = [
  [
    "CallExpression[callee.name='createStore']",
    'What a view does (requests, timers, what is in its store) is a .ts module beside it: Node tests it there.'
  ],
  [`Literal[value=${COLOR}]`, "A color is a token of ui/base.css, or light mode and a room's own colors miss it."],
  [`TemplateElement[value.raw=${COLOR}]`, 'A color is a token of ui/base.css.'],
  [
    "JSXAttribute[name.name='style'] Property[key.name=/color$|^(background|fill|stroke|border|outline|boxShadow|textShadow)$/i] " +
      `Literal[value=${COLOR_WORD}]:not(BinaryExpression > Literal)`,
    'A color is a class of a token (text-dim), or var(--wp-...) of the palette.'
  ]
];
const syntax = list => ['error', ...list.map(([selector, message]) => ({ selector, message }))];

const everywhere = {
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
    'no-restricted-syntax': syntax(refused),
    // A switch over a union names every member, those it does nothing for too, and a `default` doesn't stand in for
    // one: a message that is new in messages.py is then refused until somebody says who hears it
    '@typescript-eslint/switch-exhaustiveness-check': 'error',
    'wp/file-name': 'error',
    'wp/no-plain-map': 'error'
  }
};

// React: a view draws with ui/, which is where popups, focus and the error boundary are seen to
const views = {
  files: ['web/src/**/*.tsx'],
  extends: [hooks.configs.flat.recommended],
  rules: { 'no-restricted-syntax': syntax([...refused, ...refusedInViews]) }
};
// By their names alone, or the rules above that go by a name (useEffect), and the one for createContext, miss `React.`
const react = { name: 'react', importNames: ['default'], message: "Import what you use: { useState } from 'react'." };
const outsideOfUi = {
  files: ['web/src/**/*.{ts,tsx}'],
  ignores: ['web/src/ui/**', 'web/src/ui-base.ts'],
  rules: {
    'no-restricted-imports': [
      'error',
      {
        paths: [react, { name: 'react-dom/client', message: 'mount() (ui/page.tsx) has the error boundary.' }],
        patterns: [{ group: ['@base-ui/*'], message: 'Give it a component in web/src/ui/, and use that.' }]
      }
    ]
  }
};
const ui = {
  files: ['web/src/ui/**'],
  rules: {
    'no-restricted-imports': [
      'error',
      react,
      {
        name: 'react',
        importNames: ['createContext'],
        message:
          'Each entry has its own copy of ui/, so one would not hear the other: hand it down, or keep it in the view.'
      }
    ]
  }
};

module.exports = defineConfig(everywhere, views, outsideOfUi, ui);
