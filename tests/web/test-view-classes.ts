// Every class a React view names is in ui-base.css. Tailwind says nothing about one it doesn't know, and web/src/ui/base.css
// takes most of its own colors, shadows and radii away: text-white or shadow-lg would draw nothing. A wp- class may be
// room.css's or chat-overlay.css's instead: what the page is laid out by, and what a view has in common with the scripts
// still in web/.
// Run: node tests/web/test-view-classes.ts
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import toolchain from '../toolchain.ts';
import { there } from './typed.ts';

const { WEB_DIST } = toolchain;
const SRC = path.join(import.meta.dirname, '../../web/src').replace(/\\/g, '/');

// What has no rule there: the tests find an element by it, or another stylesheet has the rule (.material-icons, and
// .bad in signin-view.tsx's own [&>.bad]).
const HOOKS = [
  ...['bad', 'changed', 'clr', 'material-icons', 'nav', 'note', 'on', 'page', 'save', 'saveNote'],
  ...['wp-ed-row', 'wp-ed-movie'],
  ...['wp-ed-find', 'wp-ed-res', 'wp-res', 'wp-add', 'wp-whole', 'wp-show', 'wp-play', 'wp-eps', 'wp-badge-dl'],
  ...['wp-done', 'wp-show-n', 'wp-lc-dlg', 'wp-info-act', 'wp-info-epname', 'wp-info-strip', 'wp-info-tile'],
  ...['wp-info-tname', 'wp-info-tnext', 'wp-info-face', 'wp-face-pic'],
  ...['wp-gifs', 'wp-emote-pick', 'wp-gif-pick', 'wp-gif-add', 'wp-emote-head', 'wp-emote-empty', 'wp-gs', 'wp-gs-btn'],
  ...['wp-gs-more', 'wp-gifform', 'wp-gifform-pic', 'wp-gifform-name', 'wp-gifform-note']
];

/**
 * word -> where it is written, for the classes in `files` (`made`: a file that is on no disk, for the test of this): what
 * a className is, and what cn() and cva() are given, through the names of constants. Something it can't read is an error.
 */
