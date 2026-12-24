// The mechanical part of moving a script of web/ to TypeScript, in two steps that are two commits
// (docs/development.md, "Moving a file to TypeScript", says why, and what is left for you). It goes when web/ has no
// script of ours left.
//   node tests/toolchain.js run tests/port-to-ts.js vars web/call.js          var -> const and let, in place
//   node tests/toolchain.js run tests/port-to-ts.js look web/call.js          what is in it: what could go in a module
//   node tests/toolchain.js run tests/port-to-ts.js move web/call.js plan.json   web/src/call.ts and its modules
// plan.json: {"call/caps.ts": ["capsText", "clampCaps"], ...}, names from `look`; the entry keeps the rest.
'use strict';
const fs = require('fs'),
  path = require('path');
const { Linter } = require('eslint');

const REPO = path.join(__dirname, '..');
const LANGUAGE = { ecmaVersion: 2022, sourceType: 'script' };

function parse(code) {
  const linter = new Linter();
  const wrong = linter.verify(code, { languageOptions: LANGUAGE });
  if (wrong.length) throw new Error(`line ${wrong[0].line}: ${wrong[0].message}`);
  return linter.getSourceCode();
}

const isFunction = n => /Function/.test(n.type);
function* above(node) {
  for (let n = node.parent; n; n = n.parent) yield n;
}
const functionOf = node => [...above(node)].find(n => isFunction(n) || n.type === 'Program');
const within = (inner, outer) => inner.range[0] >= outer.range[0] && inner.range[1] <= outer.range[1];

/** The (function () { ... })() a script is: its body, and the scope its names are in. */
function wrapper(source) {
  const call = source.ast.body.map(s => s.expression).find(e => e?.type === 'CallExpression' && isFunction(e.callee));
  if (!call) throw new Error('no (function () { ... })() in it');
  return { fn: call.callee, body: call.callee.body.body, scope: source.scopeManager.acquire(call.callee) };
}

// ---- vars ----

const LOOP = /^(For|While|DoWhile)/;
const variablesOf = (source, declaration) => source.scopeManager.getDeclaredVariables(declaration);
const onlyMade = v => v.defs.length === 1 && v.defs[0].node.init && v.references.every(r => !r.isWrite() || r.init);

/** `let a = 1, b;` where only one of them ever changes: two statements, so that the other can be a const. */
const splitMixed = {
  meta: { fixable: 'code' },
  create(context) {
    const source = context.sourceCode;
    return {
      VariableDeclaration(node) {
        if (node.kind !== 'let' || LOOP.test(node.parent.type)) return;
        const stays = node.declarations.map(d => variablesOf(source, d).every(onlyMade));
        const cuts = node.declarations.slice(1).filter((_, i) => stays[i] !== stays[i + 1]);
        if (!cuts.length) return;
        context.report({
          node,
          message: 'mixed',
          fix: fixer =>
            cuts
              .map(d => {
                const comma = source.getTokenBefore(d);
                return [fixer.replaceText(comma, ';'), fixer.insertTextBefore(d, 'let ')];
              })
              .flat()
        });
      }
    };
  }
};

const RULES = {
  plugins: { port: { rules: { split: splitMixed } } },
  rules: { 'no-var': 'error', 'prefer-const': 'error', 'port/split': 'error' }
};
const fixed = code => new Linter().verifyAndFix(code, { languageOptions: LANGUAGE, ...RULES }).output;

/**
 * The functions of the script that run while it loads, before position `at`, each with the one that calls it. Counts too
 * many (a listener's too) rather than too few. A name that is only put somewhere (`C.log = log`) isn't called.
 */
function reachedBefore(source, at) {
  const { fn, scope } = wrapper(source);
  const made = new Map(); // the function a name stands for
  for (const v of scope.variables) {
    const d = v.defs[0]?.node;
    const f = d?.type === 'FunctionDeclaration' ? d : d?.init && isFunction(d.init) ? d.init : null;
    if (f) made.set(v, f);
  }
  const stored = id =>
    (id.parent.type === 'Property' && id.parent.value === id) ||
    (id.parent.type === 'AssignmentExpression' && id.parent.right === id) ||
    (id.parent.type === 'VariableDeclarator' && id.parent.init === id);
  const runsAtLoad = id => {
    for (const n of above(id)) {
      if (n === fn) return true;
      if (isFunction(n) && !(n.parent.type === 'CallExpression')) return false;
    }
    return false;
  };
  const reached = new Map();
  const todo = [];
  const reach = (v, by) => {
    if (!made.has(v) || reached.has(v)) return;
    reached.set(v, by);
    todo.push(v);
  };
  for (const v of made.keys())
    for (const r of v.references)
      if (r.identifier.range[0] < at && !r.init && !stored(r.identifier) && runsAtLoad(r.identifier)) reach(v, null);
  while (todo.length) {
    const by = todo.pop();
    for (const v of made.keys())
      if (v.references.some(r => within(r.identifier, made.get(by)) && !stored(r.identifier))) reach(v, by);
  }
  return [...reached].map(([v, by]) => ({ name: v.name, by: by?.name ?? 'the script itself', fn: made.get(v) }));
}

