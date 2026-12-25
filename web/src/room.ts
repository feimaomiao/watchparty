/* Party room — watchparty's own watch page.
 * Served by watchparty at <base>/room/<id>, on its own origin; Jellyfin is only the media and sign-in
 * backend (jellyfinPublicUrl in config.json, CORS "*" there). The browser signs in once with Quick
 * Connect and keeps its own token (wp_room_auth). The SERVER owns where the movie is (timeline.py):
 * this page sends tl-* frames for what the viewer does and follows the timeline frames it gets back —
 * loads the item, lines up at the start gate (tl-ready), starts on the shared instant (`at`), nudges
 * playbackRate to stay on the shared clock (clock frames give the offset), says when it buffers
 * (tl-wait) and when the item ends (tl-ended). It reports playback to Jellyfin itself (Playing /
 * Progress / Stopped: Continue Watching, and the end of a transcode). Subtitles are drawn here, never
 * as native cues: text (VTT) by a small renderer, ASS/SSA by @jellyfin/libass-wasm, PGS by libpgs;
 * dvdsub is burned in by Jellyfin. The room's subtitle offset (suboffset frames) applies to all of
 * them as `video time + offset`.
 *
 * This is the core. The page's parts share one namespace, window.__wpRoomApp (room/app.ts): room.html
 * loads this, then room-sync and the others, and the page starts once every part is in. */
import { readConfig } from './shared/config.ts';
import { codeOf } from './shared/errors.ts';
import { shape, text } from './shared/shape.ts';
import type { RoomApp, RoomCore } from './room/app.ts';
import { avEmpty, pickSub, wireUi } from './room/page/controls.ts';
import { BASE, R } from './room/page/core.ts';
import { el } from './room/dom.ts';
import { helpers } from './room/helpers.ts';
import { newRoomId, roomIdFrom } from './room/home.ts';
import { abs, authHeader, deviceId, err, item, jf, withKey } from './room/page/jellyfin.ts';
import { pageHost, roomDebug, stream } from './room/page/page-host.ts';
import { freshRoom, link, linkSample, pref, setPref, setPrefOf, standIn } from './room/page/prefs.ts';
import { qualityMenu } from './room/page/quality.ts';
import { loadScriptOnce, tel, telReady } from './room/page/scripts.ts';
import { search } from './room/page/search.ts';
import { dropAdminMark, forgetAuth, loadAuth, signIn, signOut } from './room/page/signin.ts';
import { slowTick } from './room/page/slow-night.ts';
import { connect, keepAlive, watchSocket } from './room/page/socket.ts';
import { msg, playerBack, playerFailed, status } from './room/page/stage.ts';
import { sNow, send, sendChange } from './room/page/wire.ts';

// when this browser first ran per-room settings (seedRoomSettings)
if (!(+pref('wp_room_sets_at', '0') > 0)) setPref('wp_room_sets_at', String(Date.now()));

// signed in: the room in the URL (or a new one for ?item=, the homepage's suggestions), else the homepage
function afterSignIn(): void {
  if (R.roomId || new URLSearchParams(location.search).get('item')) start();
  else R.startHome();
}
let started = false;
function start(): void {
  // Twice only when the first time threw: the sign-in (signin.ts) then asks Jellyfin again and comes back here. What is
  // up stays, and the socket is opened if that is what was missing.
  if (started) return connect();
  started = true;
  if (!R.roomId) {
    R.roomId = newRoomId();
    freshRoom(R.roomId);
    history.replaceState(null, '', BASE + '/room/' + R.roomId + location.search);
  }
  R.startRoomNav(); // the menu (☰) and Settings, as the homepage has them
  window.__wpRoom = { _debug: roomDebug };
  window.__wpHost = pageHost(config()); // (before the scripts below, which read it)
  loadScriptOnce('stall-telemetry.js').then(telReady, telReady); // (nothing is kept if it can't load)
  connect();
  watchSocket();
  loadScriptOnce('chat-overlay.js').catch(() => {}); // chat, call and stickers, in room mode
  // party copies (local-copy.js, room mode): the room's shows download ahead
  loadScriptOnce('local-copy.js').then(
    () => {
      window.__wpLocalCopy?.onChange(() => {
        R.renderShows();
        R.copyCheck();
      });
      R.feedCopies();
      R.settingsChanged(); // (Settings, if it's up, has downloads now)
    },
    () => {}
  );
  setInterval(R.tick, 250);
  keepAlive();
  setInterval(slowTick, 2000);
}

