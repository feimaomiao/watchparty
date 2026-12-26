import { readConfig } from './shared/config.ts';
import { codeOf } from './shared/errors.ts';
import { shape, text } from './shared/shape.ts';
import type { RoomCore } from './room/app.ts';
import { wireUi } from './room/page/controls.ts';
import { R, setRoom, state } from './room/page/core.ts';
import { helpers } from './room/helpers.ts';
import { newRoomId, roomIdFrom } from './room/home.ts';
import { err, item, jf } from './room/page/jellyfin.ts';
import { pageHost, roomDebug, stream } from './room/page/page-host.ts';
import { link, linkSample, pref, setPref, setPrefOf, standIn, startSettingsEmpty } from './room/page/prefs.ts';
import { pickQuality, qualityMenu } from './room/page/quality.ts';
import { loadScriptOnce, tel, telReady } from './room/page/scripts.ts';
import { search } from './room/page/search.ts';
import { dropAdminMark, forgetAuth, loadAuth, signIn, signOut } from './room/page/signin.ts';
import { slowTick } from './room/page/slow-night.ts';
import { connect, keepAlive, watchSocket } from './room/page/socket.ts';
import { msg } from './room/page/stage.ts';
import { sNow, send, sendChange } from './room/page/wire.ts';
import { drawBar } from './room/parts/bar.tsx';
import { createColors } from './room/parts/colors.tsx';
import { createGifs } from './room/parts/gifs.tsx';
import { createHome } from './room/parts/home.tsx';
import { createInfo } from './room/parts/info.tsx';
import { player } from './room/parts/player.ts';
import { shows } from './room/parts/shows.tsx';
import { sync, watchFocus } from './room/parts/sync.ts';

function afterSignIn(): void {
  if (R.roomId || new URLSearchParams(location.search).get('item')) start();
  else R.startHome();
}
let started = false;
function start(): void {
  if (started) return connect();
  started = true;
  if (!R.roomId) {
    R.roomId = newRoomId();
    startSettingsEmpty(R.roomId);
    history.replaceState(null, '', R.BASE + '/room/' + R.roomId + location.search);
  }
  R.startRoomNav();
  window.__wpRoom = { _debug: roomDebug };
  window.__wpHost = pageHost(config());
  loadScriptOnce('stall-telemetry.js').then(telReady, telReady);
  connect();
  watchSocket();
  loadScriptOnce('chat-overlay.js').catch(() => {});
  loadScriptOnce('local-copy.js').then(
    () => {
      window.__wpLocalCopy?.onChange(() => {
        R.renderShows();
        R.copyCheck();
      });
      R.feedCopies();
      R.settingsChanged();
    },
    () => {}
  );
  setInterval(R.tick, 250);
  keepAlive();
  setInterval(slowTick, 2000);
}

function config(): Promise<unknown> {
  window.__wpConfigP ??= fetch(R.BASE + '/config.json', { cache: 'no-store' }).then((r): Promise<unknown> => {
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
      dropAdminMark();
      whoAmI();
    })
    .catch(() => msg("Can't reach the watch party server. Reload to try again."));
}
const readMe = shape({ Id: text, Name: text }, {});
function whoAmI(): void {
  const saved = R.A;
  if (!saved) return;
  const known = !!(saved.user && saved.name);
  if (known) afterSignIn();
  jf('/Users/Me')
    .then(x => {
      const me = readMe(x);
      if (!me) throw err('empty');
      if (R.A !== saved) return;
      saved.name = me.Name;
      saved.user = me.Id;
      if (!known) afterSignIn();
    })
    .catch((e: unknown) => {
      if (codeOf(e) !== 'auth') {
        if (!known) msg("Can't reach Jellyfin at " + R.JF + '. Reload to try again.');
      } else if (R.A === saved) {
        forgetAuth();
        if (known) location.reload();
        else signIn(afterSignIn);
      }
    });
}

const own: RoomCore = {
  send,
  sendChange,
  sNow,
  jf,
  item,
  signOut,
  pref,
  setPref,
  setPrefOf,
  startSettingsEmpty,
  link,
  linkSample,
  linkStandIn: standIn,
  stream,
  search,
  qualityMenu,
  pickQuality,
  tel
};

const core = Object.assign(state, own, helpers),
  home = createHome(core),
  gifs = createGifs(Object.assign(core, home.on)),
  colors = createColors(),
  info = createInfo();
setRoom(Object.assign(core, { ...sync, ...player, ...shows, ...home.on, ...gifs.on, ...colors.on, ...info.on }));
window.__wpRoomApp = R;

if (!(+pref('wp_room_sets_at', '0') > 0)) setPref('wp_room_sets_at', String(Date.now()));

drawBar();
watchFocus();
home.draw();
gifs.draw();
colors.draw();
info.draw();

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();

declare global {
  interface Window {
    __wpRoom?: { _debug: typeof roomDebug };
  }
}
