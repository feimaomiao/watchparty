---
name: Watch Party
description: A private screening room for watching Jellyfin together, in sync.
colors:
  house-black: '#0b0b0f'
  screen-black: '#101014'
  panel-lift: '#16161c'
  elevated: '#1c1c24'
  elevated-hover: '#24242e'
  raised: '#23232c'
  raised-hover: '#2b2b36'
  marquee-white: '#e9e9ef'
  text-dim: 'rgba(233, 233, 239, .55)'
  text-faint: 'rgba(233, 233, 239, .50)'
  hairline: 'rgba(255, 255, 255, .085)'
  hairline-soft: 'rgba(255, 255, 255, .05)'
  projector-amber: '#ffb454'
  projector-amber-hi: '#ffc373'
  projector-amber-text: '#ffd7a1'
  projector-amber-soft: 'rgba(255, 180, 84, .14)'
  on-air-green: '#6ee7a8'
  tally-red: '#ff4d6d'
typography:
  display:
    fontFamily: 'ui-serif, "New York", "Iowan Old Style", Georgia, serif'
    fontSize: 'clamp(30px, min(6.6vw, 9vh), 92px)'
    fontWeight: 600
    lineHeight: 1
    letterSpacing: '-0.018em'
  headline:
    fontFamily: 'ui-serif, "New York", "Iowan Old Style", Georgia, serif'
    fontSize: 'clamp(30px, 4vw, 44px)'
    fontWeight: 600
    lineHeight: 1.1
    letterSpacing: '-0.01em'
  title:
    fontFamily: 'ui-serif, "New York", "Iowan Old Style", Georgia, serif'
    fontSize: '18px'
    fontWeight: 600
    lineHeight: 1.3
  title-sm:
    fontFamily: 'ui-serif, "New York", "Iowan Old Style", Georgia, serif'
    fontSize: '15.5px'
    fontWeight: 600
    lineHeight: 1.3
  lede:
    fontFamily: 'ui-serif, "New York", "Iowan Old Style", Georgia, serif'
    fontSize: '18px'
    fontWeight: 400
    lineHeight: 1.5
  body:
    fontFamily: 'ui-sans-serif, -apple-system, "SF Pro Text", "Segoe UI Variable Text", "Segoe UI", Roboto, sans-serif'
    fontSize: '14px'
    fontWeight: 400
    lineHeight: 1.4
  chat:
    fontFamily: 'ui-sans-serif, -apple-system, "SF Pro Text", "Segoe UI Variable Text", "Segoe UI", Roboto, sans-serif'
    fontSize: '13.5px'
    fontWeight: 400
    lineHeight: 1.5
  label:
    fontFamily: 'ui-sans-serif, -apple-system, "SF Pro Text", "Segoe UI Variable Text", "Segoe UI", Roboto, sans-serif'
    fontSize: '12px'
    fontWeight: 650
    lineHeight: 1.3
    letterSpacing: '0.07em'
  numeric:
    fontFamily: 'ui-sans-serif, -apple-system, "SF Pro Text", "Segoe UI Variable Text", "Segoe UI", Roboto, sans-serif'
    fontSize: '13px'
    fontWeight: 400
    lineHeight: 1.4
    fontFeature: '"tnum"'
  code:
    fontFamily: 'ui-monospace, monospace'
    fontSize: 'clamp(40px, 7vw, 60px)'
    fontWeight: 600
    lineHeight: 1.2
    letterSpacing: '0.3em'
rounded:
  control: '6px'
  surface: '8px'
  dialog: '10px'
  pill: '999px'
  circle: '50%'
spacing:
  gutter: 'clamp(16px, 5vw, 72px)'
  chat-width: '330px'
  card-gap: '18px'
  card-min: '250px'
