// Every class a React view names is in ui-base.css. Tailwind says nothing about one it doesn't know, and web/src/ui/base.css
// takes most of its own colors, shadows and radii away: text-white or shadow-lg would draw nothing.
// Run: node tests/web/test-view-classes.js
'use strict';
const assert = require('assert'),
  fs = require('fs'),
  path = require('path');
const ts = require('typescript');
const { WEB_DIST } = require('../toolchain');
const SRC = path.join(__dirname, '../../web/src').replace(/\\/g, '/');

// What has no rule there: the tests find an element by it, or another stylesheet has the rule (.material-icons, and
// .bad in signin-view.tsx's own [&>.bad]).
const HOOKS = ['bad', 'changed', 'clr', 'material-icons', 'nav', 'note', 'on', 'page', 'save', 'saveNote'];

/**
 * word -> where it is written, for the classes in `files` (`made`: a file that is on no disk, for the test of this): what
 * a className is, and what cn() and cva() are given, through the names of constants. Something it can't read is an error.
 */
function classes(files, made = {}) {
  const options = { jsx: ts.JsxEmit.ReactJSX, allowImportingTsExtensions: true, noEmit: true, types: [] };
  options.module = ts.ModuleKind.ESNext;
  options.moduleResolution = ts.ModuleResolutionKind.Bundler;
  const host = ts.createCompilerHost(options),
    { readFile, fileExists } = host;
  host.readFile = f => made[f] ?? readFile(f);
  host.fileExists = f => f in made || fileExists(f);
  host.getSourceFile = (f, how) => {
    const text = host.readFile(f);
    return text === undefined ? undefined : ts.createSourceFile(f, text, how, true);
  };
  const program = ts.createProgram(files, options, host),
    checker = program.getTypeChecker();
  const found = new Map(),
    read = new Set();
  const calls = (node, ...names) => ts.isCallExpression(node) && names.includes(node.expression.getText());
  const at = node => {
    const file = node.getSourceFile();
    return `${path.basename(file.fileName)}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
  };
  function declared(name) {
    let symbol = checker.getSymbolAtLocation(name);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    return symbol?.valueDeclaration;
  }
  function take(node) {
    if (read.has(node)) return;
    read.add(node);
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)) {
      for (const word of node.text.split(/\s+/).filter(Boolean)) if (!found.has(word)) found.set(word, at(node));
    } else if (ts.isTemplateExpression(node)) {
      take(node.head);
      for (const part of node.templateSpans) [part.expression, part.literal].forEach(take);
    } else if (ts.isConditionalExpression(node)) {
      [node.whenTrue, node.whenFalse].forEach(take);
    } else if (ts.isBinaryExpression(node) && ['&&', '||', '??', '+'].includes(node.operatorToken.getText())) {
      if (node.operatorToken.getText() !== '&&') take(node.left);
      take(node.right);
    } else if (ts.isObjectLiteralExpression(node) && !calls(node.parent, 'cn')) {
      for (const p of node.properties)
        if (p.name?.getText() !== 'defaultVariants') take(ts.isPropertyAssignment(p) ? p.initializer : p);
    } else if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      take(node.expression); // (TONES[tone]: any of them)
    } else if (ts.isParenthesizedExpression(node) || ts.isJsxExpression(node)) {
      take(node.expression);
    } else if (calls(node, 'cn', 'cva')) {
      node.arguments.forEach(take);
    } else if (ts.isIdentifier(node) && node.text !== 'undefined') {
      const from = declared(node);
      if (from && ts.isVariableDeclaration(from) && from.initializer) take(from.initializer);
      // (what a component was given is read where it is written)
      else if (!from || !(ts.isParameter(from) || ts.isBindingElement(from))) unread(node);
    } else if (ts.isCallExpression(node)) {
      const made = ts.isIdentifier(node.expression) && declared(node.expression);
      if (!made || !ts.isVariableDeclaration(made) || !made.initializer || !calls(made.initializer, 'cva'))
        unread(node);
    } else if (!/^(undefined|null|false)$/.test(node.getText())) unread(node);
  }
  const unread = node => {
    throw new Error(`${at(node)}: which classes are these? ${node.getText()}`);
  };
  function look(node) {
    if (ts.isJsxAttribute(node) && node.name.getText() === 'className') take(node.initializer);
    if (calls(node, 'cn', 'cva')) take(node);
    ts.forEachChild(node, look);
  }
  for (const file of files) look(program.getSourceFile(file));
  return found;
}

const css = fs.readFileSync(path.join(WEB_DIST, 'ui-base.css'), 'utf8');
/** Whether the stylesheet has a rule for it. A class is written there with a \ before all but letters, digits, - and _. */
const has = word => {
  const written = '.' + word.replace(/[^\w-]/g, '\\$&');
  for (let i = css.indexOf(written); i >= 0; i = css.indexOf(written, i + 1))
    if (!/[\w\\-]/.test(css[i + written.length])) return true;
  return false;
};
const unknown = found => [...found.keys()].filter(word => !HOOKS.includes(word) && !has(word));

// ---- it finds one, wherever a view can have it ----
const view = `${SRC}/made.tsx`;
const inView = (body, top = '') =>
  classes([view], {
    [view]:
      `import { cn } from 'cn';\nimport { cva } from 'class-variance-authority';\nimport { TONE } from './tone.ts';\n${top}\n` +
      `export const A = ({ on, className }: { on: string; className?: string }) => ${body};\n`,
    [`${SRC}/tone.ts`]: "export const TONE = { a: 'text-white', b: 'flex' };"
  });
for (const [body, top] of [
  ['<p className="flex text-white" />'],
  ["<p className={cn('flex', className, 'text-white')} />"],
  ["<p className={on === 'grid-x' ? 'flex' : 'text-white'} />"],
  ["<p className={cn(on === 'grid-x' && 'text-white')} />"],
  ['<p className={`flex ${className} text-white`} />'],
  ['<p className={BOX} />', "const BOX = 'flex ' + 'text-white';"],
  ['<p className={TONE[on]} />'],
  ['<p className={box({ size: on })} />', "const box = cva('flex', { variants: { size: { big: 'text-white' } } });"],
  [
    "<p className={box()} />;\nexport const b = cn(cva('text-white', { defaultVariants: { size: 'big' } }))",
    'const box = cva("flex");'
  ]
])
  assert.deepStrictEqual(unknown(inView(body, top)), ['text-white'], body);
for (const body of [
  '<p className={on.trim()} />',
  "<p className={cn({ 'text-white': on })} />",
  '<p className={gone} />'
])
  assert.throws(() => inView(body), /which classes are these/, body);
for (const [word, there] of [
  ['flex', true],
  ['fle', false],
  ['hover:bg-ink/8', true],
  ['hover:bg-ink', false],
  ['hidden', false] // (that is an attribute)
])
  assert.strictEqual(has(word), there, word);

// ---- our views ----
const views = fs
  .readdirSync(SRC, { recursive: true })
  .filter(f => f.endsWith('.tsx'))
  .map(f => `${SRC}/${f.replace(/\\/g, '/')}`);
const ours = classes(views);
assert(ours.size > 150, `it read them: ${ours.size}`);
assert.deepStrictEqual(
  unknown(ours).map(word => `${ours.get(word)}: ${word}`),
  [],
  'no such class in ui-base.css: a token is missing (web/src/ui/base.css), or it is a name for the tests (HOOKS)'
);
assert.deepStrictEqual(
  HOOKS.filter(word => !ours.has(word)),
  [],
  'in no view any more: take it out of HOOKS'
);
console.log(`all ${ours.size} classes of the views are there`);
