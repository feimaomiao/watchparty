# Retaking the README screenshots

The five pictures in `docs/screenshots/` come from the real app, not mock-ups. Three people watch
Blender's open movie _Sintel_ together in a room called "Friday film club" on a throwaway Jellyfin.
Each person runs their own headless Chrome, and a stock photo stands in for their camera.

```bash
docs/screenshots/staging/run.sh        # about 6 minutes, after a first download of ~1 GB
git diff --stat docs/screenshots/      # look at the new pictures before committing them
docs/screenshots/staging/run.sh down   # remove the throwaway Jellyfin
```

You need Docker, `ffmpeg`, `curl`, and the dev setup from
[docs/development.md](../../development.md): `uv sync`, `npm install`, and
`npx playwright install chromium`.

Everything goes into `$WP_SHOTS_DIR` (default `~/wp-shots`), and Jellyfin runs in the container
`wp-shots` on `127.0.0.1:18097`. Watchparty runs from this checkout on `127.0.0.1:8799` and starts
with fresh state on every run. Neither clashes with the e2e tests' Jellyfin (18096) or a watchparty
on 8770.

## The scripts

| File | What it does |
| --- | --- |
| [prepare.sh](prepare.sh) | Downloads the films, Sintel's subtitles and the three photos. Lays out the Jellyfin library with its own NFO text, and posters cut from film frames. Turns each photo into a 16:9 fake camera (`.y4m`) and an avatar. |
| [run.sh](run.sh) | Runs `prepare.sh`. Starts Jellyfin (no online metadata) with accounts `sam`, `june` and `theo`, then a local watchparty. Runs `take.ts` and writes the JPGs into `docs/screenshots/`. |
| [take.ts](take.ts) | Plays the evening out with Playwright: sign-in by Quick Connect, profiles, three rooms, the lobby, chat, play with subtitles, the call, waiting for each browser's copy, and reactions. Then it takes the five shots. |

## What each picture shows

| Picture | Staged as |
| --- | --- |
| `lobby.jpg` | Sam and June waiting in Friday film club before pressing play. |
| `watching.jpg` | Sintel at 7:41 with its English subtitles, the three cameras, and the chat with reactions. |
| `downloads.jpg` | Settings, Shows: Sintel and the next Caminandes episodes downloaded in Sam's browser. |
| `call.jpg` | Pure call: June and Theo fill the screen, with Sam's own camera inset. |
| `home.jpg` | Sam back on the homepage while June and Theo keep watching. |

The clocks read about 21:00 whenever you run it, because `take.ts` picks a time zone where it is
evening. Set `WP_SHOTS_TZ` to choose one. Times use the 24-hour clock (`en-GB`).

## Changing it

- **Other people or films**: edit the downloads and crops in `prepare.sh`, then update the credits
  under the pictures in the [README](../../../README.md). Every film must allow reuse with credit
  (for example CC BY). Keep logos, title cards and credit cards out of frame. Crop each photo so it
  shows no laptop or phone, because the people are watching the film.
- **Another moment in the film**: `take.ts` seeks to 456 s and waits for a subtitle containing
  "closer". Change both together.
- **The UI changed and a step fails**: the selectors and `window.__wp*` calls in `take.ts` are the
  same ones the browser tests use. See [docs/architecture.md](../../architecture.md) for the page
  modules.

## Credits

- _Sintel_ © copyright Blender Foundation | www.sintel.org, CC BY 3.0.
- _Caminandes: Llama Drama_ (Caminandes, www.caminandes.com, CC BY 3.0).
- _Caminandes: Gran Dillama_ (Blender Foundation, www.caminandes.org, CC BY 3.0).
- _Caminandes: Llamigos_ (Blender Institute, caminandes.com, CC BY 4.0).
- Photos from [Pexels](https://www.pexels.com/photo/4126695/) (June) and Unsplash
  ([Theo](https://unsplash.com/photos/rxv21vABFVU), [Sam](https://unsplash.com/photos/LSsFXnlAY5Y)).
