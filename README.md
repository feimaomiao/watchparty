# Jellyfin Watch Party Chat

Twitch-style text chat scoped to a Jellyfin SyncPlay group. A lightweight Python WebSocket server holds ephemeral per-group rooms (in-memory, last 50 messages, no database). A JS/CSS overlay injected into the Jellyfin web client detects the current SyncPlay group, shows a chat button next to the SyncPlay button, and renders a right-docked chat panel.

## Architecture

```
Browser (Jellyfin web client)
  └─ chat-overlay.js  ─── wss://server.example.ts.net/watchparty ──► watchparty_server.py :8770
                                       │
                              tailscale serve path  (/watchparty → 127.0.0.1:8770)
                              reuses the server node TLS cert — does NOT touch svc:example
```

Messages are attributed to the Jellyfin username supplied at join time. No Jellyfin API token ever reaches the chat server. Group membership is soft / client-driven (the server trusts the join frame).

## Known maintenance point: SyncPlay button selector

`chat-overlay.js` → `syncPlayButton()` places the chat button next to the Jellyfin SyncPlay button using:

```js
document.querySelector(
  '.btnSyncPlay, button[is="paper-icon-button-light"].btnSyncPlay, .videoOsdBottom .btnSyncPlay'
)
```

A Jellyfin web-client version bump could rename this class. If the chat button stops appearing next to the SyncPlay button, open DevTools console during playback and run:

```js
[...document.querySelectorAll('button')]
  .filter(b => /sync\s*play/i.test(b.title + ' ' + b.className + ' ' + (b.getAttribute('aria-label')||'')))
  .map(b => b.className)
```

Update the selector list in `syncPlayButton()` to match, then redeploy the overlay.

## Group detection API

The overlay polls `ApiClient.getJSON(ApiClient.getUrl('SyncPlay/List'))` every 4 s to detect the current group. The response is an array of objects with `GroupId` and `Participants` (array of usernames). If a Jellyfin update changes this shape, adjust `fetchGroups()` / `pickGroupId()` in `chat-overlay.js`.

## File layout

```
watchparty/
  watchparty_server.py          # WS server, rooms in memory
  com.user.watchparty-chat.plist  # LaunchAgent plist (deploy to ~/Library/LaunchAgents/)
  install-overlay.sh            # idempotent overlay injector — re-run after Jellyfin updates
  web/
    chat-overlay.js             # browser overlay (group detection, WS client, chat UI)
    chat-overlay.css            # panel + button styles
  tests/                        # node + pytest unit tests
```
