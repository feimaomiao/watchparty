// A page for room.js to run on in Node: the elements it asks for by id, a clock and timers the test moves, a
// socket the test speaks for, and storage that outlives the page (hand it to the next one: a reload). The room's
// other parts are for the test to put on R.
'use strict';
const fs = require('fs'),
  path = require('path'),
  vm = require('vm');

const PARTS = ['bar', 'sync', 'shows', 'home', 'gifs', 'colors', 'player', 'info'];

function storage(kept = new Map()) {
  return {
    kept,
    get length() {
      return kept.size;
    },
    key: i => [...kept.keys()][i] ?? null,
    getItem: k => (kept.has(k) ? kept.get(k) : null),
    setItem: (k, v) => void kept.set(k, String(v)),
    removeItem: k => void kept.delete(k)
  };
}

class Node {}
class Element extends Node {}
class HTMLElement extends Element {}
class HTMLInputElement extends HTMLElement {}
class HTMLSelectElement extends HTMLElement {}
const DOM = { Node, Element, HTMLElement, HTMLInputElement, HTMLSelectElement };
const KINDS = { input: HTMLInputElement, select: HTMLSelectElement };

/** An element that keeps what is done to it. fire(type, event) calls its listeners. */
function element(tag = 'div') {
  const heard = new Map();
  const classes = new Set();
  const el = Object.assign(new (KINDS[tag] ?? HTMLElement)(), {
    tagName: tag.toUpperCase(),
    children: [],
    options: [],
    style: {},
    hidden: false,
    textContent: '',
    innerHTML: '',
    title: '',
    value: '',
    classList: {
      add: c => classes.add(c),
      remove: c => classes.delete(c),
      contains: c => classes.has(c),
      toggle: (c, on = !classes.has(c)) => (on ? classes.add(c) : classes.delete(c), on)
    },
    addEventListener: (type, f) => void heard.set(type, [...(heard.get(type) ?? []), f]),
    removeEventListener: (type, f) =>
      void heard.set(
        type,
        (heard.get(type) ?? []).filter(x => x !== f)
      ),
    fire(type, e = {}) {
      for (const f of heard.get(type) ?? []) f.call(el, { type, target: el, currentTarget: el, ...e });
    },
    appendChild(c) {
      el.children.push(c);
      if (c.isOption) el.options.push(c);
      c.parentNode = c.parentElement = el;
      return c;
    },
    append: (...all) => all.forEach(c => el.appendChild(typeof c === 'string' ? { text: c } : c)),
    contains: () => false,
    querySelectorAll: () => [],
    setAttribute() {},
    toggleAttribute() {},
    getAttribute: () => null,
    focus() {}
  });
  return el;
}

// what room.html has, by id: its tags
const TAGS = new Map(
  [
    ...fs.readFileSync(path.join(__dirname, '../../web/room.html'), 'utf8').matchAll(/<([a-z]+)\b[^>]*?\sid="([^"]+)"/g)
  ].map(m => [m[2], m[1]])
);

/** The element room.html has by this id, null when it has none. */
function roomElement(id) {
  if (!TAGS.has(id)) return null;
  const el = element(TAGS.get(id));
  el.parentNode = el.parentElement = element();
  el.firstChild = el.firstElementChild = element();
  return el;
}

/**
 * The page at /room/<id>, signed in. o: {files: the scripts to run, in order (paths); kept: another page's storage;
 * now: ms; parts: what the parts put on R before the page starts}.
 */
