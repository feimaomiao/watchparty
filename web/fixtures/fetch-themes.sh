#!/bin/bash
# Fetches the theme stylesheets render-test-theme.html runs the overlay against: Jellyfin's six
# built-in themes (from a running server — they ship inside jellyfin-web, not as standalone files)
# and a few community themes from their CDNs. Kept out of git and the image: third-party files.
# Usage: JELLYFIN_URL=http://host:8096 web/fixtures/fetch-themes.sh
set -eu
cd "$(dirname "$0")"
mkdir -p themes
JF=${JELLYFIN_URL:-http://localhost:8096}
for t in dark light appletv blueradiance purplehaze wmc; do
  curl -fsS --max-time 20 -o "themes/$t.css" "$JF/web/themes/$t/theme.css"
done
curl -fsS --max-time 20 -o themes/finimalism.css https://cdn.jsdelivr.net/gh/tedhinklater/finimalism@main/Finimalism11.css
curl -fsS --max-time 20 -o themes/elegantfin.css https://cdn.jsdelivr.net/gh/lscambo13/ElegantFin@main/Theme/ElegantFin-jellyfin-theme-build-latest-minified.css
curl -fsS --max-time 20 -o themes/jellyskin.css https://cdn.jsdelivr.net/npm/jellyskin@latest/dist/main.css
curl -fsS --max-time 20 -o themes/ultrachromic.css https://cdn.jsdelivr.net/gh/CTalvio/Ultrachromic/base.css
echo "fetched $(ls themes | wc -l | tr -d ' ') theme stylesheets into $(pwd)/themes"
