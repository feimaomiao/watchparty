# Implicit state machines in watchparty

Audit of commit `f3ea5a0`, 2026-11-04. All 12 Tier 1 hazards were then reproduced against the real
stack and fixed on 2026-11-05 (see Tier 1). Tiers 2 and 3 are still open, but for #14, #17, #23, #25 and
#26 (fixed 2026-11-06, spec `2026-11-06-room-upgrades.md`). Line numbers are from
`f3ea5a0`, so the Tier 1 ones predate the fixes.

2026-12-10: calls routed through LiveKit were removed (`sfu.py`, `call-sfu.js`; `S.mode` is now the
boolean `S.admitted`). Everything below about the SFU or LiveKit describes code that is gone: #20,
#21, #22, C4, C11 and the LiveKit rows no longer apply.

2026-12-11: watchparty no longer runs on jellyfin-web's pages (the JavaScript-Injector loader, the
SyncPlay hook and rejoin, `abr-lite.js`, `dash-live.js`, live audio over a copy and local-copy.js's
PlaybackInfo hook are gone; rooms are the only page). Everything below about them describes code
that is gone: #11, O1, O2, O3, O6, O7, S11, L6, the SyncPlay membership and live audio rows, and the
`abr-lite.js` and live audio Tier 3 rows no longer apply. The jellyfin-web half of #17 went with it.

A state machine counts as implicit when something has lifecycle states but no single named
transition function or table. `timeline.py` is the one explicit machine in the app, and it is the
reference point: named phases, every change through a method, pure and tested.

The audit found about 70 implicit machines. That counts each side of a distributed machine once
per subsystem, so the call and booking machines appear twice.

Encodings used below:

| Tag | Meaning |
|---|---|
| string | A status string, written from many places |
| bools | Booleans that together make up the state |
| presence | A field, timer handle, map entry or lock that is set or absent |
| generation | A counter or token used for cancellation or staleness |
| window | "Ignore X for N ms", TTLs, grace periods, cooldowns |

Evidence labels on hazards:

| Label | Meaning |
|---|---|
| **Ran** | Reproduced by running the real code |
| **Probe** | A throwaway probe ran the real module, and the code was read as well |
| **Read** | The code path was opened and it holds; not run |
| **Reported** | Found by one analysis pass; not opened a second time |

Effects on Jellyfin, and anything that depends on network timing, were not tested unless the entry
says so. Every citation that names a file was checked to land on a real, non-blank line. Bare `:N`
continuations were not, and catalogue line numbers come from the analysis passes.

---

## 1. Hazards, ranked

### Tier 1: viewers will hit these (all reproduced and fixed)

Each was reproduced with real Chrome, the real server, real `room.html` or jellyfin-web and the
throwaway Jellyfin, with a control run where the code should behave, then rerun after the fix.

| # | Fix | Decision or limit to know about |
|---|---|---|
| 1 | The already-open path returns the session's API | |
| 2 | The last player out holds the room as `starting` at the position reached, like a restart | Decided here: the room resumes by itself when someone returns, it does not stay paused |
| 3 | `loadItem` sends `tl-wait off` when it drops a waiting player | |
| 4 | Picking an item counts as Retry for a failed page | Failed pages still cannot pause or seek; `test_a_player_that_gives_up…` pins that on purpose |
| 5 | `loadIndex` reads strictly, under the index lock | A truly corrupt index now turns copies off in that browser, nothing deleted, until `index.json` is removed. No UI offers that |
| 6 | A member keeps its pure mode through `joined`, so the resume carries it | If a call ended while a member was away and they return alone, the new call starts pure |
| 7 | The roster shows the mic off, the viewer gets a notice, and `tick` retries every 5 s | |
| 8 | `auth` keeps the normal socket teardown and stops the player; `start()` runs once | |
| 9 | `setSub` reloads without burn-in when turned Off | |
| 10 | Save merges what the dialog changed onto the current list (`mergeShows`) | |
| 11 | `rjEnd` clears `spGroup` when the page ended outside the group | |
| 12 | `next` follows only when the room moves to an episode, not on any load | The `why === 'ended'` branch at `room-sync.js:31` still re-advances on a reconnect; `room.js:605` suggests that is deliberate |

Corrections to the first version of this report:
- **#2:** the room did jump to "ended" (66 s into a 60 s movie), but Jellyfin did not mark it Played
  in that run. With the fix a 600 s movie held its place and stayed unplayed. The 60 s fixture did
  show Played afterwards, which fits Jellyfin's short-item rule but was not proven.
- **#5:** the trigger is not only corruption. A save from another tab between `getFile()` and
  `text()` throws `NotReadableError` on a healthy index, confirmed in Chrome's OPFS.
- **#4:** the reproduction used `_debug.fail()`, the real failure handler, not a really unplayable item.
- **#3, #7, #9:** the stall, the busy mic and the `dvdsub` track were simulated at the browser edge.