components:
  button:
    backgroundColor: '{colors.raised}'
    textColor: '{colors.marquee-white}'
    rounded: '{rounded.control}'
    padding: '4px 9px'
  button-primary:
    backgroundColor: '{colors.projector-amber}'
    textColor: '{colors.screen-black}'
    rounded: '{rounded.control}'
    padding: '4px 9px'
  button-hero:
    backgroundColor: '{colors.projector-amber}'
    textColor: '{colors.screen-black}'
    rounded: '{rounded.surface}'
    padding: '10px 28px 10px 22px'
    height: '44px'
  chip:
    backgroundColor: '{colors.raised}'
    textColor: '{colors.text-dim}'
    rounded: '{rounded.pill}'
    padding: '3px 11px'
  chip-active:
    backgroundColor: '{colors.projector-amber-soft}'
    textColor: '{colors.projector-amber}'
    rounded: '{rounded.pill}'
    padding: '3px 11px'
  input-chat:
    backgroundColor: 'rgba(0, 0, 0, .35)'
    textColor: '{colors.marquee-white}'
    typography: '{typography.chat}'
    rounded: '{rounded.surface}'
    padding: '8px 10px'
  popover:
    backgroundColor: '{colors.elevated}'
    textColor: '{colors.marquee-white}'
    rounded: '{rounded.surface}'
  room-listing-row:
    textColor: '{colors.marquee-white}'
    rounded: '{rounded.surface}'
    padding: 'clamp(9px, 1.5vh, 14px) 12px'
  room-listing-row-current:
    backgroundColor: '{colors.projector-amber-soft}'
    textColor: '{colors.projector-amber}'
    rounded: '{rounded.surface}'
  switch:
    textColor: '{colors.text-dim}'
    rounded: '7px'
    padding: '6px 4px'
  switch-chosen:
    backgroundColor: '{colors.projector-amber-soft}'
    textColor: '{colors.projector-amber}'
  room-card-picture:
    backgroundColor: '{colors.raised}'
    rounded: '{rounded.surface}'
  dock:
    backgroundColor: '{colors.raised}'
    textColor: '{colors.marquee-white}'
    rounded: '{rounded.pill}'
    padding: '5px 6px'
  chat-panel:
    backgroundColor: '{colors.screen-black}'
    textColor: '{colors.marquee-white}'
    typography: '{typography.chat}'
    width: '330px'
  dialog:
    backgroundColor: '{colors.screen-black}'
    textColor: '{colors.marquee-white}'
    rounded: '{rounded.dialog}'
    padding: '16px'
  nav-item-current:
    backgroundColor: '{colors.projector-amber-soft}'
    textColor: '{colors.projector-amber}'
    rounded: '{rounded.surface}'
    padding: '10px 12px'
---

# Design System: Watch Party

<!-- impeccable:design-map -->
Name: Watch Party
Colors: primary: projector-amber #ffb454; secondary: on-air-green #6ee7a8; neutral: house-black #0b0b0f; primary: projector-amber-hi #ffc373; primary: projector-amber-text #ffd7a1 (+13 more in the sidecar)
Fonts: ui-serif (display, headline, title, title-sm, lede); ui-sans-serif (body, chat, label, numeric); ui-monospace (code)
Type sizes: display clamp(30px, min(6.6vw, 9vh), 92px), headline clamp(30px, 4vw, 44px), title 18px, title-sm 15.5px, lede 18px, body 14px, chat 13.5px, label 12px, numeric 13px (+1 more in the frontmatter)
Spacing: gutter clamp(16px, 5vw, 72px), chat-width 330px, card-gap 18px, card-min 250px
Radius: control 6px, surface 8px, dialog 10px, pill 999px, circle 50%
North Star: "The Screening Room"
Rules:
- The Two Bases Rule. Every neutral and amber shade comes from two `r, g, b` values:
- The Dark Over the Picture Rule. Light mode is a second set of values for the same tokens; what lies over
- The One Light Rule. One accent per room, amber by default, and it is the only hue in the chrome.
- The Serif Names Things Rule. The serif is for names (rooms, shows, episodes, people, sections),
- The Float Earns a Shadow Rule. A surface gets a shadow only when it floats over another; panels
Elevation:
- Popover: 0 12px 32px rgba(0, 0, 0, .5)
- Sheet edge: 12px 0 32px rgba(0, 0, 0, .5)
- Floating control: 0 6px 20px rgba(0, 0, 0, .55)
- Floating chat: 0 12px 34px rgba(0, 0, 0, .5)
- Card (the invitation's picks: 0 0 0 1px hairline, 0 10px 26px rgba(0, 0, 0, .35)); on hover or when current the
- Halo: 0 0 0 4px rgba(110, 231, 168, .18)
Don't:
- Don't make it a streaming-service clone: no signature red, no autoplay trailers, no endless
- Don't make it a generic SaaS dashboard: no cards on gray, no blue primary buttons, no
- Don't put an emoji or a symbol character in the chrome; chat emoticons are user content.
- Don't use pure white text (except on Tally Red) or a pure black surface outside a video
- Don't ever put two accents on screen, or use the accent for decoration. (The swatches a color is
- Don't restyle `/admin` into the screening room or bring Jellyfin blue (#00a4dc) into the
- Don't use thicker borders for emphasis; use a 2–3px ring or the 2px left bar.
- Don't let the homepage scroll; it fits one screen.
Do:
- Do use the accent (`--wp-accent`; Projector Amber, #ffb454, by default) for the single next
- Do keep On-Air Green (#6ee7a8) for live / in the call / speaking and Tally Red (#ff4d6d)
- Do derive new shades from `--wp-base-rgb` and `--wp-accent-rgb`, and update both
- (+6 more)
Components (19): Buttons, Chips, Inputs, Navigation, Room listing (signature), Title card (signature), Dock, Call tiles, Button, Primary Button, Hero Action, Icon Button, Jump Chips, Status Pill, Switch, Chat Composer, Chat Messages, Invitation Card, Room Listing
Map: web/room.html
Map: web/help.html
Map: watchparty/pages/admin.html
Full: .impeccable/design-full.md (read a section when you need its detail)
