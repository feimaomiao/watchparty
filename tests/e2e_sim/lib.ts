import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { MAIN, ROOT } from './root.ts';
import { JF, NAME } from '../e2e_jellyfin/instance.ts';
import toolchain from '../toolchain.ts';
import { Browser, sleep, type Tab } from './cdp.ts';
import { parseJson } from '../../web/src/shared/json.ts';
import { listOf, shape, text, type Reader } from '../../web/src/shared/shape.ts';

const { PY, freePort, buildWeb } = toolchain;
const PW = process.env.WP_E2E_JF_PW || 'wp-e2e-test';
const AUTH = 'MediaBrowser Client="wp-sim", Device="approver", DeviceId="wp-sim-' + process.pid + '", Version="1.0"';
const t0 = Date.now();
const log = (...a: unknown[]) => console.log(((Date.now() - t0) / 1000).toFixed(1).padStart(6) + 's', ...a);
const results: [name: string, ok: boolean][] = [];
const ck = (n: string, c: unknown, info?: unknown) => {
  log((c ? 'ok  ' : 'FAIL') + ' ' + n + (info !== undefined ? ' ' + JSON.stringify(info) : ''));
  results.push([n, !!c]);
  return !!c;
};
const note = (n: string, info?: unknown) => log('note ' + n + (info !== undefined ? ' ' + JSON.stringify(info) : ''));
async function until<T>(fn: () => T | Promise<T>, ms: number, step?: number): Promise<T | null> {
  const end = Date.now() + ms;
  for (;;) {
    let v: T | null;
    try {
      v = await fn();
    } catch {
      v = null;
    }
    if (v) return v;
    if (Date.now() > end) return v;
    await sleep(step || 300);
  }
}
async function jf(pathq: string, token?: string | null, opt?: RequestInit): Promise<unknown> {
  const r = await fetch(JF + pathq, {
    headers: { Authorization: AUTH + (token ? ', Token="' + token + '"' : ''), 'Content-Type': 'application/json' },
    ...opt
  });
  if (!r.ok) throw new Error(pathq + ' ' + r.status);
  return r.status === 204 ? null : r.json();
}
async function ask<T>(read: Reader<T>, pathq: string, token?: string | null, opt?: RequestInit): Promise<T> {
  const got = read(await jf(pathq, token, opt));
  if (got === undefined) throw new Error('Jellyfin answered something else: ' + pathq);
  return got;
}
const readSignedIn = shape({ AccessToken: text }, {}),
  readMe = shape({ Id: text }, {}),
  readItems = shape({ Items: listOf(shape({ Id: text }, {})) }, {});
const itemIds = async (query: string, token: string) =>
  (await ask(readItems, '/Items?' + query, token)).Items.map(e => e.Id);
const login = (u: string) =>
  ask(readSignedIn, '/Users/AuthenticateByName', null, {
    method: 'POST',
    body: JSON.stringify({ Username: u, Pw: PW })
  }).then(r => r.AccessToken);
async function itemId(token: string, term: string, type: string): Promise<string | undefined> {
  const [first] = await itemIds(
    'Recursive=true&IncludeItemTypes=' + type + '&searchTerm=' + encodeURIComponent(term),
    token
  );
  return first;
}
async function clearPlayed(tokens: string[]): Promise<void> {
  for (const t of tokens) {
    const me = await ask(readMe, '/Users/Me', t);
    for (const id of await itemIds('Recursive=true&IncludeItemTypes=Episode,Movie&userId=' + me.Id, t)) {
      await fetch(JF + '/UserPlayedItems/' + id + '?userId=' + me.Id, {
        method: 'DELETE',
        headers: { Authorization: AUTH + ', Token="' + t + '"' }
      }).catch(() => {});
      await fetch(JF + '/UserItems/' + id + '/UserData?userId=' + me.Id, {
        method: 'POST',
        headers: { Authorization: AUTH + ', Token="' + t + '"', 'Content-Type': 'application/json' },
        body: JSON.stringify({ PlaybackPositionTicks: 0, Played: false })
      }).catch(() => {});
    }
  }
}
async function startServer(port: number, jfPublic?: string, cfg?: object) {
  const root = ROOT;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-sim-'));
  fs.writeFileSync(
    path.join(dir, 'config.json'),
    JSON.stringify({
      jellyfinPublicUrl: jfPublic || JF,
      jellyfinServerUrl: JF,
      ffmpeg: '',
      emotePollMin: 1440,
      ...cfg
    })
  );
  if (root !== MAIN) buildWeb(root);
  const lines: string[] = [],
    url = 'http://127.0.0.1:' + port;
  const run = async () => {
    const proc = spawn(
      PY,
      [path.join(root, 'watchparty_server.py'), '--config', path.join(dir, 'config.json'), '--port', String(port)],
      { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] }
    );
    process.on('exit', () => proc.kill());
    for (const input of [proc.stderr, proc.stdout])
      createInterface({ input }).on('line', l => {
        if (l.trim()) lines.push(((Date.now() - t0) / 1000).toFixed(1) + 's ' + l);
      });
    const up = await until(() => fetch(url + '/healthz').then(r => r.ok), 15000);
    if (!up) throw new Error('server did not start: ' + lines.slice(-5).join(' | '));
    return proc;
  };
  let proc = await run();
  return {
    url,
    dir,
    lines,
    restart: async () => {
      const gone = once(proc, 'exit');
      proc.kill('SIGKILL');
      await gone;
      proc = await run();
    },
    grep: (re: RegExp) => lines.filter(l => re.test(l) && !/"GET |"POST /.test(l)),
    stop: () => {
      try {
        proc.kill();
      } catch {}
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {}
    },
    telemetry: (): unknown[] => {
      try {
        return fs.readFileSync(path.join(dir, 'telemetry.jsonl'), 'utf8').split('\n').filter(Boolean).map(parseJson);
      } catch {
        return [];
      }
    }
  };
}
const setting = (tab: Tab, k: string, v: string) =>
  tab.eval(
    (a, b) => {
      const h = window.__wpHost;
      if (h && h.setPref) h.setPref(a, b);
      else localStorage.setItem(a, b);
    },
    k,
    v
  );