| # | Hazard | Machine | Where | Evidence |
|---|---|---|---|---|
| 1 | **Pressing Play while a movie's fill is open gives no picture.** `open()` returns the private session `s` instead of `s.api` on the already-open path. `loaders` is undefined, so hls.js is never created. `close` is undefined too, so the session never closes and every other movie streams for the life of the tab. The fill window can last hours. | L1 | `local-copy-roll.js:192` vs `:251`; `room-player.js:143` | **Ran**, fixed |
| 2 | **An empty room's clock keeps running.** Nothing pauses the timeline when the last player leaves, and a named room never expires. Everyone closes their laptops mid-episode; the next day the position is past the end, `tl-ended` fires, and the room moves to the next item or stops at "ended". `to_json` already avoids this same drift for server restarts. | S3, R1 | `timeline.py:190`, `hub.py:812`, `room.js:37`, `room-sync.js:119` | **Ran**, fixed |
| 3 | **The room freezes in `waiting`.** A stalled viewer's player reloads in the same page (quality or sound change, H.264 fallback, pieces to stream, burn switch). `loadItem` sets `waitOn=false` without sending `tl-wait off`, so that socket stays in `waiters` forever. The server has no cap, so the room waits until someone seeks or toggles pause. A full page reload is safe, because the socket closing counts as leaving. | R1 | `room-player.js:45`, `room-sync.js:115`, `timeline.py:172` | **Ran**, fixed |
| 4 | **A viewer whose player failed is locked out.** After `tl-player off`, `hub.py:539` drops their `tl-load` and `tl-cmd` with no echo, while the UI stays live. A sole viewer on an unplayable item can pick another item only in the moment after Retry or a reload, because the player fails again within about a second. | R2 | `hub.py:539` vs `:555` | **Ran**, fixed |
| 5 | **Unreadable `index.json` deletes every copy folder.** `loadIndex` reads non-strictly, so any read or parse error becomes an empty index, then the sweep removes every `[xxxxxxxx]` folder no job holds. The comment at `:969` explains exactly this danger, but strict mode is not used here. In a folder store this runs in the viewer's own folder. Rare trigger, total loss. | L3 | `local-copy.js:1057`, `:1076-1079`, `:971-975` | **Ran**, fixed |
| 6 | **Pure call never survives a server restart.** `notePure(f.call)` overwrites `S.roomPure` with the restarted server's `false` before `joinFrame` reads it, so no real client can send `pure:true`. The restore in `calls.py:136` is dead code. `test_pure_call_survives_a_server_restart_via_the_first_resume` passes because it sends `pure=True` by hand. Every deploy silently ends pure call. | C2 | `call.js:1421` vs `:1424`, `:548` | **Ran**, fixed |
| 7 | **The mic can die silently.** `reacquireMic(true)` stops the track before asking for a new one. If that fails, the stopped track stays in `S.local`, the error is swallowed, `stop()` fires no `ended`, and the roster still says mic on. Trigger: toggling noise suppression, echo cancellation or AGC with the mic busy. Unplugging the last mic reaches the same state with an unhandled rejection. | C5 | `call.js:1061`, `:1107`, `:1049` | **Ran**, fixed |
| 8 | **Re-sign-in runs `start()` twice.** The `auth` handler clears `ws.onclose` first, so teardown is skipped. `start()` has no guard, which gives a second `R.tick` interval, a second clock ping, a second subtitle rAF loop and a new `__wpHost`. The overlay stays on "not signed in". | R4 | `room.js:640`, `:845`, `:908-910` | **Ran**, fixed |
| 9 | **Subtitles Off leaves burned-in subtitles.** `if (!s) return` comes before the burn check, so `setSub(-1)` never reloads the picture. | R3 | `room-player.js:292` vs `:297` | **Ran**, fixed |
| 10 | **Edit room's Save overwrites the show list from a stale snapshot.** It always sends the whole `shows` list, even for a rename, and the server replaces the list. Open Edit, let an episode end or someone add a show, then Save a new name: the older list comes back. | R10 | `room-home.js:185`, `party.py:117-127` | **Ran**, fixed |
| 11 | **A failed rejoin leaves `spGroup` set.** `rjEnd` never clears it and `NotInGroup` is swallowed while a rejoin runs, so after `gone`, `denied` or `gave-up` the page polls forever, restarts a rejoin at the next socket close, and writes reload marks for a group it is not in. If the same account is in that group on another device, this non-member page shows the party. | O1 | `chat-overlay.js:1112-1119`, `:1051`, `:1059`, `:43` | **Ran**, fixed |
| 12 | **A hand-set Up next is undone.** Any `loadItem` on the current episode (late joiner, reload, quality change) sets the show's `next` back to it, because every client writes that pointer.  | R9 | `room-player.js:59`, `room-shows.js:47-50` | **Ran**, fixed |

### Tier 2: narrower trigger, or the effect is partly unverified

