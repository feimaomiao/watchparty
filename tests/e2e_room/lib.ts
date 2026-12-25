// What the scripts of this folder share. The server, the throwaway Jellyfin and the checks are the simulations'
// (tests/e2e_sim/lib.ts); here are Playwright's Chrome, a page signed in as a person does it, and the player on it.
import fs from 'node:fs';
import path from 'node:path';
import type { Page } from 'playwright';
import { readItem } from '../../web/src/shared/jellyfin.ts';
import { everyOf, number, shape, text } from '../../web/src/shared/shape.ts';
import * as sim from '../e2e_sim/lib.ts';
import toolchain from '../toolchain.ts';

export { ask, ck, itemId, itemIds, jf, JF, log, login, NAME, PW, results, sleep } from '../e2e_sim/lib.ts';
const { ask, ck, jf, log, sleep } = sim;

export type Server = Awaited<ReturnType<typeof serve>>;
/** The real server, with `more` settings than Jellyfin's address in its config.json. */
export const serve = (more?: object) => sim.startServer(sim.freePort(), undefined, more);
export const until = <T>(fn: () => T | Promise<T>, ms: number, step = 100) => sim.until(fn, ms, step);

const readMe = shape({ Id: text }, {}),
  readSessions = everyOf(
    shape(
      {},
      {
        Client: text,
        DeviceId: text,
        UserName: text,
        NowPlayingItem: readItem,
        PlayState: shape({}, { PlayMethod: text })
      }
    )
  );
export const userId = async (token: string) => (await ask(readMe, '/Users/Me', token)).Id;
/** Who plays what, as Jellyfin sees it. */
export const sessions = (token: string) => ask(readSessions, '/Sessions', token);
/** Where the account is in a film: at `s` seconds, not seen to its end. */
export const setPlace = async (token: string, item: string, s = 0) =>
  jf('/UserItems/' + item + '/UserData?userId=' + (await userId(token)), token, {
    method: 'POST',
    body: JSON.stringify({ PlaybackPositionTicks: s * 1e7, Played: false })
  });

/** HEADED=1 shows it. */
export const launch = (...args: string[]) =>
  toolchain.playwright.chromium.launch({
    executablePath: toolchain.CHROME,
    headless: !process.env.HEADED,
    args: ['--mute-audio', ...args]
  });
export const AUTOPLAY = '--autoplay-policy=no-user-gesture-required';
export const FAKE_CAMERA = ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'];

/** Downloads alongside a stream are on by default (2026-11-14): off, unless a step turns them on. */
export const NO_SHARE = { wp_lc_stream_share: 'off' };
/**
 * The page at `url`, signed in with a Quick Connect code approved as `token`'s account. `seeds`: what the rooms' settings
 * start from, where the browser has nothing of its own (with wp_room_sets_at this far off, each seeds from those).
 */
export async function signIn(page: Page, token: string, url: string, seeds?: object): Promise<void> {
  await page.goto(url);
  if (seeds)
    await page.evaluate(all => {
      localStorage.setItem('wp_room_sets_at', '9e15');
      for (const [k, v] of all) if (localStorage.getItem(k) === null) localStorage.setItem(k, String(v));
    }, Object.entries(seeds));
  const code = await until(async () => /^\d{6}$/.exec(await textOf(page, '#wp-code'))?.[0], 20000);
  if (!code) throw new Error('no Quick Connect code');
  await jf('/QuickConnect/Authorize?code=' + code, token, { method: 'POST' });
  await page.waitForFunction(() => document.getElementById('wp-signin')?.hidden, null, { timeout: 15000 });
}
const readMade = shape({ id: text }, {});
/** Makes a room of `room`'s name, access and so on as `token`'s account. -> its id */
export async function makeRoom(srv: Server, token: string, room: object): Promise<string> {
  const r = await fetch(srv.url + '/rooms', {
      method: 'POST',
      headers: { 'X-Jellyfin-Token': token },
      body: JSON.stringify({ shows: [], ...room })
    }),
    made = readMade(await r.json());
  if (!made) throw new Error('no room: ' + r.status);
  return made.id;
}
/** The text in what `sel` finds, now: an error when there is none. */
export const textOf = (p: Page, sel: string) => p.$eval(sel, e => e.textContent);
/** The id of the room a page is in, once it has it in its address. */
export const roomId = (p: Page) => until(() => /\/room\/([a-z0-9]+)/.exec(new URL(p.url()).pathname)?.[1], 8000);
export const player = (p: Page) => p.evaluate(() => window.__wpRoom._debug.player());
export type Playing = NonNullable<Awaited<ReturnType<typeof player>>> & { t: number };
/** What a page's player says once it has a picture and is as `is` wants it. */
export const playing = (p: Page, is: (x: Playing) => unknown, ms: number, step = 500) =>
  until(
    async () => {
      const x = await player(p);
      if (x?.t === undefined || (x.rs ?? 0) < 3) return null;
      const now = { ...x, t: x.t };
      return is(now) ? now : null;
    },
    ms,
    step
  );
/** The bar's slider let go of at `s` seconds of an item `length` seconds long. */
export const slideTo = (p: Page, s: number, length: number) =>
  p.$eval(
    '#wp-seek',
    (e: HTMLInputElement, v) => {
      e.value = v;
      e.dispatchEvent(new Event('change'));
    },
    String(Math.round((1000 * s) / length))
  );
export const logErrors = (p: Page, name: string) =>
  p.on('console', m => {
    if (m.type() === 'error' && !/Failed to load resource/.test(m.text()))
      log('console ' + name, m.text().slice(0, 300));
  });
/** Takes pictures of a page into `dir`, once its fades and slides are done; without one it takes none. */
export const camera = (dir: string | undefined) => async (p: Page, name: string) => {
  if (!dir) return;
  fs.mkdirSync(dir, { recursive: true });
  await p.bringToFront();
  await sleep(500);
  await p.screenshot({ path: path.join(dir, name) });
};

const readRow = shape(
  { type: text },
  {
    user: text,
    deviceId: text,
    ua: text,
    build: text,
    item: text,
    itemId: text,
    action: text,
    reason: text,
    detail: text,
    trigger: text,
    srcKind: text,
    early: text,
    mode: text,
    durationMs: number,
    hereS: number,
    sound: number
  }
);
/** The server's telemetry rows of one type, so far. */
export const rowsOf = (srv: Server, type: string) =>
  srv
    .telemetry()
    .map(readRow)
    .filter(r => r !== undefined)
    .filter(r => r.type === type);

export const crashed = (e: unknown) =>
  ck('no exception', false, String((e instanceof Error && e.stack) || e).slice(0, 1500));
export function finish(name: string, srv: Server): never {
  const bad = sim.summary(name);
  if (bad) console.log(srv.lines.slice(-40).join('\n'));
  process.exit(bad ? 1 : 0);
}
