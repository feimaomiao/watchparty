// tests/port-to-ts.js says so where it would change what a script does. It goes when that goes.
// Run: node tests/toolchain.js run tests/web/test-port-to-ts.js
'use strict';
const { look, move, vars } = require('../port-to-ts.js');
let failures = 0;
function check(name, ok, got) {
  if (!ok) {
    failures++;
    console.error(`FAIL ${name}: got ${JSON.stringify(got)}`);
  } else console.log(`ok  ${name}`);
}
const script = body => `(function () {\n  'use strict';\n${body}\n})();\n`;
const tried = f => {
  try {
    return f();
  } catch (e) {
    return { stopped: e.message, left: [], files: new Map() };
  }
};

// ---- vars: a line for `x`, or none ----
const says = (name, code, want = true) => {
  const { left } = tried(() => vars(code));
  check(`vars: ${name}`, left.some(l => / x: /.test(l)) === want, left);
};
const quiet = (name, code) => says(name, code, false);
const F = 'function f() { return x; }\n';
says(
  'one case makes it, another uses it',
  script('function g(n) { switch (n) { case 1: var x = 1; break; case 2: x = 2; return x; } }')
);
quiet('one case has it to itself', script('function g(n) { switch (n) { case 1: var x = 1; return x; } }'));
says('outside the wrapper', `var x = 1;\n${script('window.x;')}`);
says('a plain call', script(`${F}f();\nvar x = 1;`));
says('through a member', script(`var C = {};\nC.f = f;\nC.f();\nvar x = 1;\n${F}`));
says('through another name', script(`${F}var g = f;\ng();\nvar x = 1;`));
says('taken out of an object', script(`${F}var C = { f: f }, { f: g } = C;\ng();\nvar x = 1;`));
says('an inline callback', script('[1].forEach(function () { return x; });\nvar x = 1;'));
says('a method of an object', script('var o = { f: function () { return x; } };\no.f();\nvar x = 1;'));
says('a short method', script('var o = { f() { return x; } };\no.f();\nvar x = 1;'));
says('a getter', script('var o = { get f() { return x; } };\no.f;\nvar x = 1;'));
says('in a function, a hoisted one', script(`function g() {\n  f();\n  var x = 1;\n  ${F}}\ng();`));
says('in a function, through a member', script(`function g(C) {\n  C.f = f;\n  C.f();\n  var x = 1;\n  ${F}}\ng({});`));
says('its own value calls one that reads it', script(`var x = f();\n${F}`));
says('its own value calls one in a callback', script(`var x = [1].map(function () { return f(); });\n${F}`));
quiet('only put somewhere', script(`var C = {};\nC.f = f;\nvar x = 1;\n${F}C.f();`));
quiet('a listener', script("window.addEventListener('blur', function () { return x; });\nvar x = 1;"));
quiet('put there after its line', script('var C = {};\nC.g = 1;\nvar x = 1;\nC.g = function () { return x; };'));
const keeps = (name, code, want) => {
  const got = tried(() => vars(code)).code;
  check(`vars: ${name}`, !!got?.includes(want), got);
};
const CALLS = 'window.C = { f: f };\nwindow.C.f();\n'; // (eslint alone makes x a const after this)
keeps('read before its line: stays a var', script(`${CALLS}var x = 1;\n${F}`), 'var x = 1');
keeps('one line of two', script(`${CALLS}var a = 1;\nvar x = 1;\nwindow.a = a;\n${F}`), 'const a = 1;\nvar x = 1');
keeps('no var before: as it was', script(`${CALLS}const x = 1;\n${F}`), 'const x = 1');

// ---- look: which names are pure ----
const pure = code =>
  look(script(code))
    .filter(l => l.split('\t')[1] === 'pure')
    .map(l => l.split('\t')[2])
    .join(' ');
const isPure = (name, code, want) => check(`look: ${name}`, pure(code) === want, pure(code));
isPure(
  'the clock and chance',
  'function a() { return Date.now(); }\nfunction b() { return new Date(); }\nfunction c() { return Math.random(); }',
  ''
);
isPure('a date of its argument', 'function a(t) { return new Date(t).getTime() + Date.UTC(1) + Math.max(t, 1); }', 'a');
isPure('an object filled later', 'const N = { a: 1 };\nfunction a() { return N.b; }\nObject.assign(N, { b: 2 });', '');
isPure('an object only read', 'const N = { a: 1 };\nfunction a() { return Object.assign({}, N); }', 'N a');