// /config.json: asked for in room.html's <head> (window.__wpConfigP) while the scripts load, once for
// the page: boot and the overlay and local-copy.js (window.__wpHost.config) share it
function config(): Promise<unknown> {
  window.__wpConfigP ??= fetch(BASE + '/config.json', { cache: 'no-store' }).then((r): Promise<unknown> => {
    if (!r.ok) throw new Error(String(r.status));
    return r.json();
  });
  return window.__wpConfigP;
}
function boot(): void {
  R.roomId = roomIdFrom(location.pathname);
  wireUi();
  config()
    .then(x => {
      const cfg = readConfig(x) ?? {};
      R.JF = (cfg.jellyfinPublicUrl ?? '').replace(/\/+$/, '');
      R.subsyncOn = !!cfg.subsync;
      R.jfMin = cfg.jellyfinMin;
      if (cfg.instanceName) {
        R.appName = cfg.instanceName;
        el('wp-home-title').textContent = R.appName;
        document.title = R.appName;
      }
      if (!R.JF) {
        msg("Party rooms aren't set up on this server yet: its admin sets the Jellyfin address in /admin.");
        return;
      }
      if (!loadAuth()) {
        signIn(afterSignIn);
        return;
      }
      dropAdminMark(); // (signed in already: nothing will take /admin's mark)
      whoAmI();
    })
    .catch(() => msg("Can't reach the watch party server. Reload to try again."));
}
const readMe = shape({ Id: text, Name: text }, {});
/** Signed in before: who that is, and on with the page. */
function whoAmI(): void {
  const saved = R.A;
  if (!saved) return;
  // Kept from the sign-in: the page comes up now, and Jellyfin is asked alongside (a renamed account, a
  // sign-in it has since dropped).
  const known = !!(saved.user && saved.name);
  if (known) afterSignIn();
  jf('/Users/Me')
    .then(x => {
      const me = readMe(x);
      if (!me) throw err('empty');
      if (R.A !== saved) return; // (signed in again meanwhile: the room's socket said auth)
      saved.name = me.Name;
      saved.user = me.Id;
      if (!known) afterSignIn();
    })
    .catch((e: unknown) => {
      if (codeOf(e) !== 'auth') {
        if (!known) msg("Can't reach Jellyfin at " + R.JF + '. Reload to try again.');
      } else if (R.A === saved) {
        forgetAuth();
        // the page loaded again closes the socket and anything playing, and shows the sign-in
        if (known) location.reload();
        else signIn(afterSignIn);
      }
    });
}

// the page starts once every part is in
const PARTS = ['bar', 'sync', 'shows', 'home', 'gifs', 'colors', 'player', 'info'],
  missing = new Set(PARTS);
function ready(part: string): void {
  if (!missing.delete(part) || missing.size) return;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
}

const core: RoomCore = {
  $: id => document.getElementById(id),
  ready,
  send,
  sendChange,
  sNow,
  jf,
  item,
  abs,
  withKey,
  authHeader,
  deviceId,
  signOut,
  err,
  msg,
  status,
  playerFailed,
  playerBack,
  pref,
  setPref,
  setPrefOf,
  freshRoom,
  link,
  linkSample,
  linkStandIn: standIn,
  stream,
  search,
  qualityMenu,
  avEmpty,
  pickSub,
  tel,
  loadScriptOnce
};
window.__wpRoomApp = Object.assign(R, core, helpers) satisfies RoomApp;

declare global {
  interface Window {
    /** For the tests. */
    __wpRoom?: { _debug: typeof roomDebug };
  }
}
