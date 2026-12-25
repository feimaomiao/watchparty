// A room's colors (its meta's `theme`: party.py clean_theme): {accent, bg}, what people picked, or none; and the colors
// every shade of the page comes from, which are those made readable.
import { clamp } from '../room/numbers.ts';
import { hexRgb } from '../room/settings.ts';
import { validColor } from '../shared/person.ts';
import type { Theme } from '../shared/protocol.gen.ts';

type Picks = Theme | null | undefined;
type Rgb = readonly [number, number, number];
/** A color to work on (OKLCH): how light it looks, 0..1; how colorful; its hue, in radians. */
interface Lch {
  readonly l: number;
  readonly c: number;
  readonly h: number;
}

/** What a room has until someone picks an accent (party.py ACCENT). */
export const ACCENT = '#ffb454';
/** The suggestions, in the order new rooms take them. */
export const ACCENTS: readonly (readonly [name: string, hex: string])[] = [
  ['Amber', ACCENT],
  ['Blue', '#93b5ff'],
  ['Rose', '#f7a1cf'],
  ['Lemon', '#eedb6c'],
  ['Violet', '#b9a0ff'],
  ['Coral', '#ff9a7d']
];
const THEME_DEFAULT = { accent: '255, 180, 84', base: '16, 16, 20' } as const; // (as in room.css and chat-overlay.css)
const ACCENT_CONTRAST = 7, // the accent on the background, at least (WCAG's ratio)
  ACCENT_L_MAX = 0.93, // lighter than this and it is white, whatever its hue
  ACCENT_L_STEP = 0.01,
  AUTO_L = 0.176, // a background nobody picked: as light as the default's black,
  AUTO_C_SHARE = 0.15, // with this much of the accent's color,
  AUTO_C_MAX = 0.022, // and no more than this
  BG_L_MIN = 0.15, // one that was picked: dark, but not black (raised shades and hairlines are lighter),
  BG_L_MAX = 0.24, // nor so light that text on it fades
  BG_C_MAX = 0.07,
  LIGHT_L = 0.965, // light mode's background, always this light: with this much of the accent's color,
  LIGHT_C_SHARE = 0.12,
  LIGHT_C_MAX = 0.016, // and no more than this;
  LIGHT_BG_C_MAX = 0.035, // or of a picked background's
  LIGHT_CONTRAST = 6, // the accent as text, darkened until it has this much on it
  LIGHT_ACCENT_L_MIN = 0.2,
  GAMUT_C_STEP = 0.004,
  GAMUT_SLACK = 0.0005; // (rounding: a color a screen has may come back this far outside 0..1)

// a channel, 0..255, as light, 0..1; and back
function toLight(channel: number): number {
  const v = channel / 255;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}
function fromLight(light: number): number {
  const x = clamp(light, 0, 1);
  return Math.round(255 * (x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1 / 2.4) - 0.055));
}
const luminance = ([r, g, b]: Rgb): number => 0.2126 * toLight(r) + 0.7152 * toLight(g) + 0.0722 * toLight(b);
function contrast(a: Rgb, b: Rgb): number {
  const x = luminance(a) + 0.05,
    y = luminance(b) + 0.05;
  return Math.max(x, y) / Math.min(x, y);
}
// sRGB <-> OKLCH, with the numbers of its author (bottosson.github.io/posts/oklab)
function toLch(rgb: Rgb): Lch {
  const r = toLight(rgb[0]),
    g = toLight(rgb[1]),
    b = toLight(rgb[2]),
    l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b),
    m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b),
    s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b),
    a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return {
    l: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    c: Math.sqrt(a * a + bb * bb),
    h: Math.atan2(bb, a)
  };
}
function lchLight(L: number, c: number, h: number): Rgb {
  const a = c * Math.cos(h),
    b = c * Math.sin(h),
    l = Math.pow(L + 0.3963377774 * a + 0.2158037573 * b, 3),
    m = Math.pow(L - 0.1055613458 * a - 0.0638541728 * b, 3),
    s = Math.pow(L - 0.0894841775 * a - 1.291485548 * b, 3);
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s
  ];
}
// a color no screen has loses color, never its lightness or its hue
function fromLch(L: number, colorful: number, h: number): Rgb {
  for (let c = colorful; ; c = Math.max(0, c - GAMUT_C_STEP)) {
    const [r, g, b] = lchLight(L, c, h),
      fits = [r, g, b].every(x => x >= -GAMUT_SLACK && x <= 1 + GAMUT_SLACK);
    if (fits || c === 0) return [fromLight(r), fromLight(g), fromLight(b)];
  }
}

