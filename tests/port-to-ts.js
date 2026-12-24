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

/** Every node in `node`, itself first; not what is in one `visit` says false to. */
function each(source, node, visit) {
  if (visit(node) === false) return;
  for (const key of source.visitorKeys[node.type]) for (const n of [node[key]].flat()) if (n) each(source, n, visit);
}
function memo(make) {
  const made = new WeakMap();
  return key => made.get(key) ?? made.set(key, make(key)).get(key);
}

const isFunction = n => /Function/.test(n.type);
function* above(node) {
  for (let n = node.parent; n; n = n.parent) yield n;
}
const functionOf = node => [...above(node)].find(n => isFunction(n) || n.type === 'Program');
const within = (inner, outer) => inner.range[0] >= outer.range[0] && inner.range[1] <= outer.range[1];

/** The (function () { ... })() a script is: its body, and the scope its names are in. */
function wrapper(source) {
  const statement = source.ast.body.find(
    s => s.expression?.type === 'CallExpression' && isFunction(s.expression.callee)
  );
  if (!statement) throw new Error('no (function () { ... })() in it');
  const call = statement.expression;
  return { statement, fn: call.callee, body: call.callee.body.body, scope: source.scopeManager.acquire(call.callee) };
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

const keyOf = n => (n.type === 'MemberExpression' ? keyIn(n, n.property) : null);
const keyIn = (n, key) => (!n.computed ? (key.name ?? key.value) : key.type === 'Literal' ? key.value : null);

/** Where a value is only put, not run: the names (Identifier) and the keys (`.log`) it has from then on. */
function putIn(value) {
  let n = value;
  const out = [];
  for (; ; n = n.parent) {
    const by = n.parent;
    if ((by.type === 'ConditionalExpression' && by.test !== n) || by.type === 'LogicalExpression') continue;
    const to =
      by.type === 'AssignmentExpression' && by.right === n
        ? by.left
        : by.type === 'VariableDeclarator' && by.init === n
          ? by.id
          : null;
    if (to?.type === 'Identifier') out.push(to);
    else if (to && keyOf(to) !== null) out.push('.' + keyOf(to));
    else if (by.type === 'Property' && by.value === n && by.kind === 'init' && keyIn(by, by.key) !== null)
      out.push('.' + keyIn(by, by.key));
    if (by.type !== 'AssignmentExpression') return out;
  }
}

// what takes a function and never runs it before it returns
const LATER =
  /^(addEventListener|setTimeout|setInterval|requestAnimationFrame|requestIdleCallback|queueMicrotask|then|catch|finally)$/;
const runsLater = n =>
  n.parent.type === 'CallExpression' &&
  n.parent.callee !== n &&
  LATER.test(n.parent.callee.name ?? keyOf(n.parent.callee) ?? '');

/** What each identifier stands for, and which functions (or names of one) are put under a name or a key. */
const namesOf = memo(source => {
  const variable = new Map(),
    read = new Set(),
    under = new Map();
  for (const scope of source.scopeManager.scopes)
    for (const v of scope.variables) {
      for (const r of v.references) {
        variable.set(r.identifier, v);
        if (r.isRead()) read.add(r.identifier);
      }
      for (const d of v.defs) {
        variable.set(d.name, v);
        if (d.type === 'FunctionName') under.set(v, [d.node]);
      }
    }
  const put = (value, to) => {
    const key = typeof to === 'string' ? to : variable.get(to);
    if (key) under.set(key, [...(under.get(key) ?? []), value]);
  };
  each(source, source.ast, n => {
    if ((isFunction(n) && n.type !== 'FunctionDeclaration') || read.has(n)) putIn(n).forEach(to => put(n, to));
  });
  return { variable, read, under };
});

/**
 * Who reads the variable before its line is through: what of `root`, the function it is in, runs before, and all that calls.
 * A key is only a name (`C.log()` is any `log` put somewhere), so it finds too many rather than too few.
 */
function readEarly(source, v, declarator, root) {
  const { variable, read, under } = namesOf(source);
  const at = declarator.range[1];
  const out = [];
  const seen = new Set();
  const notYet = n => n.range[1] >= at && functionOf(n) === root;
  const reach = (key, by) => {
    for (const n of under.get(key) ?? []) {
      if (seen.has(n) || (n.type !== 'FunctionDeclaration' && notYet(n))) continue;
      seen.add(n);
      if (isFunction(n)) run(n, { name: `${key.name ?? key}()`, by: by.name });
      else reach(variable.get(n), by);
    }
  };
  const run = (fn, by) =>
    each(source, fn, n => {
      if (n !== fn && isFunction(n) && (n.type === 'FunctionDeclaration' || putIn(n).length || runsLater(n)))
        return false;
      if (fn === root && n.range[0] >= at) return false;
      if (n.type === 'MemberExpression' && !(n.parent.type === 'AssignmentExpression' && n.parent.left === n))
        reach('.' + keyOf(n), by);
      if (n.type === 'Property' && n.parent.type === 'ObjectPattern') reach('.' + keyIn(n, n.key), by);
      if (n.type !== 'Identifier' || !variable.has(n)) return;
      // `reasons` has a word for a function in its own value
      if (variable.get(n) === v && functionOf(n) !== root && !(fn === root && within(n, declarator))) {
        const inline = functionOf(n) !== fn || fn === root;
        out.push(inline ? { name: `the function of line ${functionOf(n).loc.start.line}`, by: by.name } : by);
      }
      if (read.has(n) && !putIn(n).length && !runsLater(n)) reach(variable.get(n), by);
    });
  if (v.references.some(r => functionOf(r.identifier) !== root)) run(root, { name: 'the lines above', by: '' });
  return [...new Set(out.map(f => `read by ${f.name} before it is there (called by ${f.by})`))];
}

/** Why a `var` can't just be a `let`; `look`: it can, if what is said holds. */
function reasons(source, declaration) {
  const out = [];
  const block = [...above(declaration)].find(
    n => /^(BlockStatement|Program|SwitchCase)$/.test(n.type) || LOOP.test(n.type)
  );
  const loop = [...above(declaration)].find(n => LOOP.test(n.type) || isFunction(n));
  const root = functionOf(declaration);
  if (root.type === 'Program')
    return [{ name: source.getText(declaration.declarations[0].id), why: 'outside the wrapper: it is on window too' }];
  let known = block.type === 'SwitchCase'; // eslint leaves each of these, and what a function reads
  for (const v of variablesOf(source, declaration)) {
    const say = (why, look = false) => out.push({ name: v.name, why, look });
    const refs = v.references.map(r => r.identifier);
    if (v.defs.length > 1) say(`declared ${v.defs.length} times (lines ${v.defs.map(d => d.name.loc.start.line)})`);
    const outside = refs.filter(r => !within(r, block));
    if (outside.length)
      say(
        `used outside its ${block.type === 'SwitchCase' ? 'case' : 'block'} (lines ${outside.map(r => r.loc.start.line)})`
      );
    if (LOOP.test(loop?.type ?? '')) {
      if (!v.defs[0].node.init && !LOOP.test(declaration.parent.type)) say('keeps its value from one turn to the next');
      if (refs.some(r => functionOf(r) !== functionOf(declaration)))
        say('a function made in a loop holds it: each turn has its own as a let');
    }
    const early = refs.filter(r => r.range[0] < v.defs[0].node.range[1] && r !== v.defs[0].name);
    if (early.some(r => functionOf(r) === functionOf(declaration))) say('used above its line');
    known ||= early.length > 0 || refs.some(r => functionOf(r) !== root);
    const readers = early.filter(r => functionOf(r) !== functionOf(declaration));
    const own = readers.filter(r => within(r, v.defs[0].node));
    if (own.length) say('its own value has a function that reads it: fine if that runs later', true);
    const ran = readEarly(source, v, v.defs[0].node, root);
    ran.forEach(why => say(why));
    if (!ran.length && own.length < readers.length && root !== wrapper(source).fn)
      say('read by a function above it: fine if that runs later', true);
  }
  if (!out.length && !known)
    out.push({
      name: source.getText(declaration.declarations[0].id),
      why: 'eslint leaves it, and this can not say why'
    });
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

/** Every `x = 1` of a declaration, in the order they stand in: which one is which stays true after a rewrite. */
function declaratorsOf(source) {
  const out = [];
  each(source, source.ast, n => {
    if (n.type === 'VariableDeclarator') out.push(n);
  });
  return out;
}

function vars(code) {
  const looked = [],
    left = [];
  const wasVar = declaratorsOf(parse(code)).map(d => d.parent.kind === 'var');
  code = fixed(code);
  let source = parse(code);
  const edits = [];
  each(source, source.ast, node => {
    if (node.type === 'VariableDeclaration' && node.kind === 'var') {
      const why = reasons(source, node);
      const said = why.map(w => `  ${node.loc.start.line}: ${w.name}: ${w.why}`);
      if (why.every(w => w.look)) {
        edits.push(node.range[0]);
        looked.push(...said);
      } else left.push(...said);
    }
  });
  for (const at of edits.reverse()) code = code.slice(0, at) + 'let' + code.slice(at + 3);
  code = fixed(code);
  // what eslint or the lines above made a const or a let, and something that runs before its line reads: a var again
  source = parse(code);
  const again = new Set();
  declaratorsOf(source).forEach((d, i) => {
    const node = d.parent;
    if (node.kind === 'var') return;
    for (const v of variablesOf(source, d))
      for (const why of readEarly(source, v, d, functionOf(node))) {
        left.push(`  ${node.loc.start.line}: ${v.name}: ${why}`);
        if (wasVar[i]) again.add(node);
      }
  });
  for (const n of [...again].reverse())
    code = code.slice(0, n.range[0]) + 'var' + code.slice(n.range[0] + n.kind.length);
  return { code, looked, left };
}

// ---- look ----

// what a helper may use and still be one: no page, no clock, nothing kept
const PLAIN = new Set(
  `Array Object String Number Boolean Math JSON Map Set Date RegExp Error Promise Uint8Array Uint16Array Float32Array
  DataView ArrayBuffer Infinity NaN undefined isFinite isNaN parseInt parseFloat encodeURIComponent decodeURIComponent
  TextEncoder TextDecoder URL Symbol`.split(/\s+/)
);

/** `Date.now` of `Date.now()`, without a word for anything longer. */
const named = n => (n.type === 'MemberExpression' ? `${n.object.name}.${keyOf(n)}` : (n.name ?? ''));
/** What a name that isn't the script's reads or does that a helper mustn't, or null. */
function outside(id) {
  if (!PLAIN.has(id.name)) return id.name;
  const by = id.parent;
  if (/^(Date\.now|Math\.random|URL\.\w+ObjectURL)$/.test(named(by))) return named(by);
  if (id.name !== 'Date' || by.callee !== id) return null;
  return by.type === 'CallExpression' || !by.arguments.length ? 'Date' : null;
}

const CHANGERS = /^(push|pop|shift|unshift|splice|sort|reverse|fill|set|add|delete|clear)$/;
const FILLERS = /^Object\.(assign|define\w+|setPrototypeOf)$/;
/** Whether something is put into what the name stands for: a `const` object that keeps the script's state. */
const changes = v =>
  v.references.some(r => {
    let n = r.identifier;
    while (n.parent.type === 'MemberExpression' && n.parent.object === n) n = n.parent;
    const by = n.parent;
    if (by.type === 'CallExpression' && by.arguments[0] === n && FILLERS.test(named(by.callee))) return true;
    if (n === r.identifier) return false;
    return (
      (by.type === 'AssignmentExpression' && by.left === n) ||
      by.type === 'UpdateExpression' ||
      (by.type === 'UnaryExpression' && by.operator === 'delete') ||
      (by.type === 'CallExpression' && by.callee === n && CHANGERS.test(n.property.name))
    );
  });

/** Every use of a name that isn't the script's. */
const foreign = source => {
  const { through, variables } = source.scopeManager.globalScope;
  return through.concat(variables.flatMap(v => (v.defs.length ? [] : v.references))).map(r => r.identifier);
};

/** What makes a name of the script's no pure helper, for those that aren't. */
function impure(source, { all, owner }) {
  const why = new Map();
  for (const v of wrapper(source).scope.variables)
    if (owner.get(v.name)?.node.type === 'VariableDeclaration' && changes(v)) why.set(v.name, 'it changes');
  const page = foreign(source);
  for (const st of all) {
    const out = page.find(id => within(id, st.node) && outside(id));
    const lets = st.node.type === 'VariableDeclaration' && st.node.kind !== 'const';
    const set = [...st.uses].find(([, sets]) => sets);
    const reason = out ? outside(out) : lets ? 'it changes' : set ? `sets ${set[0]}` : null;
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
    if (st.node.type !== 'IfStatement' || st.node.alternate) continue;
    const { test, consequent } = st.node;
    const returns = consequent.type === 'ReturnStatement' || consequent.body?.[0]?.type === 'ReturnStatement';
    if (returns && text(test) === "typeof window === 'undefined'") drop.add(st);
    if (!/^typeof module !== 'undefined'( && module\.exports)?$/.test(text(test))) continue;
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
  for (const st of parts.all)
    if (!drop.has(st))
      each(source, st.node, n => {
        if (n.type === 'ReturnStatement')
          stops.push(`line ${n.loc.start.line}: a module can't return: ${text(st.node).split('\n')[0]}`);
        return !isFunction(n);
      });
  return { drop, exported, stops };
}

/** What a statement reads the moment it runs that may not be the same earlier: the page, a clock, what the script changes. */
function readsAtLoad(source, st, parts, why) {
  const { variable } = namesOf(source);
  const page = new Set(foreign(source));
  const out = new Set();
  each(source, st.node, n => {
    if (isFunction(n) && (n.type === 'FunctionDeclaration' || putIn(n).length)) return false;
    if (n.type !== 'Identifier') return;
    if (page.has(n) && outside(n)) out.add(outside(n));
    const from = parts.owner.get(variable.get(n)?.name);
    if (!from || from === st || variable.get(n).scope !== wrapper(source).scope || !why.has(n.name)) return;
    if (from.node.kind === 'let' || from.node.kind === 'var' || !putIn(n).length) out.add(n.name);
  });
  return [...out];
}

/** The modules that import each other, in groups; the entry left out, as what needs it has its own line. */
function circles(imports, entry) {
  const reach = file => {
    const got = new Set();
    const todo = [file];
    while (todo.length)
      for (const to of imports.get(todo.pop()).keys()) if (to !== entry && !got.has(to)) (todo.push(to), got.add(to));
    return got;
  };
  const all = new Map([...imports.keys()].filter(f => f !== entry).map(f => [f, reach(f)]));
  const groups = [...all]
    .filter(([f, to]) => to.has(f))
    .map(([f, to]) => [...to].filter(o => all.get(o).has(f)).sort());
  return [...new Map(groups.map(g => [g.join(), g])).values()];
}

/** Stops at what a module has no place for: `move` would drop it. */
function onlyWrapper(code, source) {
  const { statement, fn } = wrapper(source);
  const no = (line, what) => {
    throw new Error(`line ${line}: ${what}: put it in the wrapper first`);
  };
  for (const n of source.ast.body) if (n !== statement) no(n.loc.start.line, 'outside the wrapper');
  if (code.slice(statement.range[1]).trim()) no(statement.loc.end.line, 'a comment after the wrapper');
  if (fn.params.length || statement.expression.arguments.length) no(fn.loc.start.line, 'the wrapper has arguments');
  if (fn.async || fn.generator) no(fn.loc.start.line, 'the wrapper is async or a generator');
}

/** The script as an entry and its modules: {files: Map(path in web/src/ -> text), left: what is for a person}. */
function move(code, entry, plan) {
  code = code.replace(/\r\n/g, '\n');
  let source = parse(code);
  onlyWrapper(code, source);
  const unused = []; // `catch (e) {}`
  each(source, source.ast, node => {
    if (node.type === 'CatchClause' && node.param && variablesOf(source, node).every(v => !v.references.length))
      unused.push([source.getTokenBefore(node.param).range[0], source.getTokenAfter(node.param).range[1]]);
  });
  for (const [a, b] of unused.reverse()) code = code.slice(0, a).trimEnd() + ' ' + code.slice(b).trimStart();
  source = parse(code);

  const parts = statementsOf(source);
  const { drop, exported, stops } = onlyForNode(source, parts);
  const left = stops;
  if (!parts.all[0]?.node.directive) left.push("no 'use strict' in the wrapper: a module is always strict");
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
  const why = impure(source, parts);
  for (const st of parts.all) {
    const file = fileOf.get(st);
    const reads = file === entry || drop.has(st) ? [] : readsAtLoad(source, st, parts, why);
    if (reads.length)
      left.push(
        `${file}: line ${st.node.loc.start.line} now runs before all of ${entry}, and reads ${reads.join(', ')}`
      );
  }
  for (const group of circles(imports, entry)) {
    const names = group.flatMap(f => group.flatMap(from => [...(imports.get(f).get(from) ?? [])]));
    left.push(
      `${group.join(' and ')} import each other (${names.join(', ')}): one that needs it at load finds nothing, on the page with no error`
    );
  }
  for (const n of exported) if (parts.owner.has(n) && fileOf.get(parts.owner.get(n)) !== entry) exports_.add(n);

  // each statement with the comments above it, and one after it on its line
  const { fn } = wrapper(source);
  const long = source.ast.tokens.filter(t => t.loc.start.line !== t.loc.end.line); // a line in a string keeps its spaces
  const outdent = (from, to) =>
    code.slice(from, to).replace(/\n {2}/g, (cut, i) => {
      const inside = long.some(t => t.range[0] <= from + i && from + i < t.range[1]);
      return inside ? cut : '\n';
    });
  let at = fn.body.range[0] + 1;
  const text = new Map([...imports.keys()].map(f => [f, '']));
  for (const st of parts.all) {
    let end = st.node.range[1];
    end += /^[ \t]*(\/\/[^\n]*|\/\*[^\n]*\*\/[ \t]*(?=\n))?/.exec(code.slice(end))[0].length;
    const word = st.names.some(n => exports_.has(n)) ? 'export ' : '';
    const piece = outdent(at, st.node.range[0]) + word + outdent(st.node.range[0], end);
    at = end;
    if (!drop.has(st)) text.set(fileOf.get(st), text.get(fileOf.get(st)) + piece);
  }
  const rest = outdent(at, fn.body.range[1] - 1);
  text.set(entry, text.get(entry) + rest);

  const files = new Map();
  for (const [file, body] of text) {
    const lines = [...imports.get(file)].sort().map(([from, names]) => {
      const rel = path.posix.relative(path.posix.dirname(file), from);
      return `import { ${[...names].sort().join(', ')} } from '${rel.startsWith('.') ? rel : './' + rel}';\n`;
    });
    const head = file === entry ? code.slice(0, source.ast.body[0].range[0]) : '';
    files.set(file, `${head}${lines.join('')}\n${body.trim()}\n`);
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
