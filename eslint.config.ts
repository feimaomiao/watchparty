// Lint for web/src/ and for what runs in Node (tests/, the build, this file): nothing there is `any`, and no type is
// claimed that wasn't checked. An exception goes on its own line (eslint-disable-next-line the-rule -- the reason); one for
// a whole file is refused by tests/server/test_web_lint.py, which also shows each rule at work.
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

// `{}` finds things nobody put there (`{}['constructor']`), and people choose the keys (usernames, emote names).
// A map is what a string can index: {} where such a type is expected, {} with no type yet, { [key]: x }, and what
// Object.fromEntries() and Object.assign({}, ...) make.
interface Typed {
  program: Program;
  esTreeNodeToTSNodeMap: { get(node: Rule.Node): Expression }; // (for a node that is one)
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
// a word that could name one: `white`, `1px solid red`
const COLOR_WORD = '/(?<![\\w.-])(?!(?:var|none|transparent|currentcolor|inherit|solid|dashed|dotted)\\b)[a-z]{3,}/i';
const SET_HTML = 'AssignmentExpression[left.property.name=/^(inner|outer)HTML$/]';
type Refused = [selector: string, message: string];
// `let x!: T`, and `x!: T` or `declare x: T` in a class, are `x!` once more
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
  // (under another name, the line above wouldn't know it; `X.Portal` in a type is none)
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
  // (what is written there whole may be HTML)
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
// What has a component in ui/, with what every one of ours does. (A text field of its own look, a file's and what a page's own
// script draws are written out.)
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
  // `as X` and `<X>` (not `as const`), `x!` and @ts-expect-error all silence the type checker; recommended
  // already refuses `any`, written or let in from JSON.parse and the like (no-unsafe-*)
  '@typescript-eslint/consistent-type-assertions': ['error', { assertionStyle: 'never' }],
  '@typescript-eslint/no-non-null-assertion': 'error',
  '@typescript-eslint/ban-ts-comment': [
    'error',
    { 'ts-expect-error': true, 'ts-ignore': true, 'ts-nocheck': true, 'ts-check': false }
  ],
  // A switch over a union names every member, those it does nothing for too, and a `default` doesn't stand in for
  // one: a message that is new in messages.py is then refused until somebody says who hears it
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
// What the pages alone have to keep to (popups, HTML, how a browser finds a package) isn't asked here.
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

// React: a view draws with ui/, which is where popups, focus and the error boundary are seen to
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
// By their names alone, or the rules above that go by a name (useEffect), and the one for createContext, miss `React.`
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

// (a .js is somebody else's, or one of the three that harness pages load as they are: test_web_lint.py)
export default defineConfig(globalIgnores(['**/*.js']), everywhere, inNode, views, viewsOutsideOfUi, outsideOfUi, ui);
