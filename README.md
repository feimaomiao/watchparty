# Jellyfin Watch Party Chat

Twitch-style text chat scoped to a Jellyfin SyncPlay group. A lightweight Python WebSocket server holds ephemeral per-group rooms (in-memory, last 50 messages, no database). A JS/CSS overlay **served from our own origin** detects the current SyncPlay group, shows a **self-owned floating chat button** (fixed to the right edge, shown only while you're in a group), and renders a right-docked chat panel. When the panel is open, the Jellyfin **video, its controls, and page content shrink to sit beside the chat** (side-by-side — nothing is covered and the player controls stay clickable). Each username renders in its own color, and typing in the chat does not trigger Jellyfin's player keyboard shortcuts.

## Architecture

```
Browser (Jellyfin web client)
  ├─ chat-overlay.js  ─── wss://server.example.ts.net/watchparty ──► watchparty_server.py  :8770 (WebSocket)
  └─ loads JS+CSS  ────── https://server.example.ts.net/wp/ ───────► watchparty_server.py  :8771 (static thread)
                                     │
                            tailscale serve proxies  (/watchparty → :8770, /wp → :8771)
                            reuses the server node TLS cert — does NOT touch svc:example
```

The overlay JS and CSS are served from `https://server.example.ts.net/wp/`. `watchparty_server.py` runs a small stdlib static-file server (`SimpleHTTPRequestHandler`) on `127.0.0.1:8771` serving `~/watchparty/web`, and `tailscale serve` **proxies** `/wp` → `127.0.0.1:8771`. (The macOS App Store Tailscale build can't serve a filesystem path directly — "Path serving is not supported on macOS due to sandbox restrictions" — so we proxy to a local port instead, the same pattern as `/watchparty`.) A single `<script src=".../wp/chat-overlay.js">` loader is injected into the Jellyfin web bundle; the script self-loads its stylesheet by injecting a `<link>` pointing at the same origin.

Messages are attributed to the Jellyfin username supplied at join time. No Jellyfin API token ever reaches the chat server. Group membership is soft / client-driven (the server trusts the join frame).

## Delivery: getting the overlay loaded

The overlay is pulled in by a one-line loader. **Its form depends on the mechanism**: an HTML `<script>` tag when injected into `index.html` (manual / WatchPath), or a **JavaScript** loader when delivered by the JavaScript-Injector plugin (which runs its entries *as JavaScript*).

### Primary: JavaScript-Injector + File Transformation plugins (intended)

The Jellyfin **JavaScript-Injector** + **File Transformation** plugins inject the loader at run time, surviving Jellyfin app updates with no manual reinstall. These are the intended long-term mechanism.

⚠️ **JavaScript-Injector runs each entry as JavaScript** — it bundles `RequiresAuthentication=false` entries into `/JavaScriptInjector/public.js`, served via `<script src>`. So the entry must be a **JS loader, NOT an HTML `<script>` tag**. Pasting `<script src=…>` there is a JavaScript syntax error that silently breaks the entire `public.js` bundle (nothing loads, no obvious error in `index.html`). Use this as the entry's script, with `RequiresAuthentication = false`:

```js
(function(){
  if (window.__wpChatLoaded) return; window.__wpChatLoaded = true;
  var s = document.createElement('script');
  s.src = 'https://server.example.ts.net/wp/chat-overlay.js';
  s.async = true;
  document.head.appendChild(s);
})();
```

After saving, `public.js` regenerates immediately (no Jellyfin restart); unregister the browser service worker once to pick it up.

## UI behavior notes

- **Floating button (no Jellyfin-DOM coupling):** the chat launcher is a self-owned `button.wp-btn` appended to `document.body` and styled `position: fixed` (right edge, vertically centered). It does **not** attach to any Jellyfin element, so Jellyfin web-client updates can't break it. It is created by `ensureButton()` when you're in a SyncPlay group and removed when you leave.
- **Keystroke isolation:** the panel calls `stopPropagation()` on `keydown`/`keyup`/`keypress`, so typing in the chat box never triggers Jellyfin's player shortcuts (m/f/space/arrows). See `buildPanel()`.
- **Per-user colors:** `colorForUser()` maps each username to a stable HSL hue (deterministic, readable on the dark panel). Only the username is colored; message text stays white.
- **Fullscreen limit:** Jellyfin's *true*-fullscreen button puts the player in browser fullscreen, which (by the Fullscreen API) hides any overlay outside the fullscreened element — so the chat is unavailable in true-fullscreen. Windowed playback (normal SyncPlay) shows the side-by-side chat.

## Known maintenance point: side-by-side layout selectors

Unlike the button, the side-by-side layout **is** coupled to Jellyfin's DOM. `chat-overlay.css` constrains these Jellyfin layers to `calc(100vw - 330px)` while `body.wp-open`, so the video/controls/content shrink beside the 330px panel:

```css
body.wp-open .videoPlayerContainer,
body.wp-open video.htmlvideoplayer,
body.wp-open .videoOsdBottom,
body.wp-open .mainAnimatedPages,
body.wp-open .skinHeader { width: calc(100vw - 330px) !important; left: 0 !important; right: auto !important; }
```

If a Jellyfin web-client update renames these, the symptom is the chat **overlapping** the video/controls again instead of sitting beside them. Re-probe in the DevTools console during playback:

```js
// video container:
(function(){var c=[];for(var e=document.querySelector('video');e&&e!==document.body;e=e.parentElement)c.push(e.tagName+'.'+(e.className||''));console.log(c.join('\n'));})()
// control bar: walk up from the fullscreen button; main content: .mainAnimatedPages / .skinBody; header: .skinHeader
```

Update the selector list in `chat-overlay.css` to match, then redeploy the overlay. (To change the panel width, update both `330px` in `.wp-panel` and the `calc(100vw - 330px)` values.)

## Group detection API

The overlay polls `ApiClient.getJSON(ApiClient.getUrl('SyncPlay/List'))` every 4 s to detect the current group. The response is an array of objects with `GroupId` and `Participants` (array of usernames). If a Jellyfin update changes this shape, adjust `fetchGroups()` / `pickGroupId()` in `chat-overlay.js`.

## File layout

```
watchparty/
  watchparty_server.py                  # WS server, rooms in memory
  com.user.watchparty-chat.plist        # LaunchAgent plist (deploy to ~/Library/LaunchAgents/)
  com.user.watchparty-reinject.plist    # LaunchAgent: auto-reinject loader on Jellyfin update
  install-overlay.sh                    # idempotent loader injector; also called directly by the WatchPath agent
  web/
    chat-overlay.js                     # browser overlay (group detection, WS client, chat UI)
    chat-overlay.css                    # panel + button styles
  tests/                                # node + pytest unit tests
```
