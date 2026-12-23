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

## Overview

**Creative North Star: "The Screening Room"**

A small private cinema after the lights go down. The picture is the only bright thing in the room,
and everything else is the house: layered near-black surfaces, hairline rules where the walls
meet, and one warm projector-amber light that marks the thing you can do next. The interface works
like an usher. It shows you to your seat, tells you plainly when the room is waiting for someone,
and gets out of the way once the film is running.

Before there's a picture, the room borrows Jellyfin's art. The homepage and the room's info view
open like a film's title card: the show's backdrop fills the screen, a scrim darkens it toward the
lower left, and the title sits there large in the serif with one action under it. Once playback
starts, the chrome recedes. The chat, call and dock become quiet panels and pills that can float
over the video, fade when idle and come back on a hover.

It must never become a **streaming-service clone** (signature red, autoplay trailers, endless
carousels, a big brand mark) or a **generic SaaS dashboard** (light cards, blue buttons, stat
tiles, the feel of a work tool). It is a private room for a few people, not a storefront or an
office.

**Scope.** This system covers the homepage, the room page (`web/room.html`, `room.css`), the chat,
call and dock overlay (`chat-overlay.css`), the call's pop-out video tab and the viewers' guide
(`web/help.html`). **`/admin` is the deliberate exception:** its pages copy Jellyfin's own
dashboard (`#101010`, Jellyfin blue `#00a4dc`, in `watchparty/admin.py`) so a Jellyfin
administrator feels at home. Don't restyle `/admin` into the screening room, and don't bring its
blue into the rest.

**Light mode.** The same house with the lights up, for a viewer who asks for it (Settings, Appearance; dark without a
choice). The page around the picture turns light; the picture and all that lies over it stay dark.

**Key Characteristics:**

- Near-black, layered tonally, never pure black except behind video.
- One accent per room, projector amber until someone picks another, for the next action, the current
  place and your own mentions.
- Two signal colors with fixed meanings: on-air green = live, in a call, speaking; tally red =
  unread, alerts, destructive.
- A serif for titles and names of things, a system sans for everything you operate.
- Numbers in tabular figures.
- Material Icons only, never an emoji or symbol character in the chrome.
- Restrained motion that settles in and gets out of the way, always with a reduced-motion path.

## Colors

A house-lights-down palette: cool near-blacks stepping up in small tonal increments, warm
off-white text, and one light: projector amber, or the color a room has picked.

### Primary