/** Why a `var` can't just be a `let`; `look`: it can, if what is said holds. */
function reasons(source, declaration) {
  const out = [];
  const block = [...above(declaration)].find(
    n => /^(BlockStatement|Program|SwitchStatement)$/.test(n.type) || LOOP.test(n.type)
  );
  const loop = [...above(declaration)].find(n => LOOP.test(n.type) || isFunction(n));
  const top = functionOf(declaration) === wrapper(source).fn;
  for (const v of variablesOf(source, declaration)) {
    const say = (why, look = false) => out.push({ name: v.name, why, look });
    const refs = v.references.map(r => r.identifier);
    if (v.defs.length > 1) say(`declared ${v.defs.length} times (lines ${v.defs.map(d => d.name.loc.start.line)})`);
    const outside = refs.filter(r => !within(r, block));
    if (outside.length) say(`used outside its block (lines ${outside.map(r => r.loc.start.line)})`);
    if (LOOP.test(loop?.type ?? '')) {
      if (!v.defs[0].node.init && !LOOP.test(declaration.parent.type)) say('keeps its value from one turn to the next');
      if (refs.some(r => functionOf(r) !== functionOf(declaration)))
        say('a function made in a loop holds it: each turn has its own as a let');
    }
    const early = refs.filter(r => r.range[0] < v.defs[0].node.range[1] && r !== v.defs[0].name);
    if (early.some(r => functionOf(r) === functionOf(declaration))) say('used above its line');
    const readers = early.filter(r => functionOf(r) !== functionOf(declaration));
    if (!readers.length) continue;
    const own = readers.filter(r => within(r, v.defs[0].node));
    if (own.length) say('its own value has a function that reads it: fine if that runs later', true);
    if (top) {
      const by = reachedBefore(source, declaration.range[0]).filter(f => readers.some(r => within(r, f.fn)));
      for (const f of by) say(`read by ${f.name}() before it is there (called by ${f.by})`);
    } else if (own.length < readers.length) say('read by a function above it: fine if that runs later', true);
  }
  return out;
}

/** What each statement of the script makes, and what of it a name stands for. */
function statementsOf(source) {
  const { body, scope } = wrapper(source);
  const owner = new Map(); // a name of the script's -> the statement that makes it
  const made = node => {
    if (node.type === 'FunctionDeclaration') return [node.id.name];
    return (node.declarations ?? []).flatMap(d => variablesOf(source, d)).map(v => v.name);
  };
  const all = body.map(node => ({ node, names: made(node) }));
  for (const st of all) for (const n of st.names) owner.set(n, st);
  for (const st of all) {
    st.uses = new Map(); // the script's names it reads, and whether it sets them
    for (const v of scope.variables)
      for (const r of v.references)
        if (within(r.identifier, st.node) && owner.get(v.name) !== st)
          st.uses.set(v.name, (st.uses.get(v.name) ?? false) || r.isWrite());
  }
  return { all, owner };
}

function vars(code) {
  const looked = [],
    left = [];
  code = fixed(code);
  let source = parse(code);
  const edits = [];
  (function walk(node) {
    if (node.type === 'VariableDeclaration' && node.kind === 'var') {
      const why = reasons(source, node);
      const said = why.map(w => `  ${node.loc.start.line}: ${w.name}: ${w.why}`);
      if (why.every(w => w.look)) {
        edits.push(node.range[0]);
        looked.push(...said);
      } else left.push(...said);
    }
    for (const key of source.visitorKeys[node.type]) [node[key]].flat().forEach(n => n && walk(n));
  })(source.ast);
  for (const at of edits.reverse()) code = code.slice(0, at) + 'let' + code.slice(at + 3);
  code = fixed(code);
  // a function further down that runs before the line that makes what it reads
  source = parse(code);
  for (const { node } of statementsOf(source).all) {
    if (node.type !== 'VariableDeclaration' || node.kind === 'var') continue;
    const reached = reachedBefore(source, node.range[0]);
    for (const v of node.declarations.flatMap(d => variablesOf(source, d)))
      for (const f of reached)
        if (v.references.some(r => within(r.identifier, f.fn)))
          left.push(`  ${node.loc.start.line}: ${v.name}: read by ${f.name}() before it is there (called by ${f.by})`);
  }
  return { code, looked, left };
}

// ---- look ----