function roomPage(o) {
  const byId = new Map(),
    timers = new Map(),
    sockets = [],
    scripts = [],
    reported = [];
  let ids = 1;
  const page = { now: o.now ?? 1.7e12, sockets, scripts, reported, asked: [] };
  const $ = id => {
    if (!byId.has(id)) byId.set(id, roomElement(id));
    return byId.get(id);
  };
  const local = storage(o.kept);
  if (!local.getItem('wp_room_auth'))
    local.setItem('wp_room_auth', JSON.stringify({ server: 's', user: 'u1', name: 'alice', token: 'tok' }));
  class FakeDate extends Date {
    constructor(...a) {
      super(...(a.length ? a : [page.now]));
    }
    static now() {
      return page.now;
    }
  }
  class FakeSocket {
    constructor(url) {
      Object.assign(this, { url, readyState: 0, sent: [] });
      sockets.push(this);
    }
    send(text) {
      this.sent.push(JSON.parse(text));
    }
    close() {
      this.readyState = 3;
    }
    // the server's side
    open() {
      this.readyState = 1;
      this.onopen({});
    }
    say(m) {
      this.onmessage({ data: typeof m === 'string' ? m : JSON.stringify(m) });
    }
    drop(e = { code: 1006, wasClean: false }) {
      this.readyState = 3;
      if (this.onclose) this.onclose(e);
    }
  }
  const document = Object.assign(element('document'), {
    readyState: 'complete',
    hidden: false,
    activeElement: null,
    fullscreenElement: null,
    body: element('body'),
    documentElement: element('html'),
    head: Object.assign(element('head'), { appendChild: s => void scripts.push(s) }),
    getElementById: $,
    createElement: element,
    createTextNode: text => ({ text }),
    title: ''
  });
  const location = {
    protocol: 'http:',
    host: 'wp',
    origin: 'http://wp',
    href: 'http://wp/room/abcdefgh23' + (o.search ?? ''),
    pathname: '/room/abcdefgh23',
    search: o.search ?? '',
    reload: () => page.asked.push('reload'),
    replace: to => page.asked.push(to)
  };
  const timer = every => (f, ms) => {
    timers.set(ids, { f, at: page.now + (ms || 0), every: every ? ms : 0 });
    return ids++;
  };
  const clear = id => void timers.delete(id);
  const window = Object.assign(element('window'), {
    __WATCHPARTY_BASE: '',
    __wpConfigP: Promise.resolve({ jellyfinPublicUrl: 'http://jf', ...o.config }),
    dispatchEvent: e => void page.asked.push(e.type)
  });
  const context = vm.createContext({
    window,
    document,
    location,
    console,
    localStorage: local,
    sessionStorage: storage(),
    navigator: { userAgent: 'Chrome/1', onLine: true, userActivation: { hasBeenActive: true } },
    history: { replaceState() {} },
    performance: { now: () => page.now },
    Date: FakeDate,
    WebSocket: FakeSocket,
    Headers,
    ...DOM,
    AbortController,
    URL,
    URLSearchParams,
    CustomEvent: class {
      constructor(type, init) {
        Object.assign(this, { type }, init);
      }
    },
    Option: class {
      constructor(text, value) {
        Object.assign(this, { text, value, isOption: true });
      }
    },
    fetch: (url, opt = {}) => {
      page.asked.push((opt.method ?? 'GET') + ' ' + url);
      const answer = (o.answers ?? (() => ({ Id: 'u1', Name: 'alice' })))(String(url), opt);
      return Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(JSON.stringify(answer)) });
    },
    setTimeout: timer(false),
    setInterval: timer(true),
    clearTimeout: clear,
    clearInterval: clear
  });
  for (const f of o.files) vm.runInContext(fs.readFileSync(f, 'utf8'), context, { filename: f });
  const R = window.__wpRoomApp;
  /** The clock goes on, and every timer that is due runs in its turn. */
  const pass = async ms => {
    for (const end = page.now + ms; ;) {
      const [id, next] = [...timers].sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0] ?? [];
      if (!next || next.at > end) {
        page.now = end;
        break;
      }
      page.now = next.at;
      if (next.every) next.at += next.every;
      else timers.delete(id);
      next.f();
      await settle();
    }
    await settle();
  };
  const settle = async () => {
    for (let i = 0; i < 20; i++) await new Promise(done => setImmediate(done));
  };
  const start = async parts => {
    Object.assign(R, parts);
    for (const p of PARTS) R.ready(p);
    await settle();
  };
  return Object.assign(page, { R, $, window, document, location, kept: local.kept, pass, settle, start });
}

module.exports = { DOM, roomElement, roomPage };