const roomId = (tab: Tab) =>
  until(() => tab.eval(() => (/\/room\/([a-z0-9]+)/.exec(location.pathname) || [])[1]), 8000);
async function openRoom(tab: Tab, token: string, url: string): Promise<void> {
  await tab.goto(url);
  await tab.eval(() => {
    localStorage.setItem('wp_room_sets_at', '9e15');
    if (localStorage.getItem('wp_lc_stream_share') === null) localStorage.setItem('wp_lc_stream_share', 'off');
  });
  const got = await until(
    () =>
      tab.eval(() => {
        const s = document.getElementById('wp-signin'),
          c = document.getElementById('wp-code');
        if (!s) return null;
        if (c && /^\d{6}$/.test(c.textContent) && !s.hidden) return { code: c.textContent };
        const home = document.getElementById('wp-home');
        return s.hidden && (window.__wpRoom || (home && !home.hidden)) ? { in: true } : null;
      }),
    25000
  );
  if (!got) throw new Error('room page did not come up: ' + url);
  if (got.code) {
    await jf('/QuickConnect/Authorize?code=' + got.code, token, { method: 'POST' });
    if (!(await until(() => tab.eval(() => document.getElementById('wp-signin')?.hidden), 20000)))
      throw new Error('sign-in did not finish');
  }
}
const state = (tab: Tab) =>
  tab.eval(() => {
    const found = document.querySelector('#wp-video video'),
      v = found instanceof HTMLVideoElement ? found : null,
      g = (id: string) => document.getElementById(id)?.textContent ?? '';
    const d = window.__wpRoom && window.__wpRoom._debug,
      tl = d && d.tl(),
      sent = d && d.sent ? d.sent() : null;
    return {
      t: v ? +v.currentTime.toFixed(2) : null,
      paused: v ? v.paused : null,
      rs: v ? v.readyState : null,
      hidden: document.hidden,
      status: g('wp-status'),
      msg: g('wp-msg'),
      src: v ? (v.currentSrc || '').slice(0, 5) : '',
      tl: tl ? { rev: tl.rev, waitingFor: tl.waitingFor } : null,
      sent: sent
    };
  });
async function addShow(tab: Tab, name: string): Promise<string | null> {
  await tab.eval(q => {
    const i = document.getElementById('wp-search'),
      // (as typing does it: React hears no value a script sets)
      value = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    if (!i || !value?.set) throw new Error('nowhere to search');
    value.set.call(i, q);
    i.dispatchEvent(new Event('input', { bubbles: true }));
  }, name);
  await tab.click(
    q =>
      [...document.querySelectorAll('#wp-results .wp-res')]
        .find(x => x.textContent.includes(q) && /\(show\)/.test(x.textContent))
        ?.querySelector('.wp-add'),
    name
  );
  return until(
    () =>
      tab.eval(() => {
        const sh = window.__wpRoom._debug.shows();
        return (sh.length === 1 && sh[0]?.next) || null;
      }),
    10000
  );
}
type State = Awaited<ReturnType<typeof state>>;
const apart = (a: Pick<State, 't'>, b: Pick<State, 't'>) =>
  a.t === null || b.t === null ? Infinity : Math.abs(a.t - b.t);
function summary(name: string): number {
  const bad = results.filter(r => !r[1]).map(r => r[0]);
  console.log(
    '\n== ' +
      name +
      ': ' +
      (bad.length ? bad.length + ' FAILED: ' + bad.join(' | ') : 'all ' + results.length + ' checks ok')
  );
  return bad.length;
}
export {
  MAIN,
  ROOT,
  JF,
  NAME,
  PW,
  freePort,
  Browser,
  sleep,
  log,
  ck,
  note,
  until,
  jf,
  ask,
  itemIds,
  login,
  itemId,
  clearPlayed,
  startServer,
  openRoom,
  roomId,
  addShow,
  setting,
  state,
  type State,
  apart,
  summary,
  results
};
