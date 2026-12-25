// What the pages put on `window`, for the scripts here that run code in one. To the pages a hook may not be there yet; a
// test that takes one from a page without it is to fail, so here each is there (`window` is Window & typeof globalThis).
// What a test puts on a page itself it declares in its own file, under a name no other test has: all share one Window.
import '../web/src/admin.tsx';
import '../web/src/call.ts';
import '../web/src/copies/window/settings.ts';
import '../web/src/local-copy.ts';
import '../web/src/room/player/hls.ts';
import '../web/src/room/player/renderers.ts';
import '../web/src/shared/page.ts';
import type { CallForTests } from '../web/src/call/api.ts';
import type { ChatForTests } from '../web/src/chat-overlay.ts';
import type { LocalCopy } from '../web/src/copies/app.ts';
import type { OverlayActions } from '../web/src/overlay/app.ts';
import type { RoomApp } from '../web/src/room/app.ts';
import type { Host } from '../web/src/room/host.ts';
import type { roomDebug } from '../web/src/room/page/page-host.ts';
import type { PlayHealth } from '../web/src/telemetry/health.ts';

declare global {
  var __WATCHPARTY_TEST__: ChatForTests;
  var __WP_CALL_TEST__: NonNullable<Window['__WP_CALL_TEST__']>;
  var __WP_LC_TEST__: NonNullable<Window['__WP_LC_TEST__']>;
  var __wpCall: CallForTests;
  var __wpHost: Host;
  var __wpLocalCopy: LocalCopy;
  var __wpOverlay: OverlayActions;
  var __wpPlayHealth: PlayHealth;
  var __wpRoom: { _debug: typeof roomDebug };
  var __wpRoomApp: RoomApp;
}