// what a helper may use and still be one: no page, no clock, nothing kept
const PLAIN = new Set(
  `Array Object String Number Boolean Math JSON Map Set Date RegExp Error Promise Uint8Array Uint16Array Float32Array
  DataView ArrayBuffer Infinity NaN undefined isFinite isNaN parseInt parseFloat encodeURIComponent decodeURIComponent
  TextEncoder TextDecoder URL Symbol`.split(/\s+/)
);

const CHANGERS = /^(push|pop|shift|unshift|splice|sort|reverse|fill|set|add|delete|clear)$/;
/** Whether something is put into what the name stands for: a `const` object that keeps the script's state. */
const changes = v =>
  v.references.some(r => {
    let n = r.identifier;
    while (n.parent.type === 'MemberExpression' && n.parent.object === n) n = n.parent;
    if (n === r.identifier) return false;
    const by = n.parent;
    return (
      (by.type === 'AssignmentExpression' && by.left === n) ||
      by.type === 'UpdateExpression' ||
      (by.type === 'UnaryExpression' && by.operator === 'delete') ||
      (by.type === 'CallExpression' && by.callee === n && CHANGERS.test(n.property.name))
    );
  });

/** What makes a name of the script's no pure helper, for those that aren't. */
function impure(source, { all, owner }) {
  const why = new Map();
  for (const v of wrapper(source).scope.variables)
    if (owner.get(v.name)?.node.type === 'VariableDeclaration' && changes(v)) why.set(v.name, 'it changes');
  const page = source.scopeManager.globalScope.through.concat(
    source.scopeManager.globalScope.variables.flatMap(v => (v.defs.length ? [] : v.references))
  );
  for (const st of all) {
    const out = page.find(r => within(r.identifier, st.node) && !PLAIN.has(r.identifier.name));
    const lets = st.node.type === 'VariableDeclaration' && st.node.kind !== 'const';
    const set = [...st.uses].find(([, sets]) => sets);
    const reason = out ? out.identifier.name : lets ? 'it changes' : set ? `sets ${set[0]}` : null;
    if (reason) st.names.forEach(n => why.set(n, reason));
  }
  for (let more = true; more;) {
    more = false;
    for (const st of all)
      for (const n of st.names)
        if (!why.has(n)) {
          const by = [...st.uses.keys()].find(u => why.has(u) && owner.has(u));
          if (by) more = !!why.set(n, by);
        }
  }
  return why;
}

function look(code) {
  const source = parse(code);
  const parts = statementsOf(source);
  const why = impure(source, parts);
  return parts.all
    .filter(st => st.names.length)
    .map(({ node, names }) => {
      const reason = names.map(n => why.get(n)).find(Boolean);
      return `${node.loc.start.line}-${node.loc.end.line}\t${reason ? '     ' + reason : 'pure'}\t${names.join(' ')}`;
    });
}

// ---- move ----

/** Statements that are there for Node alone, or for the wrapper: a module needs none of them. */
function onlyForNode(source, parts) {
  const text = n => source.getText(n);
  const drop = new Set(),
    exported = new Set(),
    stops = [];
  for (const st of parts.all) {
    if (st.node.directive) drop.add(st);
    if (st.node.type !== 'IfStatement') continue;
    const returns =
      st.node.consequent.type === 'ReturnStatement' || st.node.consequent.body?.[0]?.type === 'ReturnStatement';
    if (returns && text(st.node.test) === "typeof window === 'undefined'") drop.add(st);
    else if (returns) stops.push(`line ${st.node.loc.start.line}: a module can't return: if (${text(st.node.test)})`);
    if (!/^typeof module\b/.test(text(st.node.test)) || st.node.alternate) continue;
    drop.add(st);
    for (const n of st.uses.keys()) {
      exported.add(n);
      const table = parts.owner.get(n); // `const helpers = { a: a, ... }` and `helpers.b = b;`, for the tests alone
      if (table?.node.declarations?.[0].init?.type !== 'ObjectExpression') continue;
      const adds = parts.all.filter(
        o => text(o.node).startsWith(`${n}.`) && o.node.expression?.left?.object.name === n
      );
      for (const o of [table, ...adds]) o.uses.forEach((_, u) => exported.add(u));
      if (!parts.all.some(o => o !== st && o !== table && !adds.includes(o) && o.uses.has(n)))
        [table, ...adds].forEach(o => drop.add(o));
    }
  }
  return { drop, exported, stops };
}