/** Two of a page's colors, as "r, g, b". */
interface Two {
  readonly accent: string;
  readonly base: string;
}
export interface ThemeColors extends Two {
  /** For a light page: the accent as text, and the bright one for what is solid (its text is dark). */
  readonly light: Two & { readonly fill: string };
}
/**
 * The colors every shade of the page comes from, once for a dark page and once for a light one. Dark: the background is
 * held dark, or takes a little of the accent's color when nobody picked one; then the accent is made lighter until it
 * stands out on it.
 */
export function themeColors(theme: Picks): ThemeColors {
  const pick = validColor(theme?.accent) || ACCENT,
    bg = validColor(theme?.bg),
    a = toLch(hexRgb(pick)),
    b = bg ? toLch(hexRgb(bg)) : null,
    plain = !bg && pick === ACCENT;
  // (a neutral light page for the default colors, as in the dark)
  return { ...(plain ? THEME_DEFAULT : darkColors(a, b)), light: lightColors(a, b, plain ? 0 : LIGHT_C_SHARE) };
}
function darkColors(a: Lch, b: Lch | null): Two {
  const base = b
    ? fromLch(clamp(b.l, BG_L_MIN, BG_L_MAX), Math.min(b.c, BG_C_MAX), b.h)
    : fromLch(AUTO_L, Math.min(a.c * AUTO_C_SHARE, AUTO_C_MAX), a.h);
  let L = Math.min(ACCENT_L_MAX, a.l),
    accent = fromLch(L, a.c, a.h);
  while (contrast(accent, base) < ACCENT_CONTRAST && L < ACCENT_L_MAX) {
    L += ACCENT_L_STEP;
    accent = fromLch(L, a.c, a.h);
  }
  return { accent: accent.join(', '), base: base.join(', ') };
}
// The background a tint of the same hue; the accent darkened until it reads as text, and `fill`, the dark page's
function lightColors(a: Lch, b: Lch | null, share: number): ThemeColors['light'] {
  const base = fromLch(LIGHT_L, b ? Math.min(b.c, LIGHT_BG_C_MAX) : Math.min(a.c * share, LIGHT_C_MAX), (b ?? a).h);
  let L = a.l,
    accent = fromLch(L, a.c, a.h);
  while (contrast(accent, base) < LIGHT_CONTRAST && L > LIGHT_ACCENT_L_MIN) {
    L -= ACCENT_L_STEP;
    accent = fromLch(L, a.c, a.h);
  }
  return { accent: accent.join(', '), base: base.join(', '), fill: darkColors(a, null).accent };
}
/**
 * ...as the properties set on <html>: both sets, always. The stylesheets pick one (room.css: the dark one, and in light
 * mode the light one, but for the areas that stay dark).
 */
export function themeVars(theme: Picks) {
  const c = themeColors(theme);
  return {
    '--wp-dark-accent-rgb': c.accent,
    '--wp-dark-base-rgb': c.base,
    '--wp-light-accent-rgb': c.light.accent,
    '--wp-light-base-rgb': c.light.base,
    '--wp-light-fill-rgb': c.light.fill
  };
}

export const accentOf = (theme: Picks): string => theme?.accent || ACCENT;
/**
 * `theme` with one of its colors picked ('': none, the default), as party.py clean_theme keeps it: only what differs from
 * the default, and null when nothing does.
 */
export function themeWith(theme: Picks, key: keyof Theme, hex: string): Theme | null {
  const { accent, bg }: Theme = { ...theme, [key]: hex };
  const out: Theme = {};
  if (accent && accent !== ACCENT) out.accent = accent;
  if (bg) out.bg = bg;
  return out.accent || out.bg ? out : null;
}
export const sameTheme = (a: Picks, b: Picks): boolean => a?.accent === b?.accent && a?.bg === b?.bg;

/** What wp_room_theme holds for a theme: those properties (null: the default colors, nothing kept). */
export const keptColors = (theme: Picks): string | null => (theme ? JSON.stringify(themeVars(theme)) : null);

/** A new room's accent: the suggestion the fewest of these rooms have, the first in the list on a tie. */
export function leastUsedAccent(rooms: readonly { readonly theme?: Picks }[] = []): string {
  const used = ACCENTS.map(([, hex]) => rooms.filter(r => accentOf(r.theme) === hex).length);
  return ACCENTS[used.indexOf(Math.min(...used))]?.[1] ?? ACCENT;
}
/** "r, g, b" as #rrggbb. */
export const rgbHex = (rgb: string): string =>
  '#' +
  rgb
    .split(', ')
    .map(n => Number(n).toString(16).padStart(2, '0'))
    .join('');