function classes(files: string[], made = new Map<string, string>()) {
  const options: ts.CompilerOptions = {
    jsx: ts.JsxEmit.ReactJSX,
    allowImportingTsExtensions: true,
    noEmit: true,
    types: [],
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler
  };
  const host = ts.createCompilerHost(options),
    disk = { ...host };
  host.readFile = f => made.get(f) ?? disk.readFile(f);
  host.fileExists = f => made.has(f) || disk.fileExists(f);
  host.getSourceFile = (f, how) => {
    const text = host.readFile(f);
    return text === undefined ? undefined : ts.createSourceFile(f, text, how, true);
  };
  const program = ts.createProgram(files, options, host),
    checker = program.getTypeChecker();
  const found = new Map<string, string>(),
    read = new Set<ts.Node>();
  const calls = (node: ts.Node, ...names: string[]): node is ts.CallExpression =>
    ts.isCallExpression(node) && names.includes(node.expression.getText());
  const at = (node: ts.Node) => {
    const file = node.getSourceFile();
    return `${path.basename(file.fileName)}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
  };
  function declared(name: ts.Node) {
    let symbol = checker.getSymbolAtLocation(name);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    return symbol?.valueDeclaration;
  }
  // What a component was given is read where it is written, which is where it is called className. A default value
  // is written here.
  const ofPart = (from: ts.Node) => ts.isParameter(from) && !ts.isCallExpression(from.parent.parent); // (LIST.map(x => ...))
  const isGiven = (from: ts.Node): from is ts.BindingElement => ts.isBindingElement(from) && ofPart(from.parent.parent);
  /** All that a component was given, or the rest of it: props, ...props. */
  function isProps(node: ts.Node) {
    const from = ts.isIdentifier(node) && declared(node);
    return !!from && (ofPart(from) || (isGiven(from) && !!from.dotDotDotToken));
  }
  function take(node: ts.Node) {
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
      for (const p of node.properties) {
        const name = p.name?.getText(),
          value = ts.isPropertyAssignment(p) ? p.initializer : p;
        if (name === 'compoundVariants' && ts.isArrayLiteralExpression(value)) value.elements.forEach(compound);
        else if (name !== 'defaultVariants') take(value);
      }
    } else if (ts.isPropertyAccessExpression(node) && node.name.text === 'className' && isProps(node.expression)) {
      return;
    } else if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      take(node.expression); // (TONES[tone]: any of them)
    } else if (ts.isParenthesizedExpression(node) || ts.isJsxExpression(node)) {
      take(there(node.expression));
    } else if (calls(node, 'cn', 'cva')) {
      node.arguments.forEach(take);
    } else if (ts.isIdentifier(node) && node.text !== 'undefined') {
      const from = declared(node);
      if (from && ts.isVariableDeclaration(from) && from.initializer) take(from.initializer);
      else if (from && isGiven(from) && (from.propertyName ?? from.name).getText() === 'className') {
        if (from.initializer) take(from.initializer);
      } else unread(node);
    } else if (ts.isCallExpression(node)) {
      const made = ts.isIdentifier(node.expression) && declared(node.expression);
      if (!made || !ts.isVariableDeclaration(made) || !made.initializer || !calls(made.initializer, 'cva'))
        unread(node);
    } else if (!/^(undefined|null|false)$/.test(node.getText())) unread(node);
  }
  // { size: 'big', class: 'flex' }: the others say when
  function compound(node: ts.Expression) {
    if (!ts.isObjectLiteralExpression(node) || !node.properties.every(ts.isPropertyAssignment)) unread(node);
    for (const p of node.properties) if (/^class(Name)?$/.test(p.name.getText())) take(p.initializer);
  }
  function unread(node: ts.Node): never {
    throw new Error(`${at(node)}: which classes are these? ${node.getText()}`);
  }
  function look(node: ts.Node) {
    if (ts.isJsxAttribute(node) && node.name.getText() === 'className') take(there(node.initializer));
    if (calls(node, 'cn', 'cva')) take(node);
    if (ts.isJsxSpreadAttribute(node) && !isProps(node.expression)) {
      const type = checker.getTypeAtLocation(node.expression);
      if ((type.isUnion() ? type.types : [type]).some(t => t.getProperty('className'))) unread(node.expression);
    }
    ts.forEachChild(node, look);
  }
  for (const file of files) look(there(program.getSourceFile(file)));
  return found;
}

/**
 * The classes a stylesheet has rules for: of each selector the first, as another one in it has none by that. `any`: each
 * of them, for a stylesheet written by hand.
 */
function ruled(css: string, any = false) {
  const found = new Set<string>(),
    plain = css.replace(/\/\*[^]*?\*\/|(?<!\\)"[^"\n]*"/g, '');
  for (const [, heads = ''] of plain.matchAll(/((?:\\.|[^\\{};])+)\{/g))
    for (const head of heads.split(/(?<!\\),(?![^()]*\))/)) {
      const names = [...head.matchAll(/\.(?=[a-z_\\-])((?:\\[0-9a-f]{1,6} |\\.|[\w-])+)/gi)];
      // (\: is a colon, and a digit that comes first is written \32 with a space)
      const letter = (_: string, code: string, as?: string) => as ?? String.fromCodePoint(parseInt(code, 16));
      for (const [, name = ''] of any ? names : names.slice(0, 1))
        found.add(name.replace(/\\(?:([0-9a-f]{1,6}) |(.))/gi, letter));
    }
  return found;
}
const base = ruled(fs.readFileSync(path.join(WEB_DIST, 'ui-base.css'), 'utf8'));
const byHand = ['room.css', 'chat-overlay.css'].map(f => ruled(fs.readFileSync(path.join(WEB_DIST, f), 'utf8'), true));
const has = (word: string) => base.has(word) || (word.startsWith('wp-') && byHand.some(sheet => sheet.has(word)));
const unknown = (found: Map<string, string>) => [...found.keys()].filter(word => !HOOKS.includes(word) && !has(word));

// ---- it finds one, wherever a view can have it ----
const view = `${SRC}/made.tsx`;
const inView = (body: string, top = '') =>
  classes(
    [view],
    new Map([
      [
        view,
        `import { cn } from 'cn';\nimport { cva } from 'class-variance-authority';\nimport { TONE } from './tone.ts';\n${top}\n` +
          `export const A = ({ on, className }: { on: string; className?: string }) => ${body};\n`
      ],
      [`${SRC}/tone.ts`, "export const TONE = { a: 'text-white', b: 'flex' };"]
    ])
  );
const bodies: [body: string, top?: string][] = [
  ['<p className="flex text-white" />'],
  ["<p className={cn('flex', className, 'text-white')} />"],
  ["<p className={on === 'grid-x' ? 'flex' : 'text-white'} />"],
  ["<p className={cn(on === 'grid-x' && 'text-white')} />"],
  ['<p className={`flex ${className} text-white`} />'],
  ['<p className={BOX} />', "const BOX = 'flex ' + 'text-white';"],
  ['<p className={TONE[on]} />'],
  ['<p className={box({ size: on })} />', "const box = cva('flex', { variants: { size: { big: 'text-white' } } });"],
  [
    '<p className={box({ size: on })} />',
    "const box = cva('flex', { compoundVariants: [{ size: 'grid-x', class: 'text-white' }] });"
  ],
  ['<Part />', "const Part = ({ className = 'flex text-white' }) => <p className={className} />;"],
  [
    "<p className={box()} />;\nexport const b = cn(cva('text-white', { defaultVariants: { size: 'big' } }))",
    'const box = cva("flex");'
  ]
];
for (const [body, top] of bodies) assert.deepStrictEqual(unknown(inView(body, top)), ['text-white'], body);
for (const body of [
  '<p className={on.trim()} />',
  "<p className={cn({ 'text-white': on })} />",
  '<p className={gone} />',
  '<p className={on} />', // (written as another prop, where nothing looks for classes)
  '<p className={cn(on)} />',
  '<p className={a} />;\nconst { a } = TONE',
  "<>{LIST.map(x => <p className={x.className} />)}</>;\nconst LIST = [{ className: 'text-white' }]",
  "<p {...{ className: 'text-white' }} />",
  "<p {...more} />;\nconst more = { className: 'text-white' }",
  '<Part tone="text-white" />;\nconst Part = (props: { tone: string }) => <p className={props.tone} />',
  '<Part tone="text-white" />;\nconst Part = (p: { tone: string }) => <p {...{ className: p.tone }} />'
])
  assert.throws(() => inView(body), /which classes are these/, body);
// (what a component was given, and hands on: read where it is written)
for (const body of [
  '<p className={className} />',
  '<Part className="flex" />;\nconst Part = (props: { className?: string }) => <p className={cn(props.className)} />',
  '<Part className="flex" />;\nconst Part = (props: { className?: string }) => <p {...props} />',
  '<Part className="flex" />;\nconst Part = ({ on, ...rest }: { on?: 1; className?: string }) => <p {...rest} />',
  "<p {...more} />;\nconst more = { id: 'text-white' }"
])
  assert.deepStrictEqual(unknown(inView(body)), [], body);
const words: [word: string, is: boolean][] = [
  ['flex', true],
  ['fle', false],
  ['hover:bg-ink/8', true],
  ['hover:bg-ink', false],
  ['hidden', false], // (that is an attribute)
  ['5', false], // (a number)
  ['15s', false],
  ['bad', false], // (in another one's selector)
  ['wp-set-item', true], // (room.css's)
  ['wp-swatch--on', true], // (and there only together with another)
  ['wp-emote-zw', true], // (chat-overlay.css's)
  ['wp-set-itme', false]
];
for (const [word, is] of words) assert.strictEqual(has(word), is, word);

assert.deepStrictEqual(
  [...ruled('.\\32 xl\\:flex, :where(.space-x > :not(.last)) {} @media (width) { .a\\,b:is(.c, .d *) { top: .5px } }')],
  ['2xl:flex', 'space-x', 'a,b']
);

// ---- our views ----
const views = fs
  .readdirSync(SRC, { recursive: true, encoding: 'utf8' })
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