/** The script as an entry and its modules: {files: Map(path in web/src/ -> text), left: what is for a person}. */
function move(code, entry, plan) {
  code = code.replace(/\r\n/g, '\n');
  let source = parse(code);
  const unused = []; // `catch (e) {}`
  (function walk(node) {
    if (node.type === 'CatchClause' && node.param && variablesOf(source, node).every(v => !v.references.length))
      unused.push([source.getTokenBefore(node.param).range[0], source.getTokenAfter(node.param).range[1]]);
    for (const key of source.visitorKeys[node.type]) [node[key]].flat().forEach(n => n && walk(n));
  })(source.ast);
  for (const [a, b] of unused.reverse()) code = code.slice(0, a).trimEnd() + ' ' + code.slice(b).trimStart();
  source = parse(code);

  const parts = statementsOf(source);
  const { drop, exported, stops } = onlyForNode(source, parts);
  const left = stops;
  const fileOf = new Map();
  for (const [file, names] of Object.entries(plan))
    for (const n of names) {
      const st = parts.owner.get(n);
      if (!st) throw new Error(`${file}: the script makes no ${n}`);
      if ((fileOf.get(st) ?? file) !== file) throw new Error(`${n} is made together with a name of ${fileOf.get(st)}`);
      fileOf.set(st, file);
    }
  for (const st of parts.all) if (!fileOf.has(st)) fileOf.set(st, entry);

  // who needs what of whom
  const imports = new Map([...new Set(fileOf.values())].map(f => [f, new Map()]));
  const exports_ = new Set();
  for (const st of parts.all) {
    if (drop.has(st)) continue;
    const file = fileOf.get(st);
    for (const [name, sets] of st.uses) {
      const from = fileOf.get(parts.owner.get(name));
      if (!from || from === file) continue;
      if (from === entry) left.push(`${file}: ${st.names[0]} needs ${name}, which stays in ${entry}`);
      if (sets) left.push(`${file}: line ${st.node.loc.start.line} sets ${name}, which is ${from}'s`);
      exports_.add(name);
      const of = imports.get(file);
      of.set(from, (of.get(from) ?? new Set()).add(name));
    }
  }
  for (const n of exported) if (parts.owner.has(n) && fileOf.get(parts.owner.get(n)) !== entry) exports_.add(n);

  // each statement with the comments above it, and one after it on its line
  const { fn } = wrapper(source);
  let at = fn.body.range[0] + 1;
  const text = new Map([...imports.keys()].map(f => [f, '']));
  for (const st of parts.all) {
    let end = st.node.range[1];
    end += /^[ \t]*(\/\/[^\n]*|\/\*[^\n]*\*\/[ \t]*(?=\n))?/.exec(code.slice(end))[0].length;
    let piece = code.slice(at, end);
    if (st.names.some(n => exports_.has(n))) {
      const start = st.node.range[0] - at;
      piece = piece.slice(0, start) + 'export ' + piece.slice(start);
    }
    at = end;
    if (!drop.has(st)) text.set(fileOf.get(st), text.get(fileOf.get(st)) + piece);
  }
  const rest = code.slice(at, fn.body.range[1] - 1);
  text.set(entry, text.get(entry) + rest);

  const files = new Map();
  for (const [file, body] of text) {
    const lines = [...imports.get(file)].sort().map(([from, names]) => {
      const rel = path.posix.relative(path.posix.dirname(file), from);
      return `import { ${[...names].sort().join(', ')} } from '${rel.startsWith('.') ? rel : './' + rel}';\n`;
    });
    const head = file === entry ? code.slice(0, source.ast.body[0].range[0]) : '';
    files.set(file, `${head}${lines.join('')}\n${body.replace(/^ {2}/gm, '').trim()}\n`);
  }
  return { files, left };
}

module.exports = { look, move, vars };

async function pretty(file, text) {
  const prettier = require('prettier');
  const options = await prettier.resolveConfig(path.join(REPO, 'package.json'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, await prettier.format(text, { ...options, filepath: file }));
}

async function main([what, file, planFile]) {
  const code = file && fs.readFileSync(file, 'utf8');
  if (what === 'vars' && code) {
    const got = vars(code);
    await pretty(file, got.code);
    console.log(['for you (line numbers from before prettier):', ...got.left].join('\n'));
    console.log(['changed; look at each once:', ...got.looked].join('\n'));
  } else if (what === 'look' && code) console.log(look(code).join('\n'));
  else if (what === 'move' && code && planFile) {
    const src = path.join(path.dirname(file), 'src');
    const { files, left } = move(
      code,
      path.basename(file, '.js') + '.ts',
      JSON.parse(fs.readFileSync(planFile, 'utf8'))
    );
    for (const name of files.keys())
      if (fs.existsSync(path.join(src, name))) throw new Error(`${name} is there already`);
    for (const [name, text] of files) await pretty(path.join(src, name), text);
    fs.unlinkSync(file);
    console.log(['for you:', ...left.map(l => '  ' + l)].join('\n'));
  } else throw new Error('usage: port-to-ts.js vars|look <web/x.js>, or move <web/x.js> <plan.json>');
}

if (require.main === module)
  main(process.argv.slice(2)).catch(e => {
    console.error(e.message);
    process.exit(1);
  });