| # | Hazard | Machine | Where | Evidence |
|---|---|---|---|---|
| 13 | **Taking over a booking may stop the encoding its own fetch reads.** The takeover keeps `fill` but leaves `dl`, so `_slot_cleanup` calls `copy_cleanup` for the same device and session. `copies.py:18-21` says that call deletes the file. The Jellyfin effect is untested; the test fake only records the call. Combined with #14 this could store a truncated file. | S1 | `copies.py:342-343`, `:212-215` | **Probe**, effect unverified |
| 14 | **A clean short EOF is stored as a whole copy.** `_run` rejects only zero bytes, with no length check. A truncated file gets a `.json` and a `ver`, and is served to everyone for up to 30 days. | S2 | `copies.py:582` | **Ran**, fixed |
| 15 | **The two exits from a roll disagree.** `toStream` keeps the booking so the conversion finishes. `close(s, 'front')`, for the same "behind the conversion" condition at start-up, frees it and the server cancels the fill, so each retry of that resume cancels the conversion again. A plain `close()` also cancels the fill for followers, despite the comment at `roll:273`, and reports a false `done`. | L1, L4 | `local-copy-roll.js:239`, `:246`, `:282`, `:290` | **Read** |
| 16 | **Streaming only and a starting stream do not stop a roll.** `prefChanged` and `stop()` act only on `st.job`, and `loop` never checks `streamOnly`. Comments at `lc:663` and `lc:2276` promise otherwise. | L2 | `local-copy.js:2109`, `:677` | **Read** |
| 17 | **A room can play an outdated copy forever.** The `stale` transition exists only on the jellyfin-web path. `copyUrlFor` never compares `sourceSize`. Conversely, `copyUrlFor` marks a copy stale on any failure, transient included, and nothing clears `stale`, so a good copy is deleted after 2 days. | L2 | `local-copy.js:2435-2443`, `:251` | **Ran**, fixed |
| 18 | **Waking a laptop kills a cached download.** The slot lapses, so the server cancels the fill and deletes the entry. The re-take ignores `m.file` and `m.ver`, so the job keeps a dead ticket and fails with 404. The comment says "keep downloading either way". | L4 | `local-copy.js:1237-1241` | **Read** (client side) |
| 19 | **A stale `call-ok` lands after Leave.** The handler has no `S.inCall` guard and teardown does not clear `S.joining`. The client sets `S.mode` while out of the call and builds peers with `S.id===null`. The next join reuses those zombies. About one round trip wide. | C1 | `call.js:1431-1447`, `:1513` | **Read** |
| 20 | **The SFU retry budget resets on every connect.** A path that connects and then loses media always takes the retry branch, never sends `call-sfu-fail`, and loops. | C4 | `call-sfu.js:74`, `call.js:1366` | **Read** |
| 21 | **A rejected `publishTrack` is never retried.** The call looks connected with no mic or camera until another event calls `sfuPublish`. | C11 | `call-sfu.js:174` | **Read** |
| 22 | **`capH` survives teardown.** The next routed call opens at 1080 and never lowers, because `manageCapture` runs only past the SFU return in `tick`. | C8 | `call.js:1522`, `:850`, `:878` | **Read** |
| 23 | **`host.pause` skips `waiting`.** The server accepts pause there. A pure-call pause during buffering is a silent no-op, and the room resumes. | R1 | `room.js:873` vs `timeline.py:129` | **Read**, fixed |
| 24 | **`Playing` is lost on the burn path.** `setSub` at first metadata can swap `R.P`. The next line marks the new, empty player as reported, and `report` returns because it has no `ms`. Jellyfin never hears `Playing` for that session. | R3 | `room-player.js:212-213`, `:246` | **Read** |
| 25 | **A bad whole copy dead-ends.** The stream fallback excludes `P.copy`, and Retry passes no `noCopy`, so the same copy plays again. Pieces do fall back. | R3 | `room-player.js:234`, `room.js:462` | **Ran**, fixed |
| 26 | **`tl-ended` and `tl-wait` latches survive a reconnect.** They advance even when `send` drops the frame, and only `sentReadyRev` resets on `joined`. A sole viewer can sit past the end while the room stays `playing`. | R1 | `room.js:538`, `:604`, `room-sync.js:106-108` | **Read**, reproduced in `test-room-logic.js`, fixed |
| 27 | **The lobby stays blank after one failed item fetch.** `getItem` failure only clears `asked`, and `sig` was already set, so render never retries. | R11 | `room-info.js:32`, `:167`, `:254` | **Read** |
| 28 | **Part scripts can run twice.** If both overlay parts fail, each `onerror` schedules its own `loadParts`, and neither part has a load guard. A deploy window could cause this. A second `overlay-call.js` subscribes `renderCall` again. | O5 | `chat-overlay.js:3664-3671`, `overlay-call.js:1347` | **Read** |
| 29 | **Drift resync's Ready is untracked.** If `Buffering` lands and the 1 s `Ready` is lost, the page holds the group in Waiting, and `spdDrift` then returns null, so the fix cannot repeat. | O3 | `chat-overlay.js:1338`, `:1315` | **Read**, server effect from a code comment |
| 30 | **A deleted room's id can come back.** The hold lasts 10 minutes in memory. A tab that sleeps past it, or a server restart inside it, re-makes the id as a blank open room, even if it was invite-only. | S7 | `rooms.py:49`, `hub.py:743` | **Read** |

Fixed from this tier, on 2026-11-06 (party room upgrades, Piece E). #14 was reproduced with the real
server and a truncated fragmented file. #17 and #25 were reproduced with the real `local-copy.js`
and `room-player.js` under `vm` on a stub page (`tests/web/test-localcopy-logic.js`, `tests/web/test-room-logic.js`),
not in a browser.

| # | Fix | Decision or limit to know about |
|---|---|---|
| 14 | `_run` refuses a fragmented mp4 with no whole `mfra`, or one short of the runtime by more than `max(5 s, 1%)`, as a failed fetch (`fill_short`) | The runtime comes from the booking's `runTicks`, so an overlay cached from before sends none and only the `mfra` rule applies; the booker's value decides for everyone on that fill. Copies already on disk are not checked |
| 17 | `copyFor` compares `msId` and size as the jellyfin path does (a size change is stale, another source only streams), and only `damaged` or `NotFoundError` marks a copy stale | Records wrongly marked before this stay stale and go after 2 days. A folder store's unplugged drive reads as not found |
| 25 | A whole copy's playback error reloads with `noCopy`, `copy-failed`, from the room's position; a decode error (code 3) also marks it stale | Other error codes leave it unmarked, so the next load tries it again, and falls back again |

### Tier 3: small, cosmetic, or low risk

