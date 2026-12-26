import type { Linter, Rule } from 'eslint';
import { defineConfig, globalIgnores } from 'eslint/config';
import hooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';
import type { Expression, Program, Type } from 'typescript';

// Vite and tsc find './part/x' too, and './part/x.js' when there is only x.ts. Node doesn't, which runs the tests.
const fileName: Rule.RuleModule = {
  create(context) {
    const check = (node: Rule.Node) => {
      const source = 'source' in node && node.source;
      if (!source || source.type !== 'Literal' || typeof source.value !== 'string') return;
      if (/^\.{1,2}(\/|$)/.test(source.value) && !/\.(tsx?|css)$/.test(source.value))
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

interface Typed {
  program: Program;
  esTreeNodeToTSNodeMap: { get(node: Rule.Node): Expression };
}
const isTyped = (services: unknown): services is Typed =>
  typeof services === 'object' && !!services && 'program' in services && 'esTreeNodeToTSNodeMap' in services;
const noPlainMap: Rule.RuleModule = {
  create(context) {
    const services: unknown = context.sourceCode.parserServices;
    if (!isTyped(services)) throw new Error('no types to go by in ' + context.filename);
    const { program, esTreeNodeToTSNodeMap } = services;
    const types = program.getTypeChecker();
    const isMap = (t: Type | undefined) => !!t && (t.isUnion() ? t.types : [t]).some(x => x.getStringIndexType());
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
        if (!empty && !node.properties.some(p => 'computed' in p && p.computed)) return;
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
const COLOR_WORD = '/(?<![\\w.-])(?!(?:var|none|transparent|currentcolor|inherit|solid|dashed|dotted)\\b)[a-z]{3,}/i';
const SET_HTML = 'AssignmentExpression[left.property.name=/^(inner|outer)HTML$/]';
type Refused = [selector: string, message: string];
const unset: Refused = ['[definite=true], PropertyDefinition[declare=true]', 'Give it a value, or a type with null.'];
const refused: Refused[] = [
  unset,
  [
    'CallExpression[callee.name=/^use(Layout|Insertion)?Effect$/] > ArrowFunctionExpression[expression=true]',
    'React calls what an effect returns when it is over, and scrollTo() and others return something: give it braces.'
  ],
  [
    "JSXOpeningElement[name.property.name='Portal']:matches(:has(> JSXAttribute[name.name='container']), " +
      ":not(:has(> JSXSpreadAttribute[argument.callee.name='usePopupPlace'])))",
    'A popup lies over the whole window, in fullscreen too, and is dark over the picture: {...usePopupPlace(anchor)}.'
  ],
  [
    "Identifier[name='Portal']:not(TSQualifiedName > Identifier), Literal[value='Portal']",
    'Write it where it is drawn: <Dialog.Portal {...usePopupPlace(anchor)}>.'
  ],
  [
    "ImportExpression[source.type='TemplateLiteral'], ImportExpression[source.value=/^[^.\\u002f]/]",
    'No browser finds a package by its name, and ours go by a plain string: import it at the top.'
  ],
  [
    "CallExpression[callee.name=/^(confirm|alert)$/], CallExpression[callee.object.name='window'][callee.property.name=/^(confirm|alert)$/]",
    'It stops the whole page, the film too: ui/ask.ts asks, and what went wrong is said where it was pressed.'
  ],
  ["JSXAttribute[name.name='dangerouslySetInnerHTML']", 'Text goes in as text.'],
  [
    `:matches(${SET_HTML} > .right, ${SET_HTML} BinaryExpression > *):not(Literal, BinaryExpression), ` +
      "MemberExpression[property.name='insertAdjacentHTML']",
    'Text goes in as text: textContent, or an element of its own.'
  ]
];
const refusedInViews: Refused[] = [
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
const notDrawnHere: Refused[] = [
  ["JSXOpeningElement[name.name='button']", 'Button of ui/button.tsx, or PlainButton for a look of room.css.'],
  ["JSXOpeningElement[name.name='select']", 'Select of ui/select.tsx.'],
  [
    "JSXOpeningElement[name.name='input'] > JSXAttribute[name.name='type'] > Literal[value=/^(checkbox|radio|range|color)$/]",
    'ui/ has Checkbox, Segmented and PickInput.'
  ]
];
const syntax = (list: Refused[]): Linter.RuleEntry => [
  'error',
  ...list.map(([selector, message]) => ({ selector, message }))
];

const strict = {
  extends: [tseslint.configs.recommendedTypeChecked],
  plugins: { wp: { rules: { 'file-name': fileName, 'no-plain-map': noPlainMap } } },
  linterOptions: { reportUnusedDisableDirectives: 'error' as const }
};
const strictRules: Linter.RulesRecord = {
  '@typescript-eslint/consistent-type-assertions': ['error', { assertionStyle: 'never' }],
  '@typescript-eslint/no-non-null-assertion': 'error',
  '@typescript-eslint/ban-ts-comment': [
    'error',
    { 'ts-expect-error': true, 'ts-ignore': true, 'ts-nocheck': true, 'ts-check': false }
  ],
  '@typescript-eslint/switch-exhaustiveness-check': 'error',
  'wp/file-name': 'error',
  'wp/no-plain-map': 'error'
};

const everywhere = {
  ...strict,
  files: ['web/src/**/*.{ts,tsx}'],
  languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
  rules: { ...strictRules, 'no-restricted-syntax': syntax(refused) }
};
const inNode = {
  ...strict,
  files: ['{tests,.claude/hooks,docs}/**/*.ts', 'build-web.ts', 'eslint.config.ts'],
  languageOptions: { parserOptions: { project: 'tests/tsconfig.json', tsconfigRootDir: import.meta.dirname } },
  rules: {
    ...strictRules,
    'no-restricted-syntax': syntax([unset]),
    // (node:test waits for its own tests, whoever else does)
    '@typescript-eslint/no-floating-promises': [
      'error',
      { allowForKnownSafeCalls: [{ from: 'package', package: 'node:test', name: ['test', 'describe', 'it'] }] }
    ]
  }
} satisfies Linter.Config & { extends: unknown };

const views = {
  files: ['web/src/**/*.tsx'],
  extends: [hooks.configs.flat.recommended],
  rules: { 'no-restricted-syntax': syntax([...refused, ...refusedInViews]) }
};
const viewsOutsideOfUi: Linter.Config = {
  files: ['web/src/**/*.tsx'],
  ignores: ['web/src/ui/**'],
  rules: { 'no-restricted-syntax': syntax([...refused, ...refusedInViews, ...notDrawnHere]) }
};
const react = { name: 'react', importNames: ['default'], message: "Import what you use: { useState } from 'react'." };
const outsideOfUi: Linter.Config = {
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
const ui: Linter.Config = {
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

export default defineConfig(globalIgnores(['**/*.js']), everywhere, inNode, views, viewsOutsideOfUi, outsideOfUi, ui);
