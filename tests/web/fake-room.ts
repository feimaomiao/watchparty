// A page for the built room.js to run on in Node: the elements it asks for by id, a clock and timers the test moves, a
// socket the test speaks for, Jellyfin's answers, and storage that outlives the page (hand it to the next one: a
// reload). React is there and draws nothing. What a test wants to know of, or to be quiet, it puts on R in place of
// the room's own function, before the page starts. That does it for what is called through R; what the page itself does
// (web/src/room/page/: to send, to ask Jellyfin, to keep a setting) shows where it comes out: at the socket, at fetch,
// in the storage, in R.shown.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import type { RoomApp } from '../../web/src/room/app.ts';
import type { Host } from '../../web/src/room/host.ts';
import type { roomDebug } from '../../web/src/room/page/page-host.ts';
import toolchain from '../toolchain.ts';
import { dict } from '../../web/src/shared/dict.ts';
import { nothing } from './no-react.ts';
import { there } from './typed.ts';

const { WEB_DIST } = toolchain;
const ROOM = path.join(WEB_DIST, 'room.js'),
  room = new vm.Script(fs.readFileSync(ROOM, 'utf8'), { filename: ROOM });

function storage(kept = new Map<string, string>()) {
  return {
    kept,
    get length() {
      return kept.size;
    },
    key: (i: number) => [...kept.keys()][i] ?? null,
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: unknown) => void kept.set(k, String(v)),
    removeItem: (k: string) => void kept.delete(k)
  };
}

type Listener = (this: HTMLElement, e: object) => void;
/** What an element can be given: another one, a text, an option. */
interface Child {
  text?: string;
  isOption?: boolean;
  parentNode?: HTMLElement | null;
  parentElement?: HTMLElement | null;
  // a script's
  src?: string;
  onload?: () => void;
  onerror?: () => void;
}