| Hazard | Where | Evidence |
|---|---|---|
| Folding a notice into a fading one never removes `wp-notice-out`, so the update is invisible for 5 s | `chat-overlay.js:1571-1576` | Read |
| `pb.loading` stays true outside a party, muting the next pause and swallowing a resume | `chat-overlay.js:1479-1480` | Read |
| Dock stays up after the room info view, because `wakeDock` armed no timer | `chat-overlay.js:2815`, `:3731` | Read |
| A hidden tab closes a live stall, so `__wpPlayHealth.stalled` reads false mid-stall | `stall-telemetry.js:636`, `:645` | Read |
| `up-on-seek` has no `recMaxAgeMs` guard; `up-at-start` does | `abr-lite.js:281-283` vs `:317` | Read |
| ABR start window reopens mid-item on a new hls instance | `abr-lite.js:295-296` | Reported |
| `starving` has no settle guard, so a slow first fragment can step down | `abr-lite.js:77` | Reported |
| ABR hold end unpauses without re-checking the group | `abr-lite.js:275` | Reported |
| Client photo timeout is a flat 20 s, while the server keeps a moving transfer alive | `call.js:444`, `calls.py:223` | Read |
| Photos turned off during capture still send | `call-photos.js:80-82` | Reported |
| `dropBox` can detach a tile in Picture-in-Picture | `overlay-call.js:1175`, `:1182`, `:1212`, `:1239` | Reported |
| `closePeer` leaves the "Enable call audio" aggregate stale | `call.js:777-791` | Reported |
| A stale answer can poison a fresh mesh pair until `CONNECT_MS` | `call.js:633-635` | Reported |
| `onRoster` ignores `closedAt` while `reconcile` honours it, so a ghost pair can appear | `call.js:1398` vs `:912` | Reported |
| Live audio spawn race: two GETs on one ticket both start ffmpeg | `liveaudio.py:103-115` | Read |
| `ROOMS_MAX` is bypassed by naming a fresh room through `room-meta` | `rooms.py:64`, `party.py:100` | Probe |
| Sockets before admission are missed at shutdown | `hub.py:848` | Read |
| LiveKit participant outlives the roster after grace expiry | `sfu.py`, `calls.py:290` | Reported |
| `R.seeking` has no timeout, so an aborted seek blocks `tl-ready` | `room-player.js:216` | Reported |
| `'ended'` on one client moves everyone on; tick needs `end+2` | `room-player.js:230`, `room-sync.js:119` | Read |
| Overlay channel replays a stale `joined`, losing frames in the gap | `room.js:548-550`, `:594` | Reported |
| Apply/Undo state dies with the player on any same-item reload | `room-player.js:372-387` | Reported |
| Missed `subfile` frame: `joined` updates `R.subfiles` but runs no `setSub` | `room.js:597` | Reported |
| `renderBar` shows play during `waiting`, but a click sends pause | `room-player.js:453` | Reported |
| A second tab's download reads as "stopped", and Delete pulls its folder away | `local-copy-dialog.js:259-261` | Reported |
| Dialog sound pick lost at download for same-language tracks | `local-copy.js:1422`, `:1166` | Reported |
| Transient plan error stored as `refuse` | `local-copy.js:1211` | Reported |
| `removeMany` during verify re-follows a deleted series | `local-copy.js:1485`, `:2124` | Reported |
| Other-tab stop does not give back a `tries`, so an episode can be skipped | `local-copy.js:1035`, `:1541` | Reported |
| `next.from` never resets | `local-copy.js:1569` | Reported |
| `au.pause()` during a pending `au.play()` may disarm live audio | `local-copy.js:2001`, `:2013` | Reported |
| Orphan `.wp-panel` if a tick beats the second boot stage | `chat-overlay.js:1949-1957` | Reported |
| Reconnect wipes the unread count | `chat-overlay.js:3141` | Reported |
| Terminal refusals show "waiting for Jellyfin…" | `chat-overlay.js:3123` | Reported |

### Patterns behind the hazards

1. **A local reset that never sends its exit edge.** #3 and #26: client state resets without telling
   the server, and the server has no timeout. `timeline.py` has no cap by design, and dropped
   `ready`, `wait` and `ended` frames get no reply, so a client's rev-keyed resend is the only
   recovery. That design works for `ready`, and `wait` and `ended` do not follow it.
2. **Two code paths for one transition.** #1 (fresh vs already-open), #15 (`front` vs `toStream`),
   #17 (two `copyUrl` failure handlers), the ABR age guard, and the mesh rebuild paths.
3. **Mode exits that skip cleanup.** #8 and #19: `ws.onclose=null` and a teardown that leaves
   `S.joining` set.
4. **State on the wrong side of a boundary.** #2 and #12: room-level facts decided by whichever
   client happens to act.

---

## 2. Vocabulary checks

**Timeline phase (6 on the server).** The server has no transition into `idle`; it exists only for
a fresh timeline, so `!tl.item` is the real test. Client branches fall through safely except:

