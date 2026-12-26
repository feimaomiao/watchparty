// Made by tests/gen_protocol.py from the server's modules. Not edited: change the server's file, then run
//   node tests/toolchain.ts run tests/gen_protocol.py
export const ACCENT = '#ffb454';
export const ADMIN_SESSION_S = 900;
export const CMD_VIA = ['button', 'picture', 'refocus', 'key', 'media'] as const;
export const COPY_SLOT_TTL_S = 90;
export const DUCK_DB = 12;
export const DUCK_DB_MAX = 30;
export const DUCK_DB_MIN = 3;
export const EMOTE_SETS_MAX = 5;
export const EMOTICON_GLYPHS = [
  '❤️',
  '💔',
  '😄',
  '😆',
  '😉',
  '😎',
  '😐',
  '😕',
  '😛',
  '😜',
  '😠',
  '😢',
  '😧',
  '😮',
  '😳',
  '🙁',
  '🙂'
] as const;
export const GIF_FILTER = 'medium';
export const GIF_FILTERS = ['high', 'medium', 'low', 'off'] as const;
export const GIF_MAX = 8388608;
export const GIF_SIDE_MAX = 2048;
export const NICK_MAX = 64;
export const PHOTO_PART_MAX_CHARS = 262144;
export const PLAYER_STATES = ['ok', 'loading', 'click', 'stalled', 'low', 'failed'] as const;
export const PROBE_BAD_TICKET_CODE = 4401;
export const REPLY_EXCERPT_MAX = 120;
export const ROOM_ID_CHARS = 'abcdefghijkmnpqrstuvwxyz23456789';
export const ROOM_ID_LEN = 10;
export const ROOM_ID_PATTERN = '[a-z0-9]{6,32}';
export const SEVENTV_ID_PATTERN = '[0-9A-Za-z]{1,40}';
export const SHOWS_MAX = 30;
export const STICKER_BUDGET = 5;
export const STICKER_RATE_N = 3;
export const STICKER_RATE_WIN_MS = 10000;
export const STICKER_S_MAX = 2;
export const STICKER_S_MIN = 0.5;
export const STICKER_S_STEP = 0.25;
export const SUB_DEFAULTS = {
  font: 'sans',
  size: 100,
  color: '#ffffff',
  bg: '#000000',
  opacity: 0,
  pos: 6
} as const;
export const SUB_FONT_NAMES = ['sans', 'bold', 'wide', 'serif', 'mono'] as const;
export const SUB_RANGES = {
  size: [50, 250],
  opacity: [0, 100],
  pos: [0, 85]
} as const;