- **Projector Amber** (#ffb454, `--wp-accent`): the one accent, and the default of a room's own. It fills the primary action (Join,
  Play, Sign in), marks the current place (the open nav item, the active settings jump chip, the
  chosen option of a Settings switch, the featured room's line in the homepage listing), lights the focus rings at 60% alpha, highlights your own mentions
  and colors links and the Quick Connect code. A call someone else has started turns the chat's
  Call button solid amber: joining it is the next action.
- **Projector Amber Hi** (#ffc373, `--wp-accent-hi`): the accent lifted 22% toward white; today
  only the live Call button's hover. Other amber buttons brighten on hover with
  `filter: brightness(1.08)` instead.
- **Projector Amber Text** (#ffd7a1, `--wp-accent-text`): amber pale enough to read as text on
  dark surfaces; today your own reaction chips under a message.
- **Projector Amber Soft** (rgba(255, 180, 84, .14), `--wp-accent-soft`): the tint behind a
  current item or a mention; always paired with amber text or an amber edge.

### Secondary (signals)

- **On-Air Green** (#6ee7a8, `--wp-live`): someone is here and live. The live dot (with its 18%
  halo), "in the call" lines, a speaking tile's inset ring, the connected status pill.
- **Tally Red** (#ff4d6d, `--wp-alert`): needs your attention. Unread badges, the pulsing ring on
  a chat button with unread messages, the "new messages" bar, the unread divider, Delete.

### Neutral

- **House Black** (#0b0b0f, `--wp-deep`, the page alias `--bg`): the page itself and the deepest
  point of every radial backdrop.
- **Screen Black** (#101014, `--wp-bg`, alias `--panel`): headers, the control bar, side panel,
  Settings sheet, dialogs and the chat panel's foot. The base the rest derives from.
- **Panel Lift** (#16161c, `--wp-bg-2`): the top of the chat panel's gradient and the floor of
  the dock's and chat button's gradients.
- **Elevated** (#1c1c24, `--wp-elev`) and **Elevated Hover** (#24242e, `--wp-elev-2`): menus,
  search results and other popovers, and a row's hover inside them.
- **Raised** (#23232c, `--wp-raised`) and **Raised Hover** (#2b2b36, `--wp-raised-hi`): the face
  of controls (buttons, selects, inputs, chips, the dock).
- **Marquee White** (#e9e9ef, `--wp-text`): all primary text. Warm-neutral; pure white is kept
  for text on Tally Red (badges, the "new messages" bar).
- **Text Dim** (55%, `--wp-dim`) and **Text Faint** (50%, `--wp-faint`): secondary lines, labels
  and timestamps; faint is for placeholders, separators and system lines.
- **Hairline** (8.5% white, `--wp-line`) and **Hairline Soft** (5%, `--wp-line-soft`): every
  border and rule.

Chat names carry each viewer's own chosen color. That is user content, not part of the palette. A light page darkens
them to be read (`.wp-named`); the color itself is never changed.

### Light mode

The page is a tint of the room's color at a lightness of 96.5% (neutral, #f3f3f3, for the default). On it: ink
`rgb(28, 28, 34)`, dim at 72% and faint at 66%; raised faces 5% black, popovers 60% white; hairlines 14% black; the
accent as text #7f5004 by default; On-Air Green #086b3c and Tally Red #b5122f. Shadows show at 30% and the shade behind
a dialog at 55%. The homepage's picture fades into the page, most behind the room list.

### Named Rules

**The Two Bases Rule.** Every neutral and amber shade comes from two `r, g, b` values:
`--wp-base-rgb` (16, 16, 20) and `--wp-accent-rgb` (255, 180, 84). On-Air Green and Tally Red are
standalone values. `chat-overlay.css` derives the shades with `color-mix()` inside `@supports`,
over hex fallbacks. `room.css` carries the same tokens and derives the same shades, because the
homepage doesn't load the overlay. The call's video tab loads only `chat-overlay.css`. A token change
updates both files (`test-room-logic.js` compares them); a new color is derived from the two bases,
not picked by eye. A room's own colors are these two values set on `<html>` (`room-colors.js`), so a
literal copy of either one is a part of the page that stays amber.

**The Dark Over the Picture Rule.** Light mode is a second set of values for the same tokens
(`:root[data-wp-mode="light"]` in `room.css`), never a second set of rules. What lies over the picture (the stage, the
dock, call pictures, the floating chat, stickers, pop-ups) has the class `wp-dark` and keeps the dark ones. A color
written out in a rule would be the same in both, so outside those areas there are none (`test-room-logic.js`).

**The One Light Rule.** One accent per room, amber by default, and it is the only hue in the chrome.
People in a room pick its accent and background; `themeColors` in `room-colors.js` keeps any pick readable
(the accent at least 7:1 on the background; on a light page it is darkened to 6:1 for text, and solid buttons keep
the bright one, `--wp-fill`). The sign-in and the guide stay amber. Green and red are
signals with fixed meanings, never decoration. If something has the accent, it is the next action or
where you are.

## Typography

**Title Font:** the platform serif (`ui-serif, "New York", "Iowan Old Style", Georgia, serif`,
`--wp-serif`). It carries character: room names, show titles, panel and sheet headings, the
viewer's own name.

**Body Font:** the platform sans (`ui-sans-serif, -apple-system, "SF Pro Text", "Segoe UI
Variable Text", "Segoe UI", Roboto, sans-serif`, `--wp-sans`). It is used for everything you
operate or read in passing: controls, chat, settings, lines of detail.

**Mono:** `ui-monospace` only for the Quick Connect code.

The current system uses the platform's own faces and downloads no text font. The one font file is
the icon font. This is how the code works today, not a fixed product rule.

### Hierarchy

- **Display** (600, `clamp(30px, min(6.6vw, 9vh), 92px)`, line-height 1, -0.018em, balanced, at
  most two lines): the homepage hero's room or show title. The room info view's title is the same
  voice at `clamp(34px, 5.4vw, 72px)`/1.02.
- **Headline** (600, `clamp(30px, 4vw, 44px)`/1.1, -0.01em): the sign-in screen's heading. The
  Settings sheet's title (24px) and the guide's h1 (28px) sit just under it.
- **Title** (600, 17–18px/1.3, serif): Settings sections, the rail heading, the side panel's name,
  dialog titles.
- **Title Small** (600, 15–16px/1.2–1.3, serif): the invitation's card names, Settings parts under
  "This browser" (Downloads, Chat, Call, Devices, 16px), the room name in the header, the
  chat panel's title.
- **Lede** (400, 16–22px/1.3–1.5, serif, Marquee White at 86%): the line under a big title (the
  episode name, the hero's invitation, the sign-in explanation). Overviews read at 15.5px/1.6
  sans, clamped to four lines, at most 60ch.
- **Body** (400, 14px/1.4): the page. The chat runs at 13.5px/1.5.
- **Label** (650, 12px/1.3, +0.07em, uppercase, Text Dim): group headings inside Settings and the
  room editor. The status pill uses the same treatment at 11px/+0.04em.
- **Numeric**: counts, times, sizes, percentages and pagers use tabular figures
  (`font-variant-numeric: tabular-nums`) so they don't jitter as they change.

### Named Rules

**The Serif Names Things Rule.** The serif is for names (rooms, shows, episodes, people, sections),
never for controls, numbers or running UI text. If you click it or read a number from it, it's
sans.

## Layout

- **The picture leads.** The homepage is one screen that never scrolls (`100dvh`, overflow
  hidden): the hero fills it, the featured room's words sit at the lower left (`max-width: 46rem`)
  and, with more than one room, the listing of rooms runs down the right in a column of
  `clamp(300px, 31vw, 440px)`. The scrim darkens toward both sides, so the middle of the picture
  stays clear for the art. With one room there is no listing. With no rooms, the invitation's picks
  (Next Up) run along the foot as cards, a page at a time with a pager.
- **Tall or narrow homepage** (`max-aspect-ratio: 1/1` or `max-width: 640px`): a column, the title
  card on top and the listing under it (at most 42dvh). The listing shrinks first, so the title never
  slides under the header. A phone on its side keeps the two columns.
- **Gutter**: `--wp-gut: clamp(16px, 5vw, 72px)` on the homepage; the room info view pads
  `clamp(24px, 7vh, 80px) clamp(16px, 6vw, 88px)`.
- **Room page**: a column of header (6px 12px padding, hairline below), the stage (video, info view)
  and the control bar. The chat panel docks right (or left) at `--wp-w: 330px`, or floats as a
  340px card above the dock.
- **Cards** (the invitation's picks only): 16:9 pictures in a grid of `--wp-per` columns sized from
  `--wp-card-min` (250px) with an 18px gap (`--wp-gap`).
- **Sheets and dialogs**: the side panel is `min(280px, 84vw)`, Settings `min(460px, 100vw)`, both
  from the left edge. The room editor is a centered dialog at `min(640px, 100%)`, max 90vh, with
  a sticky footer so Save is always in reach.
- **Density**: compact. Gaps step 4–6–8–10–12–14–18px; controls pad 4px 9px. No spacing scale is
  tokenized beyond the custom properties above.
- **Breakpoints are height- and aspect-first**, because the homepage fits one screen: `max-height`
  760 / 560 / 520 / 420px, `max-aspect-ratio` 1/1 and 4/5, then `max-width` 700 / 640px.
  Desktop Chrome and Edge are the target; small screens get a working layout, not a separate
  design.

## Elevation & Depth

Depth is mostly tonal: surfaces step up from House Black through Screen Black, Panel Lift,
Elevated and Raised, separated by hairlines. Shadows are reserved for things that float over
something else (popovers, sheets, the dock, the floating chat, cards over the backdrop). They are
heavy, dark and ambient, because they sit over a dark picture.

**Shadow Vocabulary**

- **Popover** (`0 12px 32px rgba(0, 0, 0, .5)`): search results, the Shows menu, editor results.
- **Sheet edge** (`12px 0 32px rgba(0, 0, 0, .5)`; the chat panel `-14px 0 34px rgba(0, 0, 0, .55)`):
  the side panel, Settings and the docked chat, cast away from the edge they slide from.
- **Floating control** (`0 6px 20px rgba(0, 0, 0, .55)`): the dock and the floating chat button.
- **Floating chat** (`0 12px 34px rgba(0, 0, 0, .5)` with `backdrop-filter: blur(12px)`; idle:
  no shadow, `blur(2px)`, translucent).
- **Card** (the invitation's picks: `0 0 0 1px` hairline, `0 10px 26px rgba(0, 0, 0, .35)`); on hover or when current the
  ring becomes 2px amber (55% on hover) and the shadow `0 14px 30px rgba(0, 0, 0, .45)`; on
  keyboard focus a 3px amber ring.
- **Halo** (`0 0 0 4px rgba(110, 231, 168, .18)`): the live dot's glow.

Text over pictures gets a soft `text-shadow: 0 2px 24–28px rgba(0, 0, 0, .45)` and the scrims do
the rest.

**Stacking order** (z-index, highest last): chat panel 2147483000 → notices …001 → dock and chat
button …002 → page pop-ups (`--wp-z-pop`) …050 → side panel scrim and panel …060/…061 → Settings
…062 → room editor dialog …100 → sign-in …200. A new layer slots into this ladder; it doesn't
take the maximum.

### Named Rules

**The Float Earns a Shadow Rule.** A surface gets a shadow only when it floats over another; panels
in the page flow are separated by tone and a hairline.

## Shapes

Gently rounded, never bubbly.

- **Control** (6px): buttons, selects, inputs in the page, the help link, video tiles.
- **Surface** (8px): popovers, the room listing's lines, the invitation's cards and their pictures, nav items, the big call-to-action,
  the chat composer, the settings link rows and fieldsets.
- **Dialog** (10px): the room editor's box.
- **Pill** (999px): the dock, the status pill, the settings jump chips, the live pill on a card,
  the "new messages" bar.
- **Circle** (50%): the floating chat button, pager arrows, avatars and initials, color swatches,
  dots.

Borders are always 1px hairlines; emphasis is a 2–3px ring (`box-shadow: 0 0 0 Npx`) or a 2px
inset bar on the left (a mention), never a thicker border. Behind video, tiles are pure black and
clip their content.

## Components

### Buttons

Quiet by default, amber only for the one thing to do.

- **Button** (`button`): Raised face, Marquee White text, 1px hairline border, 6px radius,
  `4px 9px` padding, inherits the 14px sans. Hover turns the border amber at 50%. Focus: a 2px
  amber outline at 60%, 1px offset. Disabled: 35–60% opacity, default cursor.
- **Primary** (`.wp-primary`): Projector Amber face and border, Screen Black text, 600 weight.
  Hover brightens it 8% (`filter: brightness(1.08)`). One per view.
- **Hero action** (`.wp-primary.wp-hero-go`): the title card's Join / Play, at 44px minimum
  height, 8px radius, `10px 28px 10px 22px` padding, 600 16px sans, a 20px icon before the label.
  Focus offset 3px.
- **Icon button** (`.wp-icon`): a button that is just its icon, `4px 6px` padding. Over a picture
  it becomes translucent (`rgba(16, 16, 20, .62)` face, 14% white border).
- **Quiet over-picture** (`.wp-info-quiet`, the homepage's New room): translucent Screen Black at
  60–62% with a 14–16% white border, for the actions beside the main one on a title card. New room
  stays quiet so Join is the one amber action on the homepage.
- **Text button** (`.wp-info-together`: Voice call, Video call, Chat, Stickers under the room's
  title card): no face and no border at rest, Text Dim, 13.5px, an 18px icon. Hover: Marquee White
  on translucent Screen Black with a faint border. Quieter than the dock it repeats.

### Chips

- **Jump chip** (Settings' jump bar): pill, Raised face, Text Dim, 12.5px, `3px 11px`. Hover:
  Marquee White text, amber border at 50%. Current (`aria-current`): amber text on Amber Soft
  with an amber border at 55%.
- **Status pill** (`.wp-status`): pill, 11px uppercase at +0.04em, Text Dim, a 5px dot before it:
  On-Air Green when connected, Text Faint when not.
- **Switch** (`.wp-lay-seg`, Settings' two- or three-way choices): one hairline box, 7px radius,
  equal segments split by hairlines, Text Dim on 3% white. The chosen one (`aria-checked`): amber
  text, 650 weight, on Amber Soft with a 1px inset amber ring at 55%. Never a solid amber fill:
  that is for the next action, and a sheet holds several switches. Every switch has a label above it.

### Inputs

- **Field** (`input`, `select`): the button's shape and face. Focus: the 2px amber outline.
- **Chat composer** (`.wp-input`): 8px radius, `8px 10px`, 35% black over the panel, 13.5px.
  Focus: no outline, border amber at 55% and the face deepens to 50% black.
- Native checkboxes, radios and ranges take `accent-color: var(--accent)` under
  `color-scheme: var(--wp-scheme)`.

### Navigation

- **Side panel** (`#wp-nav`): from the left edge, Screen Black, hairline right edge, sheet shadow,
  over a 60% scrim; slides in over 0.2s. Items are 15px with a 22px Text Dim icon, 14px gap,
  `10px 12px`, 8px radius; hover lifts to Elevated Hover; the current page is amber on Amber Soft.
  Your name heads it in the serif, ruled off by a hairline; Sign out sits at the foot.
- **Settings sheet** (`#wp-settings`): the same edge and surface, `min(460px, 100vw)`, a serif
  title, a sticky row of jump chips. Three heading levels, the same in every part: serif h3 (You,
  This room, This browser, Server), serif 16px h4 for a part under "This browser" (Downloads, Chat,
  Call, Devices), then groups in small capitals (650 11px, +0.08em, Text Dim: Quality, Where the
  chat sits, Microphone). Downloads adds one level between, "For this room" / "For every room" in
  650 14px sans. Help text sits in a 12.5px Text Dim note under its control. A hint about a checkbox
  is a note indented under it, never a parenthesis in its label.

### Room listing (signature)

The homepage's way in, like the board outside a cinema: a serif "Rooms" heading with its count,
then one line per room between hairlines, with no pictures. The picture is the backdrop behind it.
Each line is a link, one click in: the room's name (600 `clamp(17px, min(1.45vw, 2.5vh), 21px)`
serif, a lock icon when invite-only), and under it one 13px Text Dim line. That line says what is on
or what the room holds, then when it was last used ("WP Show · used 2 h ago", "Nothing on yet ·
used just now"). When people are in it, the line turns On-Air Green ("alice, bob here · watching
…") and a pill at the line's end shows the live dot and their initials in their chat colors. The
featured room's line is Amber Soft with its name in amber; hover is 6% white. Pointing at a line
(the mouse, or ↑ ↓ Home End) features that room in the hero. The list scrolls inside itself, with a
14px fade at its foot.

### Title card (signature)

The hero and the room info view: the backdrop fills the stage at `center 28% / cover`, under a
layered scrim (darkest at the lower left, a fade at the top), with the logo or the title in the
serif display, the episode in the serif lede, Text Dim facts in tabular figures, a clamped
overview and one hero action. On the homepage the lede is what's on ("Left off at …", the room's
shows), then who's here in sans: the live dot and their initials in green, or "No one here · last
used 2 h ago". Join reads "Join them" when someone else is in. In the room, who's here closes the
action row in every state: their initials (26px, in their chat colors), then the words, Text Dim
until someone else is in and then On-Air Green. A show the room has finished offers "Choose an
episode" (Edit room) as its action, never a dead end. The art settles in on first draw (opacity plus a 1.04 → 1 scale over
2.2s) and the words rise 14px after it.

### Chat panel and messages

A 330px column docked to one edge: a gradient from Panel Lift to Screen Black, a hairline edge and
the sheet shadow. Its header has the serif title and the status pill. Messages are 13.5px/1.5 with
the author in 650 weight and their color, a faint tabular timestamp and a 3% white hover. A
follow-up from the same author drops the name and keeps the time in the gutter, shown on hover.
**A mention** gets Amber Soft behind it and a 2px amber bar on its left. System lines are faint
11px text between two soft hairlines. Unread is a Tally Red divider and a red pill bar. New lines
come in with `wp-in` (0.16s, from 3px below).

Floating, the chat is a 340px card with a 12px radius, blurred and mostly opaque while you use it,
fading to translucent with a light blur when idle.

### Dock

The always-on-screen pill of controls (chat, call, settings): one row, never wrapping, a gradient
from Raised to Panel Lift, a hairline border and the floating control shadow, 12.5px. Drag it
anywhere. It fades away when idle and keeps its size. Its open state (the chat button with the
chat open) is amber text and border on Amber Soft.

### Call tiles

Black 16:9 tiles with a 6px radius (4px in speaker view, none in the video box). A speaking tile
gets an inset On-Air Green ring (2px, 3px on the main stage).

## Do's and Don'ts

### Do:

- **Do** use the accent (`--wp-accent`; Projector Amber, #ffb454, by default) for the single next
  action in a view and for "you are here"; everything else stays neutral.
- **Do** keep On-Air Green (#6ee7a8) for live / in the call / speaking and Tally Red (#ff4d6d)
  for unread, alerts and destructive actions, and nothing else.
- **Do** derive new shades from `--wp-base-rgb` and `--wp-accent-rgb`, and update both
  `room.css` and `chat-overlay.css` when a token changes.
- **Do** set names in the serif and everything you operate in the sans; set every changing number
  in tabular figures.
- **Do** use Material Icons for every icon: `.material-icons` on the room page and homepage,
  `data-wp-icon` / `data-wp-icon-after` in the overlay and the call tab (the same vendored
  `material-icons.woff2`).
- **Do** let a picture lead when there is one: backdrop, scrim toward the lower left, title in the
  serif, one action.
- **Do** give every motion a `prefers-reduced-motion` path, and animate transform and opacity.
- **Do** give a floating surface a shadow and an in-flow panel only a hairline.
- **Do** slot new layers into the existing z-index ladder.

### Don't:

- **Don't** make it a streaming-service clone: no signature red, no autoplay trailers, no endless
  carousels, no big brand mark.
- **Don't** make it a generic SaaS dashboard: no cards on gray, no blue primary buttons, no
  stat tiles. Light mode is this same design, not another one.
- **Don't** put an emoji or a symbol character in the chrome; chat emoticons are user content.
- **Don't** use pure white text (except on Tally Red) or a pure black surface outside a video
  tile; use Marquee White (#e9e9ef) and House Black (#0b0b0f).
- **Don't** ever put two accents on screen, or use the accent for decoration. (The swatches a color is
  picked from are the one exception.)
- **Don't** restyle `/admin` into the screening room or bring Jellyfin blue (#00a4dc) into the
  rest; `/admin` copies Jellyfin on purpose.
- **Don't** use thicker borders for emphasis; use a 2–3px ring or the 2px left bar.
- **Don't** let the homepage scroll; it fits one screen.