// ---- move ----
const moved = (code, plan) => tried(() => move(code, 'x.ts', plan));
const warns = (name, body, plan, want) => {
  const { left } = moved(script(body), plan);
  check(`move: ${name}`, want ? left.some(l => want.test(l)) : !left.length, left);
};
const A = { 'x/a.ts': ['X'] };
warns('reads the page', 'window.w = 1;\nconst X = window.w;\nwindow.y = X;', A, /line 4 now runs before .*window/);
const N = { 'x/a.ts': ['N', 'X'] };
warns(
  'a value the entry fills',
  'const N = {};\nN.b = 2;\nconst X = N.b;\nwindow.y = X;',
  N,
  /line 5 now runs before .*N/
);
warns(
  'assigned to',
  'const N = {};\nObject.assign(N, { b: 2 });\nconst X = N.b;\nwindow.y = X;',
  N,
  /line 5 now runs before .*N/
);
warns(
  'calls one that reads the page',
  'const X = f();\nfunction f() { return document.title; }\nwindow.y = X;',
  { 'x/a.ts': ['X', 'f'] },
  /now runs before .*f/
);
warns(
  'nothing that runs',
  'const N = {};\nN.b = 2;\nconst X = { a: 60 * 1000, f: function () { return N.b + window.w; } };\nwindow.y = X;',
  N
);
const each = 'const X = 1;\nconst Y = X + 1;\nconst Z = Y + 1;\nwindow.y = Z;';
warns('two need each other', each, { 'x/a.ts': ['X', 'Z'], 'x/b.ts': ['Y'] }, /a\.ts and x\/b\.ts import each other/);
warns(
  'three need each other',
  'function a() { return b(); }\nfunction b() { return c(); }\nfunction c() { return a; }\na();',
  { 'x/a.ts': ['a'], 'x/b.ts': ['b'], 'x/c.ts': ['c'] },
  /a\.ts and x\/b\.ts and x\/c\.ts/
);
const NONE = {};
const RETURN = /line \d+: a module can't return/;
warns('a return with something before it', 'if (window.w) { window.a = 1; return; }\nwindow.b = 1;', NONE, RETURN);
warns(
  'a return deep in a statement',
  'try {\n  for (;;) { if (window.w) return; }\n} finally { window.c(); }',
  NONE,
  RETURN
);
warns('a return in an else', 'if (window.w) window.a();\nelse return;', NONE, RETURN);
warns(
  "a function's own return",
  'window.f = function () { return 1; };\nif (window.w) window.g = () => { return 2; };',
  NONE
);
const keptAs = (name, body, want) => {
  const { files, left } = moved(script(body), NONE);
  check(`move: ${name}`, [...files.values()].join('').includes('window.boot()') === want, left);
};
keptAs('an else beside what is for Node', "if (typeof window === 'undefined') return;\nelse window.boot();", true);
keptAs('what is for the page', "if (typeof module === 'undefined') window.boot();", true);
keptAs('more than what is for Node', "if (typeof module !== 'undefined' || window.w) window.boot();", true);
keptAs('what is for Node', "if (typeof module !== 'undefined' && module.exports) window.boot();", false);
warns('the early return for Node', "if (typeof window === 'undefined') return;\nwindow.b = 1;", NONE);
warns('one way only', each, { 'x/a.ts': ['X'], 'x/b.ts': ['Y', 'Z'] });
{
  const text = "const X = `a\n    b ${1 +\n    2}\n  c`;\n  const S = 'a\\\n    b';\n  window.y = X + S;";
  const got = moved(script(`  ${text}`), A).files;
  const whole = [...got.values()].join('');
  check(
    'move: spaces in a template and a string stay',
    whole.includes('`a\n    b ${1 +\n  2}\n  c`') && whole.includes("'a\\\n    b'"),
    whole
  );
  check('move: the rest is less indented', /^window\.y/m.test(whole), whole);
}
const stops = (name, code) => {
  const got = moved(code, {});
  check(`move: stops at ${name}`, /put it in the wrapper first/.test(got.stopped ?? ''), got.stopped ?? null);
};
stops('a statement before the wrapper', `window.a = 1;\n${script('window.b = 1;')}`);
stops('a statement after it', `${script('window.b = 1;')}window.a = 1;\n`);
stops("the wrapper's arguments", '(function (w) {\n  w.a = 1;\n})(window);\n');

if (failures) {
  console.error(`${failures} FAILED`);
  process.exit(1);
}
console.log('PORT_TO_TS_OK');
