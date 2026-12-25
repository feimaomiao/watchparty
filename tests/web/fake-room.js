// A page for the built room.js to run on in Node: the elements it asks for by id, a clock and timers the test moves, a
// socket the test speaks for, Jellyfin's answers, and storage that outlives the page (hand it to the next one: a
// reload). React is there and draws nothing. What a test wants to know of, or to be quiet, it puts on R in place of
// the room's own function, before the page starts. That does it for what is called through R; what the page itself does
// (web/src/room/page/: to send, to ask Jellyfin, to keep a setting) shows where it comes out: at the socket, at fetch,
// in the storage, in R.shown.
'use strict';
const fs = require('fs'),
  path = require('path'),
  vm = require('vm');

const { WEB_DIST } = require('../toolchain');
const ROOM = path.join(WEB_DIST, 'room.js'),
  room = new vm.Script(fs.readFileSync(ROOM, 'utf8'), { filename: ROOM });
// all of ui-base.js: whatever is taken from it, called or made is this again
const nothing = new Proxy(function () {}, {
  get: (f, key) => (key === 'prototype' ? f.prototype : nothing),
  apply: () => nothing,
  construct: () => ({})
});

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
    listeners: type => (heard.get(type) ?? []).length,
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
    remove() {
      const all = el.parentNode?.children;
      if (all?.includes(el)) all.splice(all.indexOf(el), 1);
      el.parentNode = el.parentElement = null;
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

// what room.html has, by id: its tags; and the ids in the views, which are places for other parts of the room
const WEB = path.join(__dirname, '../../web'),
  text = file => fs.readFileSync(path.join(WEB, file), 'utf8'),
  views = fs.readdirSync(path.join(WEB, 'src'), { recursive: true }).filter(f => f.endsWith('.tsx'));
const TAGS = new Map([
  ...views.flatMap(f => [...text('src/' + f).matchAll(/\sid="(wp-[^"]+)"/g)].map(m => [m[1], 'div'])),
  ...[...text('room.html').matchAll(/<([a-z]+)\b[^>]*?\sid="([^"]+)"/g)].map(m => [m[2], m[1]])
]);

/** The element the page has by this id, null when it has none. */
function roomElement(id) {
  if (!TAGS.has(id)) return null;
  const el = element(TAGS.get(id));
  el.parentNode = el.parentElement = element();
  el.firstChild = el.firstElementChild = element();
  return el;
}

/** An answer that is there already: with it as /config.json, start() returns with the room's socket asked for. */
const answered = value => ({ then: f => answered(f(value)), catch: () => answered(value) });

/**
 * The page at /room/<id>, signed in. o: {kept: another page's storage; now: ms; config: what of /config.json;
 * answers: (url, options) -> what fetch gets, or a promise of it; world: globals of the test's own}. It starts with
 * start(), as a page does that has been read to its end.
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
    readyState: 'loading',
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
    __wpConfigP: answered({ jellyfinPublicUrl: 'http://jf', ...o.config }),
    __wpUiBase: nothing,
    innerWidth: 1280,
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
      return Promise.resolve(answer).then(x => ({ ok: true, status: 200, text: async () => JSON.stringify(x) }));
    },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    Audio: class {
      play = () => Promise.resolve();
      pause() {}
    },
    Blob,
    setTimeout: timer(false),
    setInterval: timer(true),
    clearTimeout: clear,
    clearInterval: clear,
    ...o.world
  });
  room.runInContext(context);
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
  const start = parts => {
    Object.assign(R, parts);
    document.readyState = 'complete';
    document.fire('DOMContentLoaded');
    return settle();
  };
  return Object.assign(page, { R, $, window, document, location, kept: local.kept, pass, settle, start });
}

/** Stand-ins that do nothing, by their names. */
const quiet = names => Object.fromEntries(names.split(' ').map(name => [name, () => {}]));

/** The code of a page's nth inline script, as the build put it there (web/src/inline/). */
const inline = (page, n) =>
  [...fs.readFileSync(path.join(WEB_DIST, page), 'utf8').matchAll(/<script>([\s\S]*?)<\/script>/g)][n][1];

/**
 * A page's first script, run. at: the address; get: what the browser's storage has under a key; device: set to light
 * or not (null: it can't say). -> its window, the properties it set on <html> in turn, the attributes there, the events
 * it hears.
 */
function head(page, { at = '/', get = () => null, device = false }) {
  const heard = Object.create(null),
    attr = Object.create(null),
    set = [],
    on = (type, f) => (heard[type] = f);
  const window = vm.createContext({
    location: { pathname: at },
    localStorage: { getItem: get },
    matchMedia: device === null ? undefined : () => ({ matches: device, addEventListener: on }),
    addEventListener: on,
    fetch: () => new Promise(() => {}),
    document: {
      write() {},
      documentElement: {
        style: { setProperty: (k, v) => set.push([k, v]) },
        setAttribute: (k, v) => (attr[k] = v),
        removeAttribute: k => delete attr[k]
      }
    }
  });
  window.window = window;
  vm.runInContext(inline(page, 0), window);
  return { window, set, attr, heard };
}

module.exports = { quiet, roomPage, inline, head };