| Site | Gap | Result |
|---|---|---|
| `room.js:873` `host.pause` | Omits `waiting` | Wrong, hazard #23, fixed |
| `room-player.js:453` `renderBar` | `waiting` shows play, click sends pause | Mismatch with `togglePlay`, for buffering (a drop's hold sends play) |
| `room-info.js:54` | Late join deep in an item still gets a card | Comment at `:5-6` is stale, behaviour is fine |

**Copy state.** There is no stored state field. Four vocabularies exist: `job.state`
(planning, downloading, retrying, verifying), `recState` (none, partial, done, stale),
`copyStatus` (`recState` plus downloading) and `buttonLook` (adds streamonly). `planning` and
`streamonly` never reach `room.js` or `room-shows.js`, so those consumers have no unsafe
fall-through. `rec.active` is write-only.

**Call view.** `in` in `callButtonView` is real, but the button is hidden in a call, so
`overlay-call.js` compares only hidden, idle and live. `view.state` is a derived value, not a
machine.

**Voice isolation.** `off` appears only in `call.js` because `chat-overlay.js` just renders the
other values. There is one unnamed state: want on, in a call, state `off`, waiting for a gesture.

**tl-ready resend: safe.** `sentReadyRev` compares to the current rev, runs on every frame and every
250 ms, and resets on `joined` and `loadItem`.

---

## 3. Catalogue

### Distributed machines

These have state on two sides that must stay in step. They carry the most risk.

| Machine | Server side | Client side | Sync mechanism |
|---|---|---|---|
| Timeline follower | `Timeline` phase, `ready`, `waiters` | R1 | `rev` |
| Player participation | `rec["player"]` | R2 | `tl-player`, hello |
| Call membership and grace | S4 `room.call[cid]` | C1 | client-made call id, 15 s grace |
| Call routing | S5 `room.call_mode` | C4 | `call-state`, resume `mode` |
| Pure call | S6 triple | C2 | `call-state` |
| Conversion booking | S1 `CopySlot` | L4 | renew every 30 s, 90 s TTL |
| Cache entry and tickets | S2 | L1, L2 | `ver`, ticket, `/copies/index` |
| Call photos | S10 `room.photos` | C9 | `rid`, `seq`, two TTLs |
| Live audio | S11 ticket | L6 | one GET per seek |
| Subsync job | S12 | R7 | polling |
| SyncPlay membership | Jellyfin group, QueueCore | O1, O2, O3 | Jellyfin socket messages |
| LiveKit | LiveKit room | C4, C11 | SDK |
| Copy index across tabs | none (other tabs) | L3 | merge, BroadcastChannel, Web Locks |

### Server

**S1. Conversion booking (`CopySlot`).** `copies.py:36`, `:39`; `app["copy_ended"]`.
- States: free; held; lapsed-unswept; retired; ended; lost on restart (memory only).
- Encoding: presence, window.
- Transitions: take `:349`; same user replaced `:52-57`; takeover `:339-347`; renew `:69`; free `:76`; fetch complete `:83`; lapse `:95`, `:90`.

**S2. Cache entry and fetch (`CopyEntry`, `CopyFill`).** `copies.py:474`, `:454-459`, `:440-443`.
- States: absent; fetching; finishing; whole-idle; whole-read; whole-pinned; dropped. Fill: running, done, error. Cache: open, closing.
- Encoding: presence, bools, counter (`readers`), window (`rolled`, `used`, ticket `exp`), generation (`ver`, `changed` Event swap).
- Transitions: start `:549`; success `:584-589`; failure or cancel `:591-605`; lease ended `:610`; evict `:506-525`; startup `:476-501`.

**S3. Player roster.** `rec["player"]` `hub.py:752`, `:535`; `_players` `:449`.
- States per socket: non-player, unready, ready, buffering, gone. Room level: no players while still `playing`.
- Encoding: bools, presence, generation.
- Transitions: hello `:751`; `tl-player` `:533`; socket close `:812`; dispatch `:541-552`; persist `:109`.

**S4. Call membership.** `room.call` `hub.py:47`; entry `calls.py:150`; `join_lock` `hub.py:65`.
- States: absent; active; zombie-active; grace; expiring; detached.
- Encoding: presence, bools (`ws is None` and `grace` carry one fact twice), timer handle, window.
- Transitions: join `calls.py:150`; id switch `:139`; takeover `:145-147`; leave `:80-82`; socket closes `:282-286`; expire `:290-295`.

**S5. Call routing.** `room.call_mode` `hub.py:48`.
- States: None; mesh; sfu. There is no mesh to sfu edge during a call.
- Encoding: presence, string.
- Transitions: first join `calls.py:251-262`; fallback `:263-265`, `:86-90`, `:126-127`; last member gone `hub.py:69`.

**S6. Pure call triple.** `hub.py:52-54`.
- States: off-clean; off-after-switch; on (paused or not); on-resumed (unreachable, hazard #6).
- Encoding: bools.
- Transitions: `calls.py:96-98`, `:136`; `end_call` `hub.py:70`.

**S7. Room lifecycle.** `hub.rooms` `hub.py:224`; `room.expire` `:56`; `party.meta`; `kept` `party.py:100`; `deleted` `rooms.py:40`.
- States: absent; occupied-passing; occupied-kept; empty-armed; empty-kept; restored-armed; deleted-held; orphan.
- Encoding: presence, window.
- Transitions: hello `hub.py:743`; restore `:315-336`; create `rooms.py:61`; last out `hub.py:817`; wipe `:354`; rename `rooms.py:92`; delete `rooms.py:106`.
- By design: the first editor of a room with no creator becomes its creator, even with an empty frame (`party.py:54`). The docstring's "open to anyone" line is stale.

**S8. Socket admission.** Locals in `Hub.handle` `hub.py:693-696`.
- States: pre-hello; authenticating; refused (5 reasons); admitted; draining; gone.
- Encoding: presence, string.

| ID | Machine | Where | States | Encoding |
|---|---|---|---|---|
| S9 | Outbox | `hub.py:140-191` | idle, sending, killed, closed | bools, presence |
| S10 | Call photo request | `room.photos`, `calls.py:181-227` | none, open, closed, stale | presence, generation, window |
| S11 | Live audio ticket | `app["audio_tickets"]`, `liveaudio.py:51-145` | idle, streaming, spawning, replaced, expired-while-streaming, pruned | presence, window |
| S12 | Subsync job | `subsync.py:237-300` | queued, running, failed-held, failed-retryable, done, evicted | string, presence, window |
| S13 | Debounced saves | `hub.py:226-227`, `profiles.py:55` | clean, pending, dirty-unscheduled, failed-unretried | presence, bools |
| S14 | Warn-once flags (6 copies) | `hub.py:88`, `:240`, `telemetry.py:448`, `calltel.py:116` | ok, rejected-unwarned, rejected-warned | bools |
| S15 | Call log session | `calltel.py:109-110` | none, open, closed, cut | presence |
| S16 | Emote poll backoff | `emotes.py:80-81` | off, clean, failing-n, disabled | presence, counter |
| S17 | Net sampler baseline | `telemetry.py:546` | idle, no-baseline, fresh, stale | presence, window |
| S18 | fMP4 parser | `fmp4.py:121-136` | skipping, header, gathering, mdat64, moof-pending, bad | presence, string |
| S19 | Profile fields and load outcome | `profiles.py:51-55` | never-set, set-empty, set; missing, ok, quarantined | presence, tri-state |
| S20 | Sticker cooldown | `hub.sticker_rate` | open, counting, cooldown | window |

### Party room pages

**R1. Timeline follower.** `R.TL`, `sentReadyRev`, `sentEndedRev`, `waitOn`, `playTimer`, `seeking` `room.js:412-423`; `waitTimer` `room-player.js:15`.
- States: pre-joined; mirrored phase crossed with local sub-state. In loading or starting: not-ready (no meta, seeking, low readyState, off position, short buffer) then ready-sent. In playing: pre-`at`, running, drift-seeking, stalled-unreported, wait-reported, ended-sent. Also disconnected-but-still-ticking.
- Encoding: string, generation, bools, window.
- Transitions: frame `room-sync.js:26`; load `:33-36`; apply `:38`, `:69-83`; ready `:95`; stall `room-player.js:223-228`; stall cleared `room-sync.js:115`; ended `:119`, `room-player.js:230`, `:225`; resets `room-player.js:45`, `room.js:604`.

**R2. Player participation.** `R.failed` `room.js:455`; `rec["player"]`.
- States: counted; failed; retrying.
- Encoding: bool, mirrored server flag.
- Transitions: fail `room.js:456`; Retry `:459`; new item `room-sync.js:34`; reconnect `room.js:589`.

**R3. Player lifecycle and route.** `R.P`, `me0` `room-player.js:46-48`.
- States: none; fetching; attached; route chosen (file: copy or direct; hls: stream or pieces); meta; reported; torn down; failed-in-place. Route ladder: copy, pieces, direct, hls, h264, with burn on the side.
- Encoding: presence, generation (object identity), bools. `P.loading` is write-only.
- Transitions: `:27-46`, `:98-125`, `:164-171`, `:208-215`; fallbacks `:135`, `:153`, `:193`, `:235`, `:294`, `:297`.

**R4. Socket, hello, admission.** `ws`, `backoff`, `R.joined`, `joinedRaw` `room.js:409-428`, `:543`.
- States: connecting; awaiting joined; joined; reconnect wait; refused-terminal; refused-to-sign-in; refused-retrying.
- Encoding: presence, bool, and `ws.onclose=null` as a state change.
- Transitions: open `:587`; joined `:593`; refusals `:619-640`; close `:642`.

| ID | Machine | Where | States | Encoding |
|---|---|---|---|---|
| R5 | Overlay channel | `room.js:543-569` | 0, 1, 3, overlay-hello-pending | numeric, presence |
| R6 | Subtitle renderer | `P.subPick`, `P.subNow`, `P.octo`, `P.pgs`, `P.cues`, `P.burn` | off, text, ass, pgs, burn, each loading | presence, token |
| R7 | Subsync offer | `room-player.js:335-387` | none, scheduled, gated, asking, polling, answered, failed, applied | string, presence, window |
| R8 | Sign-in | `R.A`, `room.js:498-535`, `:920` | unknown, none, polling, unverified, verified, dead | presence |
| R9 | Show `next` pointer | server `shows[].next`, `room-shows.js:47` | at episode X, hand-set | written by every client |
| R10 | Edit room dialog | `room-home.js:17`, `:172-191` | closed, open with snapshot, saved | presence, closure |
| R11 | Room info view | `room-info.js:21-25` | picture, lobby, card, fading, slot withheld, slot given | string, presence, window |
| R12 | Autoplay gesture | `P.needGesture`, `room-sync.js:53` | free, blocked, unlocked | bool, listeners |
| R13 | Volume boost | `room-player.js:402-434` | element volume, waiting for gesture, routed | presence, bool |

### Calls

**C1. Call lifecycle.** `S.inCall`, `S.joining`, `S.joinGen`, `S.joinWait`, `S.id`, `S.room`, `S.mode` `call.js:473-503`.
- States: out; asking; joining; in; in-detached (socket down, server grace); in-unseated (grace expired, client unaware).
- Encoding: bools, presence, generation, window.
- Transitions: click `:1481`; denied `:1482`, `:1508`; granted `:1492`; `call-ok` `:1432`; `call-error` `:1450`; leave `:1513`, `:1527`; pagehide `:1665`; other room `:1417`; resume `:1424`.

**C2. Pure call, client mirrors.** `S.roomPure` `call.js:494`; `S.pure` `:489`; `state.pureSent` `chat-overlay.js:2507`; `state.call.pureSeen` `overlay-call.js:685`; body class `wp-pure`.
- States: off; on; on-as-found; resuming; per-viewer applied vs room value.
- Encoding: bools, string, several mirrored copies.

**C3. Mesh pair.** `S.peers[id]` `call.js:504`, `:701-706`; `S.closedAt`.
- States: absent; cooldown; offerer-fresh; answerer-waiting; negotiating; negotiated-not-connected; connected; degraded; ice-restarting; closed.
- Encoding: presence, bools, generation (`gen`, `remoteGen`), window.
- Transitions: create `:696`, from `:1398`, `:913`, `:1442`, `:629`, `:633`; offer `:726`; signals `:640-659`; connected `:743`; failed `:744-746`; close from 8 sites (`:627`, `:724`, `:821`, `:868`, `:869`, `:950`, `:1436`, `:1516`).
- This is the most complex machine in the app, and it has no transition function.

**C4. Routing and LiveKit connection.** `S.mode`, `S.lk`, `S.lkGen`, `S.lkRetry`; `lk.connected`, `everConnected`, `reconnecting` `call-sfu.js:51-86`.
- States: null; mesh; sfu-loading; sfu-connecting; sfu-connected; sfu-reconnecting; sfu-retry-asked; sfu-failed-reported.
- Encoding: string, presence, generation, bools, window.
- Transitions: `call.js:1496`, `:1437`, `:1440`, `:1428`, `:1361-1372`; `call-sfu.js:39`, `:59-61`, `:72`, `:85`.

**C5. Raw mic source.** The audio track in `S.local`, plus `S.mic`, `S.devMiss.mic`.
- States: live; swapping; broken-first; dead (no field records it).
- Encoding: presence only.
- Transitions: `call.js:1059-1073`, `:1045-1049`, `:1107`, `:1097`.

| ID | Machine | Where | States | Encoding |
|---|---|---|---|---|
| C6 | Voice isolation | `S.vi` `call.js:510` | off, starting, starting-with-track, on, failed, gesture-waiting | string, generation, presence |
| C7 | Camera on/off | `S.cam`, `S.camWait`, `S.camGen` | off, asking, on, swapping | bools, presence, generation |
| C8 | Capture height | `S.capH`, `S.fullAt`, `S.capBusy`, `S.photoBusy` | 720, raising, 1080, held, lowering, photo-raised | bools, window |
| C9 | Call photos | `S.photoReq`, `peer.photoIn`, `S.photoBusy` | none, awaiting, receiving-ws, receiving-p2p, settled | presence, window |
| C10 | Link free and tier application | `S.free`, `peer.applied`, `S.sentPressure` | free, held-free, not free; applied, dirty, in-flight | window, sentinel |
| C11 | SFU publish per kind | `lk.pub`, `lk.busy`, `lk.again` `call-sfu.js:51` | unpublished, publishing, published, swap pending | presence, bools |
| C12 | Tile staging, pop-out, PiP | `state.call.pop`, `popStage`, `stage`, `slotStage`, `state.boxes`, `t.pip` | staged, grid, box, column, PiP; pop closed, open, navigated | presence, bools |
| C13 | Tile watchdog | `state.call.tileBad` | healthy, bad-1, heal, cooldown | counter, window |
| C14 | Remote audio blocked | `peer.audioBlocked`, `S.audioBlocked` | playing, blocked, aggregate | bools |

The voice gate lives in `rnnoise-worklet.js`, which was not read.

### Local copies

**L1. Rolling movie session.** `cur` `local-copy-roll.js:180`; `s` `:195`; `idx.rolls[id]` `:224`.
- States: none; booting; open-owner idle or bursting; fetch in flight; retry wait; gave up (`s.full`); reader; closed; closed-lingering. Role, orthogonal to those: fill or player.
- Encoding: bools, presence (`fetch`, `ix`, `linger`, `unlock`, Web Lock, OPFS parts), window.
- Transitions: open `:195`; owner or reader `:262-272`; open state `:241`; booting to closed `:245`; fill to player `:192`; displaced `:193`; bursting `:340`; fail `:416-420`; close `:538`, `:541`, `:566`, `:591`; linger `:285`.

**L2. Download job and copy record.** `st.job` `local-copy.js:1393`; `st.idx.copies[id]` `:1441-1459`.
- Job states: none; planning; downloading; retrying; verifying; aborted-but-still-set.
- Record states, derived by `recState` `:386`: none; partial (running here, running elsewhere, dead on disk, non-resumable, 0-byte); done; stale.
- Encoding: string, bools (`complete`, `stale`), presence (Web Lock, `lease`, `dl`, parts), window.
- Transitions: `:1393`, `:1396`, `:1463`, `:1467-1471`, `:1478`, `:1484-1487`, `:1489-1505`; stale `:1098`; tab death `:1061-1074`.
- A reload leaves nothing stuck: `active` has no reader, and leftovers are cleaned at `:1065-1073`.

**L3. Index replica across tabs.** `st.idx`, `idxBase`, `idxWrites` `local-copy.js:978`; merge `:350`; `takeMerged` `:985`.
- States per record: clean; mine; deleted here; deleted elsewhere. Per tab: unloaded; loaded; save queued.
- Encoding: presence, JSON snapshot as a generation, window.

**L4. Slot booking, client mirror.** `job.lease`, `job.file`, `job.ver`, `job.renewT` `local-copy.js:1229-1243`; `rec.lease`; `st.slot`; `room.waitT`.
- States: no booking; booked current; retired (server only); no booking needed; lapsed unnoticed; lingering; slot taken with retry timer.
- Encoding: presence, window, string (`job.source`).

| ID | Machine | Where | States | Encoding |
|---|---|---|---|---|
| L5 | Automatic schedulers | `next` `:1516`, `idle` `:1609`, `room` `:2278`, `share` `:1697` | delay, retry, given up, quiet, hard pause, busy | bools, window, presence, counter |
| L6 | Live audio over a copy | `st.live` `:1930` | arming, starting, play requested, sounding, starved, held, blocked, restarting, disarmed | bools, presence, generation, window |
| L7 | Playback source | `st.playing`, `st.served`, `st.watch`, `st.urls` `:780-791` | streaming, decided, served, on screen, ended | presence, window |
| L8 | Copy retention | `rec.watched`, `rec.seen`, `idx.done`, `idx.follow` | kept, watched, grace, due, dropping, gone, lifted, stale, followed, off | presence, signed timestamp, window |
| L9 | Streaming only preference | `userPref` `:682`, `R.streamOnly` | unknown, on, off, local fallback | presence, window |
| L10 | Plan cache | `st.plans`, `planAsk`, `planSeq` `:781`, `:1207` | absent, asking, current, not current, refused | presence, generation, string |
| L11 | Share gate | `share` `:1697` | off, settling, thin, low, falling, mid, tail, retry wait | string, hysteresis, window |
| L12 | Dialog | `LC.dlg`, `confirmDel` `local-copy-dialog.js:23-25` | closed, open, confirm-delete armed | presence, window |

### Overlay

**O1. SyncPlay rejoin.** `state.rj` `chat-overlay.js:969`, `:1102`. The closest thing to an explicit machine on the client: `r.step` is a real field, and `rjStep` is nearly a transition function, though messages also change it directly.
- States: none; socket; check; asking; probe; join; joined; settle. Outcomes: gone, still-in, gave-up, synced, other, left, denied, reload, halt.
- Encoding: string, presence, bools (`r.out`, `r.own`), window (`RJ_*`).
- Transitions: start `:1059`, `:1261`; socket `:1058`; check `:1063`, `:1128`; asking `:1136`; probe `:1147`; join `:1150`, `:1163`; joined `:1186`; settle `:1174`, `:1203-1216`; synced `:1197`, `:1248`; reload `:1159`.
- Known edges are handled: the synthetic pagehide (`:1349`), reload dropping membership (`:1351`, `:1261`), QueueCore ignoring an unchanged queue (`:1208-1213`).
- Reported: `asking` has no watchdog if `fetchGroups` hangs; the probe is one-shot; `tries` and `r.out` survive socket cycles.

**O2. Page group gate.** `state.spGroup`, `spLive`, `spAt` `:1041`; `state.noGroupSince` `:3351`; `SP_KEY`.
- States: unknown; none; group id; unproven after 30 s. Party: off; on; on-in-grace; on-kept-by-rejoin.
- Encoding: presence with a tri-state value, bool, window.

**O3. Drift resync.** `state.spd` `:1280`.
- States: timeline unknown; tracking; due; fired; cooling (120 s); suppressed.
- Encoding: string, bools, presence, window.

| ID | Machine | Where | States | Encoding |
|---|---|---|---|---|
| O4 | Chat WebSocket client | `state.ws`, `backoff`, `authFail` `:961`, `:3129` | no group, connecting, open, joined, retry wait, auth-retrying, refused | presence, string |
| O5 | Two-stage boot | `started`, `partsIn`, `partsDone` `:3656`, `:3676` | not started, parts loading, retrying, rest running, given up | bool, presence, counter |
| O6 | ABR recommendation and lineage | `cur.recommended`, `cur.appliedAtStart`, `wp_abr` `abr-lite.js:193-198` | none, lowered; rung none, standing, applied; start window | presence, bool, window, persisted |
| O7 | ABR switch and hold | `cur.switching`, `cur.hold` | stable, switching, holding | bool, presence, window |
| O8 | Stall and startup trace | `cur.stall`, `trace`, `itemCache` `stall-telemetry.js:279-557` | none, open, open-paused; none, running, unpaused | presence, window |
| O9 | Dock visibility | `state.dockAwake`, `dockHover`, `dockIdleTimer` | gone, awake, held, click-guarded | bools, presence, window, DOM class |
| O10 | Notice stack | `notices` `:1553` | showing, fading, gone | presence, DOM class, timers |
| O11 | Playback narration | `pb` `:1447` | quiet, loading, pause held, seek settling, sync-seek window | bool, timers, window |
| O12 | Subtitle offset | `sub` `:3235` | idle, held, quiet window, typing, send pending | bool, window, presence |
| O13 | Sticker board and cooldown | `state.stickers`, `state.stk` | shown, fading, hidden-counted, removing; free, cooldown | presence, window |
| O14 | Chat open and unread | `state.open`, `unread`, `dividerShown` | closed, open, off in a call | bools, DOM class |

---

## 4. Checked and rejected

**Not state machines:** `room.typing`; `_refused_logged`; `Identity._cache`; `room.suboffsets` LRUs;
`stream_only`; `admin.py`'s `disabled`/`ok` (an auth guard's result); the pure functions `nextTier`, `avWatch`, `stillPick`, `captureTarget`, `rejoinPlan`,
`pick_mode`, `callButtonView`; DTX; speaking detection; `mvol.waiting`; the E-AC3 guard.

**Not hazards:**
- Grace expiry during `join`: `pick_mode` awaits only when `existing` is None.
- `CopyFill.poke` lost wakeup: `ev` is captured before the re-check.
- `id(ws)` reuse: `leave` runs while the socket is still referenced.
- A record stuck `active` after a reload: nothing reads that field.
- SFU to mesh offer loss: the per-socket Outbox puts `call-state` first.
- `startSfu` double start: guarded by `lkGen`.
- `playTimer` and `waitTimer`: cleared or identity-checked.

**Known limit, not dropped:** "the pure resume can't tell a restart from an ended call" could not
happen before the #6 fix. It can now: a member who was away while the call ended, and who returns
alone, starts the new call in pure mode. This is a Tier 3 limit.

**Not covered:** `rnnoise-worklet.js`; jellyfin-web and Jellyfin source; any hazard's behaviour on a
real network.