class Node {}
class Element extends Node {}
/** An element that keeps what is done to it. fire(type, event) calls its listeners. */
class HTMLElement extends Element implements Child {
  readonly #heard = new Map<string, Listener[]>();
  readonly #classes = new Set<string>();
  readonly tagName: string;
  parentNode?: HTMLElement | null;
  parentElement?: HTMLElement | null;
  firstChild?: HTMLElement;
  firstElementChild?: HTMLElement;
  src?: string;
  onload?: () => void;
  onerror?: () => void;
  children: Child[] = [];
  options: Child[] = [];
  style: { setProperty?: (k: string, v: string) => void } = {};
  hidden = false;
  textContent = '';
  innerHTML = '';
  title = '';
  value = '';
  classList = {
    add: (c: string) => this.#classes.add(c),
    remove: (c: string) => this.#classes.delete(c),
    contains: (c: string) => this.#classes.has(c),
    toggle: (c: string, on = !this.#classes.has(c)) => (on ? this.#classes.add(c) : this.#classes.delete(c), on)
  };
  constructor(tag: string) {
    super();
    this.tagName = tag.toUpperCase();
  }
  addEventListener = (type: string, f: Listener): void =>
    void this.#heard.set(type, [...(this.#heard.get(type) ?? []), f]);
  removeEventListener = (type: string, f: Listener): void =>
    void this.#heard.set(
      type,
      (this.#heard.get(type) ?? []).filter(x => x !== f)
    );
  fire = (type: string, e: object = {}): void => {
    for (const f of this.#heard.get(type) ?? []) f.call(this, { type, target: this, currentTarget: this, ...e });
  };
  appendChild = (c: Child): unknown => {
    this.children.push(c);
    if (c.isOption) this.options.push(c);
    c.parentNode = c.parentElement = this;
    return c;
  };
  remove = (): void => {
    const all = this.parentNode?.children;
    if (all?.includes(this)) all.splice(all.indexOf(this), 1);
    this.parentNode = this.parentElement = null;
  };
  append = (...all: (Child | string)[]): void =>
    all.forEach(c => this.appendChild(typeof c === 'string' ? { text: c } : c));
  contains = (): boolean => false;
  querySelectorAll = (): HTMLElement[] => [];
  setAttribute = (): void => {};
  toggleAttribute = (): void => {};
  getAttribute = (): string | null => null;
  focus = (): void => {};
  load = (): unknown => undefined;
}
class HTMLInputElement extends HTMLElement {}
class HTMLSelectElement extends HTMLElement {}
const DOM = { Node, Element, HTMLElement, HTMLInputElement, HTMLSelectElement };
const KINDS = new Map<string, typeof HTMLElement>([
  ['input', HTMLInputElement],
  ['select', HTMLSelectElement]
]);
const element = (tag = 'div'): HTMLElement => new (KINDS.get(tag) ?? HTMLElement)(tag);

// what room.html has, by id: its tags; and the ids in the views, which are places for other parts of the room
const WEB = path.join(import.meta.dirname, '../../web'),
  text = (file: string) => fs.readFileSync(path.join(WEB, file), 'utf8'),
  views = fs.readdirSync(path.join(WEB, 'src'), { recursive: true, encoding: 'utf8' }).filter(f => f.endsWith('.tsx'));
const TAGS = new Map<string, string>([
  ...views.flatMap(f =>
    [...text('src/' + f).matchAll(/\sid="(wp-[^"]+)"/g)].map(([, id = '']): [string, string] => [id, 'div'])
  ),
  ...[...text('room.html').matchAll(/<([a-z]+)\b[^>]*?\sid="([^"]+)"/g)].map(
    ([, tag = '', id = '']): [string, string] => [id, tag]
  )
]);

/** The element the page has by this id, null when it has none. */
function roomElement(id: string): HTMLElement | null {
  const tag = TAGS.get(id);
  if (tag === undefined) return null;
  const el = element(tag);
  el.parentNode = el.parentElement = element();
  el.firstChild = el.firstElementChild = element();
  return el;
}

/** An answer that is there already: with it as /config.json, start() returns with the room's socket asked for. */
const answered = (value: unknown): object => ({
  then: (f: (value: unknown) => unknown) => answered(f(value)),
  catch: () => answered(value)
});

/** What the page sent on a socket. */
export interface Frame {
  readonly type: string;
  readonly [key: string]: unknown;
}
const isFrame = (x: unknown): x is Frame =>
  typeof x === 'object' && x !== null && 'type' in x && typeof x.type === 'string';

/** What a test puts on R in place of the room's own. A player or a timeline has no more in it than the test is about. */
export type Stubs = Partial<Omit<RoomApp, 'P' | 'TL'>> & { P?: object | null; TL?: object | null };

/** What the scripts and the tests put on the page's window. */
interface Hooks {
  __WATCHPARTY_BASE: string;
  __wpConfigP: object;
  __wpUiBase: object;
  innerWidth: number;
  dispatchEvent: (e: { type: string }) => void;
  __wpRoomApp?: RoomApp;
  __wpHost?: Host;
  __wpRoom?: { _debug: typeof roomDebug };
  __wpLocalCopy?: object;
  Hls?: object;
  SubtitlesOctopus?: object;
}

interface Asked {
  method?: string;
  body?: string;
}
interface Options {
  kept?: Map<string, string>;
  now?: number;
  config?: object;
  search?: string;
  answers?: (url: string, options: Asked) => unknown;
  world?: object;
}

/**
 * The page at /room/<id>, signed in. o: {kept: another page's storage; now: ms; config: what of /config.json;
 * answers: (url, options) -> what fetch gets, or a promise of it; world: globals of the test's own}. It starts with
 * start(), as a page does that has been read to its end.
 */
export function roomPage(o: Options) {
  const byId = new Map<string, HTMLElement | null>(),
    timers = new Map<number, { f: () => void; at: number; every: number }>(),
    sockets: FakeSocket[] = [],
    asked: string[] = [];
  let ids = 1;
  const page = { now: o.now ?? 1.7e12, sockets, asked };
  const $ = (id: string): HTMLElement | null => {
    let el = byId.get(id);
    if (el === undefined) byId.set(id, (el = roomElement(id)));
    return el;
  };
  const local = storage(o.kept);
  if (!local.getItem('wp_room_auth'))
    local.setItem('wp_room_auth', JSON.stringify({ server: 's', user: 'u1', name: 'alice', token: 'tok' }));
  class FakeDate extends Date {
    constructor(at: number | string | Date = page.now) {
      super(at);
    }
    static override now() {
      return page.now;
    }
  }
  class FakeSocket {
    readonly url: string;
    readyState = 0;
    readonly sent: Frame[] = [];
    onopen: ((e: object) => void) | null = null;
    onmessage: ((e: { data: string }) => void) | null = null;
    onclose: ((e: object) => void) | null = null;
    constructor(url: string) {
      this.url = url;
      sockets.push(this);
    }
    send(text: string) {
      const frame: unknown = JSON.parse(text);
      if (!isFrame(frame)) throw new Error('no frame: ' + text);
      this.sent.push(frame);
    }
    close() {
      this.readyState = 3;
    }
    // the server's side
    open() {
      this.readyState = 1;
      there(this.onopen)({});
    }
    say(m: unknown) {
      there(this.onmessage)({ data: typeof m === 'string' ? m : JSON.stringify(m) });
    }
    drop(e = { code: 1006, wasClean: false }) {
      this.readyState = 3;
      this.onclose?.(e);
    }
  }
  const scripts = element('head');
  scripts.appendChild = () => undefined; // (none comes)
  const document = Object.assign(element('document'), {
    readyState: 'loading',
    hidden: false,
    activeElement: null,
    fullscreenElement: null,
    body: element('body'),
    documentElement: element('html'),
    head: scripts,
    getElementById: $,
    createElement: element,
    createTextNode: (text: string) => ({ text }),
    title: ''
  });
  const location = {
    protocol: 'http:',
    host: 'wp',
    origin: 'http://wp',
    href: 'http://wp/room/abcdefgh23' + (o.search ?? ''),
    pathname: '/room/abcdefgh23',
    search: o.search ?? '',
    reload: () => asked.push('reload'),
    replace: (to: string) => asked.push(to)
  };
  const timer =
    (every: boolean) =>
    (f: () => void, ms = 0) => {
      timers.set(ids, { f, at: page.now + ms, every: every ? ms : 0 });
      return ids++;
    };
  const clear = (id: number) => void timers.delete(id);
  const hooks: Hooks = {
    __WATCHPARTY_BASE: '',
    __wpConfigP: answered({ jellyfinPublicUrl: 'http://jf', ...o.config }),
    __wpUiBase: nothing,
    innerWidth: 1280,
    dispatchEvent: e => void asked.push(e.type)
  };
  const window = Object.assign(element('window'), hooks);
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
      constructor(type: string, init?: object) {
        Object.assign(this, { type }, init);
      }
    },
    Option: class {
      constructor(text: string, value: string) {
        Object.assign(this, { text, value, isOption: true });
      }
    },
    fetch: (url: string, opt: Asked = {}) => {
      asked.push((opt.method ?? 'GET') + ' ' + url);
      const answer = (o.answers ?? (() => ({ Id: 'u1', Name: 'alice' })))(url, opt);
      return Promise.resolve(answer).then(x => ({
        ok: true,
        status: 200,
        text: () => Promise.resolve(JSON.stringify(x))
      }));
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
  const R = there(window.__wpRoomApp);
  /** The clock goes on, and every timer that is due runs in its turn. */
  const pass = async (ms: number) => {
    for (const end = page.now + ms; ;) {
      const due = [...timers].sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
      if (!due || due[1].at > end) {
        page.now = end;
        break;
      }
      const [id, next] = due;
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
  const stub = (parts: Stubs) => void Object.assign(R, parts);
  const start = (parts: Stubs) => {
    stub(parts);
    document.readyState = 'complete';
    document.fire('DOMContentLoaded');
    return settle();
  };
  return Object.assign(page, {
    R,
    $: (id: string) => there($(id)),
    window,
    document,
    location,
    kept: local.kept,
    pass,
    settle,
    stub,
    start
  });
}

/** Stand-ins by their names. */
export function standIns(names: string, make: (name: string) => (...a: unknown[]) => void): object {
  const all = dict<(...a: unknown[]) => void>();
  for (const name of names.split(' ')) all[name] = make(name);
  return all;
}
/** Stand-ins that do nothing. */
export const quiet = (names: string): object => standIns(names, () => () => {});

/** An element the page took for one of its own, as the one of this file that it is. */
export function fake(el: unknown): HTMLElement {
  if (el instanceof HTMLElement) return el;
  throw new Error('not an element of fake-room.ts');
}

/** The code of a page's nth inline script, as the build put it there (web/src/inline/). */
export const inline = (page: string, n: number): string =>
  there([...fs.readFileSync(path.join(WEB_DIST, page), 'utf8').matchAll(/<script>([\s\S]*?)<\/script>/g)][n]?.[1]);

interface HeadOptions {
  at?: string;
  get?: (key: string) => string | null;
  device?: boolean | null;
}
/**
 * A page's first script, run. at: the address; get: what the browser's storage has under a key; device: set to light
 * or not (null: it can't say). -> its window, the properties it set on <html> in turn, the attributes there, the events
 * it hears.
 */
export function head(page: string, { at = '/', get = () => null, device = false }: HeadOptions) {
  const heard = new Set<string>(),
    attr = new Map<string, string>(),
    set: [property: string, value: string][] = [],
    on = (type: string) => void heard.add(type);
  const window: { window?: object; __WATCHPARTY_BASE?: string } = {};
  window.window = window;
  Object.assign(window, {
    location: { pathname: at },
    localStorage: { getItem: get },
    matchMedia: device === null ? undefined : () => ({ matches: device, addEventListener: on }),
    addEventListener: on,
    fetch: () => new Promise(() => {}),
    document: {
      write() {},
      documentElement: {
        style: { setProperty: (k: string, v: string) => set.push([k, v]) },
        setAttribute: (k: string, v: string) => attr.set(k, v),
        removeAttribute: (k: string) => attr.delete(k)
      }
    }
  });
  vm.runInContext(inline(page, 0), vm.createContext(window));
  return { window, set, attr, heard };
}
