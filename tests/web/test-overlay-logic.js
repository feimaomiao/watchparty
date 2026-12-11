const assert = require('assert');
const { pickGroupId } = require('../../web/chat-overlay.js');

// finds the group whose Participants include the current user
const groups = [
  { GroupId: 'g1', Participants: ['Bob', 'Carol'] },
  { GroupId: 'g2', Participants: ['Alice', 'Dave'] }
];
assert.strictEqual(pickGroupId(groups, 'Alice'), 'g2');
assert.strictEqual(pickGroupId(groups, 'Bob'), 'g1');
// not in any group → null
assert.strictEqual(pickGroupId(groups, 'Zoe'), null);
// empty / malformed input → null (never throws)
assert.strictEqual(pickGroupId([], 'Alice'), null);
assert.strictEqual(pickGroupId(null, 'Alice'), null);
const { newMsgLabel } = require('../../web/chat-overlay.js');
assert.strictEqual(newMsgLabel(1), '1 new message'); // (its arrow is an icon after the text)
assert.strictEqual(newMsgLabel(3), '3 new messages');
const { reactionView } = require('../../web/chat-overlay.js');
assert.deepStrictEqual(reactionView(['Alice', 'Bob'], 'Alice'), { count: 2, mine: true });
assert.deepStrictEqual(reactionView(['Bob'], 'Alice'), { count: 1, mine: false });
assert.deepStrictEqual(reactionView([], 'Alice'), { count: 0, mine: false });
assert.deepStrictEqual(reactionView(null, 'Alice'), { count: 0, mine: false });
const { tokenizeEmotes } = require('../../web/chat-overlay.js');
const emap = {
  KEKW: {
    url: 'https://cdn.7tv.app/emote/x/1x.webp',
    srcset: 'https://cdn.7tv.app/emote/x/1x.webp 1x, https://cdn.7tv.app/emote/x/2x.webp 2x',
    zw: false
  }
};
assert.deepStrictEqual(tokenizeEmotes('lol KEKW yes', emap), [
  { type: 'text', value: 'lol' },
  { type: 'text', value: ' ' },
  {
    type: 'emote',
    name: 'KEKW',
    url: 'https://cdn.7tv.app/emote/x/1x.webp',
    srcset: 'https://cdn.7tv.app/emote/x/1x.webp 1x, https://cdn.7tv.app/emote/x/2x.webp 2x',
    zw: false
  },
  { type: 'text', value: ' ' },
  { type: 'text', value: 'yes' }
]);
assert.deepStrictEqual(tokenizeEmotes('hi', {}), [{ type: 'text', value: 'hi' }]);
assert.deepStrictEqual(tokenizeEmotes(null, emap), [{ type: 'text', value: '' }]);
const { filterEmotes } = require('../../web/chat-overlay.js');
const _em = {
  RainTime: { url: 'u1', srcset: 'u1 1x, u1@2x 2x', zw: true },
  KEKW: { url: 'u2', srcset: 'u2 1x, u2@2x 2x', zw: false },
  kek: { url: 'u3', srcset: 'u3 1x, u3@2x 2x', zw: false }
};
assert.deepStrictEqual(filterEmotes(_em, 'kek'), [
  { name: 'KEKW', url: 'u2', srcset: 'u2 1x, u2@2x 2x' },
  { name: 'kek', url: 'u3', srcset: 'u3 1x, u3@2x 2x' }
]);
assert.strictEqual(filterEmotes(_em, '').length, 3);
assert.deepStrictEqual(filterEmotes(null, 'x'), []);
const { deriveWsUrl } = require('../../web/chat-overlay.js');
assert.strictEqual(deriveWsUrl('https://h.example/watchparty'), 'wss://h.example/watchparty/ws');
assert.strictEqual(deriveWsUrl('http://127.0.0.1:8770'), 'ws://127.0.0.1:8770/ws');
assert.strictEqual(deriveWsUrl('https://h.example/watchparty/'), 'wss://h.example/watchparty/ws'); // trailing slash
const { currentWord, emoteSuggestions } = require('../../web/chat-overlay.js');
assert.deepStrictEqual(currentWord('lol meo', 7), { word: 'meo', start: 4, end: 7 });
assert.deepStrictEqual(currentWord('hi ', 3), { word: '', start: 3, end: 3 }); // after a space
assert.deepStrictEqual(currentWord('meow', 2), { word: 'me', start: 0, end: 2 }); // caret mid-word
const _ac = {
  meow: { url: 'u1', srcset: 'u1 1x', zw: false },
  meowww: { url: 'u2', srcset: 'u2 1x', zw: false },
  creamy: { url: 'u3', srcset: 'u3 1x', zw: false }
};
assert.deepStrictEqual(
  emoteSuggestions(_ac, 'me', 8).map(function (s) {
    return s.name;
  }),
  ['meow', 'meowww']
); // prefix first
assert.deepStrictEqual(
  emoteSuggestions(_ac, 'eam', 8).map(function (s) {
    return s.name;
  }),
  ['creamy']
); // substring
assert.deepStrictEqual(
  emoteSuggestions(_ac, 'me', 1).map(function (s) {
    return s.name;
  }),
  ['meow']
); // limit
assert.deepStrictEqual(emoteSuggestions(_ac, '', 8), []);
assert.deepStrictEqual(emoteSuggestions(null, 'x', 8), []);
assert.deepStrictEqual(emoteSuggestions(_ac, 'meow', 8)[0], { name: 'meow', url: 'u1', srcset: 'u1 1x' }); // carries srcset through
const { formatPlaybackPos } = require('../../web/chat-overlay.js');
assert.strictEqual(formatPlaybackPos(755), '12:35'); // under an hour -> M:SS
assert.strictEqual(formatPlaybackPos(3755), '1:02:35'); // over an hour -> H:MM:SS
assert.strictEqual(formatPlaybackPos(5), '0:05');
assert.strictEqual(formatPlaybackPos(0), '0:00');
assert.strictEqual(formatPlaybackPos(12.7), '0:12'); // floors fractional seconds
assert.strictEqual(formatPlaybackPos(null), null);
assert.strictEqual(formatPlaybackPos(undefined), null);
assert.strictEqual(formatPlaybackPos(-5), null);
assert.strictEqual(formatPlaybackPos(NaN), null);
assert.strictEqual(formatPlaybackPos(Infinity), null);
const { parseCommand, displayName } = require('../../web/chat-overlay.js');
assert.deepStrictEqual(parseCommand('/nickname Foo'), { cmd: 'nick', arg: 'Foo' });
assert.deepStrictEqual(parseCommand('/nick Bar Baz'), { cmd: 'nick', arg: 'Bar Baz' }); // arg keeps inner spaces
assert.deepStrictEqual(parseCommand('/NICK x'), { cmd: 'nick', arg: 'x' }); // case-insensitive
assert.deepStrictEqual(parseCommand('/nickname'), { cmd: 'nick', arg: '' }); // bare -> reset
assert.deepStrictEqual(parseCommand('/nick   '), { cmd: 'nick', arg: '' }); // trailing ws trimmed
assert.strictEqual(parseCommand('/nicknameabc'), null); // must be a whole token
assert.strictEqual(parseCommand('hello /nick'), null); // not at start
assert.strictEqual(parseCommand('/me waves'), null); // unknown command
assert.strictEqual(parseCommand('just text'), null);
assert.strictEqual(parseCommand(''), null);
assert.strictEqual(parseCommand(null), null);
// ---- /help command ----
assert.deepStrictEqual(parseCommand('/help'), { cmd: 'help', arg: '' });
assert.deepStrictEqual(parseCommand('/HELP'), { cmd: 'help', arg: '' });
assert.deepStrictEqual(parseCommand('/help please'), { cmd: 'help', arg: '' }); // any trailing text ignored
assert.strictEqual(parseCommand('/helping'), null); // must be a whole token
assert.strictEqual(parseCommand('/shrug'), null); // unknown slash command still passes through as null
assert.strictEqual(displayName('Bob', 'alice'), 'Bob');
assert.strictEqual(displayName('', 'alice'), 'alice');
assert.strictEqual(displayName('   ', 'alice'), 'alice'); // whitespace nick -> fall back
assert.strictEqual(displayName(null, 'alice'), 'alice');
assert.strictEqual(displayName('Bob', ''), 'Bob');
// ---- /color command + color helpers ----
const { parseColor, validColor } = require('../../web/chat-overlay.js');
assert.deepStrictEqual(parseCommand('/color #f0a'), { cmd: 'color', arg: '#f0a' });
assert.deepStrictEqual(parseCommand('/colour red'), { cmd: 'color', arg: 'red' }); // British spelling
assert.deepStrictEqual(parseCommand('/color'), { cmd: 'color', arg: '' }); // bare -> reset
assert.deepStrictEqual(parseCommand('/COLOR Blue'), { cmd: 'color', arg: 'Blue' }); // case-insensitive cmd
assert.strictEqual(parseCommand('/colorblind'), null); // must be a whole token
assert.deepStrictEqual(parseCommand('/nickname Foo'), { cmd: 'nick', arg: 'Foo' }); // nick still works
assert.strictEqual(parseColor('#f0a'), '#ff00aa'); // 3-digit expands
assert.strictEqual(parseColor('#FF00AA'), '#ff00aa'); // case-normalized
assert.strictEqual(parseColor('ff00aa'), '#ff00aa'); // bare hex (no #)
assert.strictEqual(parseColor('red'), '#ff4d4d'); // named -> hex
assert.strictEqual(parseColor('  Teal '), '#1abc9c'); // trimmed + case-insensitive name
assert.strictEqual(parseColor(''), null);
assert.strictEqual(parseColor('notacolor'), null);
assert.strictEqual(parseColor('#12'), null); // wrong length
assert.strictEqual(parseColor(null), null);
assert.strictEqual(validColor('#ff00aa'), '#ff00aa');
assert.strictEqual(validColor('#FF00AA'), '#FF00AA'); // passes (case-insensitive match), returned as-is
assert.strictEqual(validColor('#fff'), ''); // 3-digit not allowed at render time
assert.strictEqual(validColor('red'), '');
assert.strictEqual(validColor(''), '');
assert.strictEqual(validColor(null), '');
// ---- Settings > You: the swatches, and a name as the server will keep it ----
const { colorSwatches, cleanNick, isAdminUser } = require('../../web/chat-overlay.js');
assert.strictEqual(colorSwatches().length, 15); // gray and grey are one color: offered once
assert.deepStrictEqual(colorSwatches()[0], { name: 'red', hex: '#ff4d4d' });
assert.ok(colorSwatches().every(c => parseColor(c.name) === c.hex)); // each is a name /color takes
assert.strictEqual(cleanNick('  Al\nly\t '), 'Ally'); // control characters out, trimmed
assert.strictEqual(cleanNick('x'.repeat(100)), 'x'.repeat(64));
assert.strictEqual(cleanNick('a'.repeat(63) + '\u{1f600}\u{1f600}'), 'a'.repeat(63) + '\u{1f600}'); // never half an emoji
assert.strictEqual(cleanNick(null), '');
// ---- Settings > Server: the way to /admin, for a Jellyfin administrator only ----
assert.strictEqual(isAdminUser({ Name: 'root', Policy: { IsAdministrator: true } }), true);
assert.strictEqual(isAdminUser({ Name: 'alice', Policy: { IsAdministrator: false } }), false);
assert.strictEqual(isAdminUser({ Name: 'alice', Policy: { IsAdministrator: 'true' } }), false); // Jellyfin's own true only
assert.strictEqual(isAdminUser({ Name: 'alice' }), false); // (no policy in hand: not known to be one)
assert.strictEqual(isAdminUser(null), false);

// ---- formatEpisode ----
const { formatEpisode } = require('../../web/chat-overlay.js');
assert.strictEqual(formatEpisode({ season: 1, episode: 5, title: 'The Reveal' }), 'S01E05 · The Reveal');
assert.strictEqual(formatEpisode({ season: 1, episode: 5 }), 'S01E05');
assert.strictEqual(formatEpisode({ season: 12, episode: 134, title: 'X' }), 'S12E134 · X');
assert.strictEqual(formatEpisode({ title: 'A Movie' }), 'A Movie'); // no S/E -> title only
assert.strictEqual(formatEpisode({ season: 1, episode: 5, title: '' }), 'S01E05');
assert.strictEqual(formatEpisode({}), '');
assert.strictEqual(formatEpisode(null), '');
assert.strictEqual(formatEpisode({ season: null, episode: 5, title: 'T' }), 'T'); // partial S/E -> title only

// ---- typingLabel ----
const { typingLabel } = require('../../web/chat-overlay.js');
assert.strictEqual(typingLabel([]), '');
assert.strictEqual(typingLabel(['Ann']), 'Ann is typing…');
assert.strictEqual(typingLabel(['Ann', 'Bo']), 'Ann and Bo are typing…');
assert.strictEqual(typingLabel(['Ann', 'Bo', 'Cy']), 'Several people are typing…');
assert.strictEqual(typingLabel(['Ann', '', 'Cy']), 'Ann and Cy are typing…'); // blanks filtered
assert.strictEqual(typingLabel(null), '');
// ---- groupEmoteStacks ----
const { groupEmoteStacks } = require('../../web/chat-overlay.js');
function E(name, zw) {
  return { type: 'emote', name: name, url: name + 'U', srcset: name + 'S', zw: !!zw };
}
function W() {
  return { type: 'text', value: ' ' };
}
function T(v) {
  return { type: 'text', value: v };
}
function EM(name, ch, label) {
  return { type: 'emoji', name: name, char: ch, label: label };
}
// base + one zero-width overlay (space between is absorbed)
assert.deepStrictEqual(groupEmoteStacks([E('Dance'), W(), E('RainTime', true)]), [
  {
    type: 'stack',
    base: { name: 'Dance', url: 'DanceU', srcset: 'DanceS' },
    overlays: [{ name: 'RainTime', url: 'RainTimeU', srcset: 'RainTimeS' }]
  }
]);
// base + two stacked overlays
assert.deepStrictEqual(groupEmoteStacks([E('Dance'), W(), E('RainTime', true), W(), E('SteerR', true)]), [
  {
    type: 'stack',
    base: { name: 'Dance', url: 'DanceU', srcset: 'DanceS' },
    overlays: [
      { name: 'RainTime', url: 'RainTimeU', srcset: 'RainTimeS' },
      { name: 'SteerR', url: 'SteerRU', srcset: 'SteerRS' }
    ]
  }
]);
// orphan zero-width (leading) -> becomes its own inline base
assert.deepStrictEqual(groupEmoteStacks([E('RainTime', true)]), [
  { type: 'stack', base: { name: 'RainTime', url: 'RainTimeU', srcset: 'RainTimeS' }, overlays: [] }
]);
// zero-width after text -> text does not stack; zw becomes its own base
assert.deepStrictEqual(groupEmoteStacks([T('hi'), W(), E('RainTime', true)]), [
  { type: 'text', value: 'hi' },
  { type: 'text', value: ' ' },
  { type: 'stack', base: { name: 'RainTime', url: 'RainTimeU', srcset: 'RainTimeS' }, overlays: [] }
]);
// two non-zero-width emotes -> NOT stacked; whitespace preserved
assert.deepStrictEqual(groupEmoteStacks([E('Dance'), W(), E('Wow')]), [
  { type: 'stack', base: { name: 'Dance', url: 'DanceU', srcset: 'DanceS' }, overlays: [] },
  { type: 'text', value: ' ' },
  { type: 'stack', base: { name: 'Wow', url: 'WowU', srcset: 'WowS' }, overlays: [] }
]);
// trailing text after a stack closes it
assert.deepStrictEqual(groupEmoteStacks([E('Dance'), W(), E('RainTime', true), W(), T('cool')]), [
  {
    type: 'stack',
    base: { name: 'Dance', url: 'DanceU', srcset: 'DanceS' },
    overlays: [{ name: 'RainTime', url: 'RainTimeU', srcset: 'RainTimeS' }]
  },
  { type: 'text', value: ' ' },
  { type: 'text', value: 'cool' }
]);
// empty / whitespace-only input
assert.deepStrictEqual(groupEmoteStacks([{ type: 'text', value: '' }]), [{ type: 'text', value: '' }]);
assert.deepStrictEqual(groupEmoteStacks([]), []);
assert.deepStrictEqual(groupEmoteStacks(null), []); // non-array input -> []
assert.deepStrictEqual(groupEmoteStacks(undefined), []);
assert.deepStrictEqual(groupEmoteStacks('x'), []);

// ---- playbackEventLine ----
const { playbackEventLine } = require('../../web/chat-overlay.js');
assert.strictEqual(playbackEventLine('pause', 65, 2000, { hookedAt: 0 }), '— paused at 1:05 —');
assert.strictEqual(playbackEventLine('play', 10, 5000, { hookedAt: 0 }), '— resumed at 0:10 —');
assert.strictEqual(playbackEventLine('seeked', 65, 2000, { hookedAt: 0 }), '— jumped to 1:05 —');
// suppressed: within 1500ms of hooking (autoplay/setup churn)
assert.strictEqual(playbackEventLine('pause', 65, 1000, { hookedAt: 0 }), null);
assert.strictEqual(playbackEventLine('play', 65, 1499, { hookedAt: 0 }), null);
assert.strictEqual(playbackEventLine('pause', 65, 1500, { hookedAt: 0 }), '— paused at 1:05 —'); // exactly at boundary is allowed
// suppressed: a seek landing within 300ms after a pause/play line (sync correction)
assert.strictEqual(
  playbackEventLine('seeked', 65, 2000, { hookedAt: 0, lastAnnounceKind: 'pause', lastAnnounceAt: 1900 }),
  null
);
assert.strictEqual(
  playbackEventLine('seeked', 65, 2199, { hookedAt: 0, lastAnnounceKind: 'play', lastAnnounceAt: 1900 }),
  null
);
assert.strictEqual(
  playbackEventLine('seeked', 65, 2200, { hookedAt: 0, lastAnnounceKind: 'play', lastAnnounceAt: 1900 }),
  '— jumped to 1:05 —'
);
// a pause/play line itself is never suppressed by the seek-combo rule
assert.strictEqual(
  playbackEventLine('pause', 65, 1950, { hookedAt: 0, lastAnnounceKind: 'play', lastAnnounceAt: 1900 }),
  '— paused at 1:05 —'
);
// missing/invalid position -> no line
assert.strictEqual(playbackEventLine('pause', null, 5000, { hookedAt: 0 }), null);
assert.strictEqual(playbackEventLine('pause', NaN, 5000, { hookedAt: 0 }), null);
// no lastState (defensive) -> treated as never-hooked, still works
assert.strictEqual(playbackEventLine('play', 5, 5000, null), '— resumed at 0:05 —');

// ---- emoteChangeLines ----
const { emoteChangeLines } = require('../../web/chat-overlay.js');
const _m = function (names) {
  const o = {};
  names.forEach(function (n) {
    o[n] = { url: 'u', srcset: 'u 1x', zw: false };
  });
  return o;
};
assert.deepStrictEqual(emoteChangeLines(_m(['A']), _m(['A'])), []); // no change
assert.deepStrictEqual(emoteChangeLines(_m(['A']), _m(['A', 'B'])), ['— emotes added: B —']);
assert.deepStrictEqual(emoteChangeLines(_m(['A', 'B']), _m(['A'])), ['— emotes removed: B —']);
assert.deepStrictEqual(emoteChangeLines(_m(['A', 'B']), _m(['A', 'C'])), [
  '— emotes added: C —',
  '— emotes removed: B —'
]); // added first
assert.deepStrictEqual(emoteChangeLines({}, _m(['B', 'A'])), ['— emotes added: A, B —']); // sorted
assert.deepStrictEqual(emoteChangeLines(_m(['A']), {}), ['— emotes removed: A —']);
// cap: 6 shown, remainder counted, each side capped independently
assert.deepStrictEqual(emoteChangeLines({}, _m(['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8'])), [
  '— emotes added: a1, a2, a3, a4, a5, a6 (+2 more) —'
]);
assert.deepStrictEqual(emoteChangeLines(_m(['b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'b7']), {}), [
  '— emotes removed: b1, b2, b3, b4, b5, b6 (+1 more) —'
]);
assert.deepStrictEqual(emoteChangeLines({}, _m(['x1', 'x2', 'x3']), 2), ['— emotes added: x1, x2 (+1 more) —']); // explicit cap
// prototype-named emotes must not produce phantom diffs
assert.deepStrictEqual(emoteChangeLines(_m(['toString']), _m(['toString'])), []);
assert.deepStrictEqual(emoteChangeLines({}, _m(['toString'])), ['— emotes added: toString —']);
// null-safety
assert.deepStrictEqual(emoteChangeLines(null, null), []);
assert.deepStrictEqual(emoteChangeLines(null, _m(['A'])), ['— emotes added: A —']);

// ---- planPlaybackLine (clutter coalescing) ----
const { planPlaybackLine } = require('../../web/chat-overlay.js');
// nothing printed yet -> append
assert.deepStrictEqual(planPlaybackLine('seeked', 1000, null), { op: 'append' });
assert.deepStrictEqual(planPlaybackLine('seeked', 1000, { kind: null, at: null }), { op: 'append' });
// same kind, inside the window -> fold into the row that's already there
assert.deepStrictEqual(planPlaybackLine('seeked', 5000, { kind: 'seeked', at: 1000 }), { op: 'replace' });
// same kind but stale -> a genuinely separate event, new row
assert.deepStrictEqual(planPlaybackLine('seeked', 14000, { kind: 'seeked', at: 1000 }), { op: 'append' });
assert.deepStrictEqual(planPlaybackLine('seeked', 13000, { kind: 'seeked', at: 1000 }), { op: 'append' }); // boundary
assert.deepStrictEqual(planPlaybackLine('seeked', 12999, { kind: 'seeked', at: 1000 }), { op: 'replace' });
// different kind -> never overwrites
assert.deepStrictEqual(planPlaybackLine('pause', 1500, { kind: 'seeked', at: 1000 }), { op: 'append' });
assert.deepStrictEqual(planPlaybackLine('play', 1500, { kind: 'pause', at: 1000 }), { op: 'append' });
// explicit window
assert.deepStrictEqual(planPlaybackLine('pause', 3000, { kind: 'pause', at: 1000 }, 1000), { op: 'append' });
assert.deepStrictEqual(planPlaybackLine('pause', 1500, { kind: 'pause', at: 1000 }, 1000), { op: 'replace' });

// ---- mentionsMe / mentionToken ----
const { mentionsMe, mentionToken } = require('../../web/chat-overlay.js');
assert.strictEqual(mentionsMe('hey Alice look', ['Alice']), true);
assert.strictEqual(mentionsMe('hey @alice look', ['Alice']), true); // case-insensitive + @
assert.strictEqual(mentionsMe('Alice: hi', ['Alice']), true);
assert.strictEqual(mentionsMe('Alice', ['Alice']), true); // whole message
assert.strictEqual(mentionsMe('malice in wonderland', ['Alice']), false); // substring, not a word
assert.strictEqual(mentionsMe('Alicerules', ['Alice']), false);
assert.strictEqual(mentionsMe('hi bob', ['Alice', 'Bob']), true); // any of my names
assert.strictEqual(mentionsMe('nobody home', ['Alice']), false);
assert.strictEqual(mentionsMe('hi Big Bob', ['Big Bob']), true); // multi-word nickname
assert.strictEqual(mentionsMe('anything', []), false);
assert.strictEqual(mentionsMe('anything', null), false);
assert.strictEqual(mentionsMe(null, ['Alice']), false);
assert.strictEqual(mentionsMe('a.b matched?', ['a.b']), true); // regex metachars are literal
assert.strictEqual(mentionsMe('axb', ['a.b']), false); // ...and never a wildcard
assert.strictEqual(mentionToken('@Alice', ['Alice']), true);
assert.strictEqual(mentionToken('Alice:', ['Alice']), true);
assert.strictEqual(mentionToken('alice', ['Alice']), true);
assert.strictEqual(mentionToken('malice', ['Alice']), false);
assert.strictEqual(mentionToken('@', ['Alice']), false);
assert.strictEqual(mentionToken('', ['Alice']), false);
assert.strictEqual(mentionToken('Alice', []), false);

// ---- shouldGroupMessage ----
const { shouldGroupMessage } = require('../../web/chat-overlay.js');
const _p = { user: 'alice', name: 'Alice', ts: 1000 };
assert.strictEqual(shouldGroupMessage(_p, { user: 'alice', name: 'Alice', ts: 1010 }, 300), true);
assert.strictEqual(shouldGroupMessage(_p, { user: 'alice', name: 'Alice', ts: 1300 }, 300), true); // boundary
assert.strictEqual(shouldGroupMessage(_p, { user: 'alice', name: 'Alice', ts: 1301 }, 300), false); // too far apart
assert.strictEqual(shouldGroupMessage(_p, { user: 'bob', name: 'Bob', ts: 1010 }, 300), false); // other author
assert.strictEqual(shouldGroupMessage(_p, { user: 'alice', name: 'Ally', ts: 1010 }, 300), false); // renamed mid-run
assert.strictEqual(shouldGroupMessage(_p, { user: 'alice', name: 'Alice', ts: 900 }, 300), false); // out of order
assert.strictEqual(shouldGroupMessage(null, { user: 'alice', name: 'Alice', ts: 1010 }, 300), false);
assert.strictEqual(shouldGroupMessage(_p, null, 300), false);
assert.strictEqual(shouldGroupMessage({ user: '', name: '', ts: 1000 }, { user: '', name: '', ts: 1010 }, 300), false);

// ---- splitLink ----
const { splitLink } = require('../../web/chat-overlay.js');
assert.deepStrictEqual(splitLink('https://ex.com/a'), { pre: '', url: 'https://ex.com/a', post: '' });
assert.deepStrictEqual(splitLink('http://ex.com'), { pre: '', url: 'http://ex.com', post: '' });
assert.deepStrictEqual(splitLink('https://ex.com/a.'), { pre: '', url: 'https://ex.com/a', post: '.' });
assert.deepStrictEqual(splitLink('https://ex.com/a),'), { pre: '', url: 'https://ex.com/a', post: '),' });
assert.deepStrictEqual(splitLink('(https://ex.com/a)'), { pre: '(', url: 'https://ex.com/a', post: ')' });
// a balanced paren belongs to the URL (wiki-style links)
assert.deepStrictEqual(splitLink('https://ex.com/Foo_(bar)'), { pre: '', url: 'https://ex.com/Foo_(bar)', post: '' });
// non-links, and anything that isn't http(s), never produce an href
assert.strictEqual(splitLink('javascript:alert(1)'), null);
assert.strictEqual(splitLink('data:text/html,<script>'), null);
assert.strictEqual(splitLink('ftp://ex.com/a'), null);
assert.strictEqual(splitLink('ex.com'), null);
assert.strictEqual(splitLink('http://'), null);
assert.strictEqual(splitLink('hello'), null);
assert.strictEqual(splitLink(''), null);
assert.strictEqual(splitLink(null), null);
// an embedded javascript: string stays inside the text half, never the href
assert.deepStrictEqual(splitLink('javascript:https://ex.com'), { pre: 'javascript:', url: 'https://ex.com', post: '' });

// ---- pushRecent ----
const { pushRecent } = require('../../web/chat-overlay.js');
assert.deepStrictEqual(pushRecent([], 'A', 3), ['A']);
assert.deepStrictEqual(pushRecent(['A', 'B'], 'C', 3), ['C', 'A', 'B']);
assert.deepStrictEqual(pushRecent(['A', 'B'], 'B', 3), ['B', 'A']); // re-pick moves to front
assert.deepStrictEqual(pushRecent(['A', 'B', 'C'], 'D', 3), ['D', 'A', 'B']); // capped
assert.deepStrictEqual(pushRecent(null, 'A', 3), ['A']);
assert.deepStrictEqual(pushRecent(['A', 1, null, 'B'], 'C', 5), ['C', 'A', 'B']); // junk filtered
assert.deepStrictEqual(pushRecent(['A'], '', 3), ['A']); // empty name is a no-op

// ---- isEmoteOnly ----
const { isEmoteOnly } = require('../../web/chat-overlay.js');
assert.strictEqual(isEmoteOnly([E('Dance')]), true);
assert.strictEqual(isEmoteOnly([E('Dance'), W(), E('Wow')]), true);
assert.strictEqual(isEmoteOnly([E('Dance'), W(), T('nice')]), false);
assert.strictEqual(isEmoteOnly([T('hi')]), false);
assert.strictEqual(isEmoteOnly([]), false); // no emotes -> not jumbo
assert.strictEqual(isEmoteOnly([T(' ')]), false);
assert.strictEqual(isEmoteOnly([E('a'), E('b'), E('c')], 2), false); // over the cap
assert.strictEqual(isEmoteOnly([E('a'), E('b')], 2), true);
assert.strictEqual(isEmoteOnly(null), false);

// ---- emoticons ----
const { emoticonToken, emoticonList, emoticonAcItems } = require('../../web/chat-overlay.js');
assert.deepStrictEqual(emoticonToken(':)'), { type: 'emoji', name: ':)', char: '\u{1F642}', label: 'smile' });
assert.deepStrictEqual(emoticonToken('<3'), { type: 'emoji', name: '<3', char: '❤️', label: 'heart' });
assert.strictEqual(emoticonToken(':D').char, '\u{1F604}');
assert.strictEqual(emoticonToken(':P').char, emoticonToken(':p').char); // both cases mapped
assert.strictEqual(emoticonToken('nope'), null);
assert.strictEqual(emoticonToken(''), null);
assert.strictEqual(emoticonToken(null), null);
assert.strictEqual(emoticonToken(undefined), null);
// case-sensitive: lowercasing would collide with the real `xdd` emote
assert.strictEqual(emoticonToken('xD').char, '\u{1F606}');
assert.strictEqual(emoticonToken('xd'), null);
// inherited Object keys are not emoticons
assert.strictEqual(emoticonToken('constructor'), null);
assert.strictEqual(emoticonToken('__proto__'), null);
assert.strictEqual(emoticonToken('toString'), null);

// tokenizeEmotes: the emote map WINS over the table — that is how a set can override `:)`
const _ovr = { ':)': { url: 'ovr', srcset: 'ovr 1x', zw: false } };
assert.deepStrictEqual(tokenizeEmotes(':)', _ovr), [
  { type: 'emote', name: ':)', url: 'ovr', srcset: 'ovr 1x', zw: false }
]);
// …and the fallback fires when the map has no such name
assert.deepStrictEqual(tokenizeEmotes(':)', {}), [EM(':)', '\u{1F642}', 'smile')]);
assert.deepStrictEqual(tokenizeEmotes('hi <3', {}), [T('hi'), W(), EM('<3', '❤️', 'heart')]);
assert.deepStrictEqual(tokenizeEmotes('hi <3', null), [T('hi'), W(), EM('<3', '❤️', 'heart')]); // null map must not throw
// whole-word only: no substring matching, so arithmetic and URLs survive intact
assert.deepStrictEqual(tokenizeEmotes('2<3', {}), [T('2<3')]);
assert.deepStrictEqual(tokenizeEmotes('x:)y', {}), [T('x:)y')]);
assert.deepStrictEqual(tokenizeEmotes('http://a.b/c:D', {}), [T('http://a.b/c:D')]);
// a real emote and an emoticon in one line
assert.deepStrictEqual(tokenizeEmotes('KEKW :D', emap), [
  {
    type: 'emote',
    name: 'KEKW',
    url: 'https://cdn.7tv.app/emote/x/1x.webp',
    srcset: 'https://cdn.7tv.app/emote/x/1x.webp 1x, https://cdn.7tv.app/emote/x/2x.webp 2x',
    zw: false
  },
  W(),
  EM(':D', '\u{1F604}', 'grin')
]);

// groupEmoteStacks: an emoji is its own group and never becomes a stack base
assert.deepStrictEqual(groupEmoteStacks([EM(':)', 'a', 'smile')]), [
  { type: 'emoji', name: ':)', char: 'a', label: 'smile' }
]);
// it must NOT fall through to the text branch (which reads `.value` and would emit '')
assert.notStrictEqual(groupEmoteStacks([EM(':)', 'a', 'smile')])[0].type, 'text');
// a zero-width emote after an emoji starts a fresh stack rather than overlaying the emoji
const _gz = groupEmoteStacks([EM('<3', 'h', 'heart'), W(), E('RainTime', true)]);
assert.deepStrictEqual(
  _gz.map(function (g) {
    return g.type;
  }),
  ['emoji', 'text', 'stack']
);
assert.deepStrictEqual(_gz[2].overlays, []);
// an emoji closes an open stack: the emote before it keeps its own overlays, not the emoji
const _gz2 = groupEmoteStacks([E('base'), E('ov', true), EM(':)', 'a', 'smile')]);
assert.strictEqual(_gz2.length, 2);
assert.strictEqual(_gz2[0].overlays.length, 1);
assert.strictEqual(_gz2[1].type, 'emoji');

// isEmoteOnly: emoticons count toward jumbo
assert.strictEqual(isEmoteOnly([EM(':)', 'a', 'smile')]), true);
assert.strictEqual(isEmoteOnly([EM(':)', 'a', 'smile'), W(), E('Dance')]), true);
assert.strictEqual(isEmoteOnly([EM(':)', 'a', 'smile'), W(), T('nice')]), false);
assert.strictEqual(isEmoteOnly([EM('a'), EM('b'), EM('c')], 2), false); // same cap applies

// emoticonList — picker: matches the text as typed, or the label case-insensitively
assert.deepStrictEqual(
  emoticonList('<3', 0).map(function (e) {
    return e.name;
  }),
  ['<3']
); // `</3` doesn't contain `<3`
assert.deepStrictEqual(
  emoticonList('heart', 0).map(function (e) {
    return e.name;
  }),
  ['<3', '</3']
);
assert.deepStrictEqual(
  emoticonList('HEART', 0).map(function (e) {
    return e.name;
  }),
  ['<3', '</3']
);
assert.deepStrictEqual(
  emoticonList(':P', 0).map(function (e) {
    return e.name;
  }),
  [':P']
); // not :p — case-sensitive
assert.deepStrictEqual(
  emoticonList('tongue', 0).map(function (e) {
    return e.name;
  }),
  [':P', ':-P', ':p', ';P']
);
assert.strictEqual(emoticonList('', 0).length > 20, true); // empty query = all
assert.strictEqual(emoticonList('', 3).length, 3); // limit honoured
assert.deepStrictEqual(emoticonList('zzz', 0), []);
assert.deepStrictEqual(emoticonList(null, 0), emoticonList('', 0));
assert.deepStrictEqual(emoticonList('<3', 0)[0], { name: '<3', char: '❤️', label: 'heart' });

// emoticonAcItems — autocomplete: punctuation-led prefixes only, exact match excluded
assert.deepStrictEqual(
  emoticonAcItems(':-', 8).map(function (e) {
    return e.name;
  }),
  [':-)', ':-(', ':-D', ':-P']
);
assert.deepStrictEqual(
  emoticonAcItems('<', 8).map(function (e) {
    return e.name;
  }),
  ['<3', '</3']
);
assert.deepStrictEqual(
  emoticonAcItems(';', 8).map(function (e) {
    return e.name;
  }),
  [';)', ';-)', ';P']
);
// capped at 8 in TABLE order, so the common faces lead and `:O :/ :| :'(` fall off the
// dropdown (they still render, and the picker still lists them) — curation, not an accident
assert.deepStrictEqual(
  emoticonAcItems(':', 8).map(function (e) {
    return e.name;
  }),
  [':)', ':-)', ':(', ':-(', ':D', ':-D', ':P', ':-P']
);
assert.strictEqual(emoticonAcItems(':', 3).length, 3);
assert.deepStrictEqual(emoticonAcItems(':)', 8), []); // exact -> nothing to complete
assert.deepStrictEqual(emoticonAcItems('<3', 8), []); // `</3` is not prefixed by `<3`
assert.deepStrictEqual(emoticonAcItems('D', 8), []); // alnum-led: never fires on prose
assert.deepStrictEqual(emoticonAcItems('x', 8), []);
assert.deepStrictEqual(emoticonAcItems('B', 8), []);
assert.deepStrictEqual(emoticonAcItems('', 8), []);
assert.deepStrictEqual(emoticonAcItems(null, 8), []);
assert.deepStrictEqual(emoticonAcItems(':zz', 8), []);
assert.strictEqual(emoticonAcItems('<', 8)[0].char, '❤️'); // carries the glyph through

// replyExcerpt — mirrors the server's reply_excerpt(). These vectors are duplicated in
// tests/server/test_server.py::test_reply_excerpt_collapses_caps_and_keeps_emoji_whole; the two
// implementations must agree, or the compose chip previews a quote that isn't what lands.
const { replyExcerpt } = require('../../web/chat-overlay.js');
assert.strictEqual(replyExcerpt('  hello\n\nworld  '), 'hello world');
assert.strictEqual(replyExcerpt('a\x01b'), 'a b');
const _long = replyExcerpt('a'.repeat(200));
assert.strictEqual(_long.length, 120);
assert.ok(_long.endsWith('…'));
// 130 emoji = 130 code points but 260 UTF-16 units: a naive slice would cap in the wrong
// place AND split a surrogate pair into a replacement glyph.
const _emoji = replyExcerpt('😀'.repeat(130));
assert.strictEqual(Array.from(_emoji).length, 120);
assert.ok(_emoji.endsWith('…') && !/[\uD800-\uDBFF]$/.test(_emoji.slice(0, -1)));
assert.strictEqual(replyExcerpt(null), '');
assert.strictEqual(replyExcerpt(12), '12');
// Truncation boundary landing on whitespace: the pre-ellipsis rstrip() can eat a space,
// so the result comes out SHORTER than REPLY_EXCERPT_MAX once truncated (must match
// tests/server/test_server.py's identical vector byte-for-byte).
const _wsBoundary = replyExcerpt('a'.repeat(118) + ' ' + 'b'.repeat(10));
assert.strictEqual(_wsBoundary, 'a'.repeat(118) + '…');
assert.strictEqual(_wsBoundary.length, 119);

// shouldGroupMessage — a reply always names its author, so the quote is never orphaned
// above a nameless follow-up (same rule as a changed nickname).
const _prev = { user: 'bob', name: 'Bob', ts: 100 };
assert.strictEqual(shouldGroupMessage(_prev, { user: 'bob', name: 'Bob', ts: 120 }, 300), true);
assert.strictEqual(shouldGroupMessage(_prev, { user: 'bob', name: 'Bob', ts: 120, reply: true }, 300), false);

console.log('overlay logic OK');

// ---- call UI helpers (plan 2026-09-27 Tasks 8-9) ----
{
  const { gridLayout, callButtonView } = require('../../web/chat-overlay.js');
  // sidebar sections: up to 3 stacked in one column, then two across, scrolling past 6
  assert.deepStrictEqual([0, 1, 2, 3, 4, 5, 6, 7].map(gridLayout), [
    { cols: 0, rows: 0, scroll: false },
    { cols: 1, rows: 1, scroll: false },
    { cols: 1, rows: 2, scroll: false },
    { cols: 1, rows: 3, scroll: false },
    { cols: 2, rows: 2, scroll: false },
    { cols: 2, rows: 3, scroll: false },
    { cols: 2, rows: 3, scroll: false },
    { cols: 2, rows: 4, scroll: true }
  ]);
  const S = o => Object.assign({ inCall: false, members: [] }, o);
  const M = n => Array.from({ length: n }, (_, i) => ({ id: 'c' + i }));
  assert.deepStrictEqual(callButtonView(null), { state: 'hidden', text: '', title: '', disabled: true });
  assert.deepStrictEqual(callButtonView(S({})), {
    state: 'idle',
    text: 'Call',
    title: 'Start a voice call (camera optional)',
    disabled: false
  });
  assert.deepStrictEqual(callButtonView(S({ members: M(2) })), {
    state: 'live',
    text: 'Join · 2',
    title: '2 in the call — join',
    disabled: false
  });
  // no participant limit: a big call stays joinable
  assert.deepStrictEqual(callButtonView(S({ members: M(12) })), {
    state: 'live',
    text: 'Join · 12',
    title: '12 in the call — join',
    disabled: false
  });
  assert.deepStrictEqual(callButtonView(S({ inCall: true, members: M(3) })), {
    state: 'in',
    text: 'In call',
    title: 'In the call (3) — show or hide the video',
    disabled: false
  });
  console.log('call UI helpers ok');
}

// ---- per-viewer layouts ----
{
  const { effectiveLayout, floatPlace, floatFrac, floatWidth } = require('../../web/chat-overlay.js');
  const L = (chat, chatMode, videoMode, pure) => ({
    chat,
    chatMode,
    videoMode,
    chatFloat: chat && chatMode === 'float',
    pure: !!pure
  });
  // chat and video pick Sidebar/Floating independently
  assert.deepStrictEqual(
    effectiveLayout({ chatMode: 'float', videoMode: 'sidebar', chat: true }, true),
    L(true, 'float', 'sidebar')
  );
  assert.deepStrictEqual(
    effectiveLayout({ chatMode: 'sidebar', videoMode: 'float', chat: true }, true),
    L(true, 'sidebar', 'float')
  );
  // chat off only in a call; floating needs the chat on
  assert.deepStrictEqual(
    effectiveLayout({ chatMode: 'float', videoMode: 'float', chat: false }, true),
    L(false, 'float', 'float')
  );
  assert.deepStrictEqual(
    effectiveLayout({ chatMode: 'float', videoMode: 'float', chat: false }, false),
    L(true, 'float', 'float')
  );
  // unknown / missing prefs fall back to the sidebar
  assert.deepStrictEqual(
    effectiveLayout({ chatMode: 'theater', videoMode: 'split' }, true),
    L(true, 'sidebar', 'sidebar')
  );
  assert.deepStrictEqual(effectiveLayout(null, true), L(true, 'sidebar', 'sidebar'));
  // pure call: only in a call; the video layout is kept underneath for when it's switched off
  assert.deepStrictEqual(
    effectiveLayout({ chatMode: 'float', videoMode: 'float', chat: true, pure: true }, true),
    L(true, 'float', 'float', true)
  );
  assert.deepStrictEqual(
    effectiveLayout({ chatMode: 'sidebar', videoMode: 'sidebar', pure: true }, false),
    L(true, 'sidebar', 'sidebar', false)
  );
  // placement: fractions of the free space inside an 8 px margin
  assert.deepStrictEqual(floatPlace(0, 0, 320, 200, 1280, 800), { left: 8, top: 8 });
  assert.deepStrictEqual(floatPlace(1, 1, 320, 200, 1280, 800), { left: 952, top: 592 });
  assert.deepStrictEqual(floatPlace(5, -2, 320, 200, 1280, 800), { left: 952, top: 8 }); // clamped
  assert.deepStrictEqual(floatPlace('x', undefined, 320, 200, 1280, 800), { left: 8, top: 8 });
  // bigger than the window: pinned at the margin, never negative
  assert.deepStrictEqual(floatPlace(1, 1, 2000, 900, 1280, 800), { left: 8, top: 8 });
  // round trip, and a corner stays a corner after the window grows (e.g. entering fullscreen)
  const fr = floatFrac(952, 592, 320, 200, 1280, 800);
  assert.deepStrictEqual(fr, { fx: 1, fy: 1 });
  assert.deepStrictEqual(floatPlace(fr.fx, fr.fy, 320, 200, 1920, 1080), { left: 1592, top: 872 });
  const mid = floatFrac(480, 300, 320, 200, 1280, 800);
  const back = floatPlace(mid.fx, mid.fy, 320, 200, 1280, 800);
  assert.deepStrictEqual(back, { left: 480, top: 300 });
  assert.deepStrictEqual(floatFrac(0, 0, 1280, 800, 1280, 800), { fx: 0, fy: 0 }); // no free space
  // x0: the area over the movie starts after a left column (330 px here)
  assert.deepStrictEqual(floatPlace(0, 0, 320, 200, 950, 800, 330), { left: 338, top: 8 });
  assert.deepStrictEqual(floatPlace(1, 0, 320, 200, 950, 800, 330), { left: 952, top: 8 });
  assert.deepStrictEqual(floatFrac(338, 8, 320, 200, 950, 800, 330), { fx: 0, fy: 0 });
  const mid2 = floatFrac(600, 300, 320, 200, 950, 800, 330);
  assert.deepStrictEqual(floatPlace(mid2.fx, mid2.fy, 320, 200, 950, 800, 330), { left: 600, top: 300 });
  // width: 200 px floor, 60% of the window, 960 px cap
  assert.strictEqual(floatWidth(100, 1280), 200);
  assert.strictEqual(floatWidth(5000, 1280), 768);
  assert.strictEqual(floatWidth(5000, 3000), 960);
  assert.strictEqual(floatWidth(undefined, 1280), 320);
  assert.strictEqual(floatWidth(500, 300), 200);
  const { chatWidth, chatHeight } = require('../../web/chat-overlay.js');
  assert.strictEqual(chatWidth(undefined, 1440), 340);
  assert.strictEqual(chatWidth(100, 1440), 260);
  assert.strictEqual(chatWidth(2000, 1440), 640);
  assert.strictEqual(chatWidth(2000, 800), 400);
  assert.strictEqual(chatHeight(undefined, 900), 420);
  assert.strictEqual(chatHeight(50, 900), 200);
  assert.strictEqual(chatHeight(2000, 700), 700);
  assert.strictEqual(chatHeight(500, 100), 200);
  console.log('ok  layout helpers');
}
{
  // camera rotation: which cameras a viewer sees, and the large one in Speaker view
  const { rotateCams, speakerCols } = require('../../web/chat-overlay.js');
  const cam = (id, speaking, user) => ({ id, user: user || id.toUpperCase(), speaking: !!speaking });
  const five = ['a', 'b', 'c', 'd', 'e'].map(x => cam(x));
  // nobody has spoken: the first N in roster order; the rest are extra
  let r = rotateCams(five, { max: 3 }, null, 0);
  assert.deepStrictEqual(
    [r.shown, r.extra],
    [
      ['a', 'b', 'c'],
      ['d', 'e']
    ]
  );
  // max 0 = all
  assert.deepStrictEqual(rotateCams(five, { max: 0 }, null, 0).shown, ['a', 'b', 'c', 'd', 'e']);
  // pin always shows (even past max); hide never does
  r = rotateCams(five, { max: 1, pick: { E: 'pin', D: 'pin', A: 'hide' } }, null, 0);
  assert.deepStrictEqual(r.shown, ['d', 'e']);
  assert.deepStrictEqual(r.extra, ['a', 'b', 'c']);
  r = rotateCams(five, { max: 2, pick: { A: 'hide' } }, null, 0);
  assert.deepStrictEqual(r.shown, ['b', 'c']);
  // e starts talking: nothing changes until 1.5 s of speech AND the incumbents' 10 s minimum
  let st = rotateCams(five, { max: 2 }, null, 0).st; // a, b on since t=0
  const talkE = five.map(x => (x.id === 'e' ? cam('e', true) : x));
  r = rotateCams(talkE, { max: 2 }, st, 1000);
  st = r.st;
  assert.deepStrictEqual(r.shown, ['a', 'b'], 'speech not yet counted');
  r = rotateCams(talkE, { max: 2 }, st, 2600);
  st = r.st;
  assert.deepStrictEqual(r.shown, ['a', 'b'], 'counted, but a/b not yet 10 s on screen');
  r = rotateCams(talkE, { max: 2 }, st, 10000);
  st = r.st;
  assert.deepStrictEqual(r.shown, ['a', 'e'], 'e takes the stalest slot (b: same silence, later in roster)');
  assert.strictEqual(r.st.on.e, 10000);
  // a blip of talk shorter than 1.5 s never counts
  const blipD = five.map(x => (x.id === 'd' ? cam('d', true) : x));
  r = rotateCams(blipD, { max: 2 }, st, 30000);
  st = r.st;
  r = rotateCams(five, { max: 2 }, st, 31000);
  st = r.st;
  assert.deepStrictEqual(r.shown, ['a', 'e']);
  // someone who just rotated in can't be pushed out before its 10 s
  let s2 = rotateCams(five, { max: 1 }, null, 0).st; // a
  const talkB = five.map(x => (x.id === 'b' ? cam('b', true) : x));
  s2 = rotateCams(talkB, { max: 1 }, s2, 10000).st; // b starts
  s2 = rotateCams(talkB, { max: 1 }, s2, 11600).st; // counted -> replaces a
  assert.deepStrictEqual(s2.on, { b: 11600 });
  const talkC = five.map(x => (x.id === 'c' ? cam('c', true) : x));
  s2 = rotateCams(talkC, { max: 1 }, s2, 12000).st;
  r = rotateCams(talkC, { max: 1 }, s2, 14000);
  assert.deepStrictEqual(r.shown, ['b'], 'b keeps its slot until 21.6 s');
  r = rotateCams(talkC, { max: 1 }, r.st, 21700);
  assert.deepStrictEqual(r.shown, ['c']);
  // lowering max keeps the most recent speakers
  r = rotateCams(five, { max: 1 }, rotateCams(five, { max: 3 }, { last: { c: 50 }, on: {} }, 100).st, 200);
  assert.deepStrictEqual(r.shown, ['c']);
  // speaker view: large = most recent speaker, held 3 s; spotlight wins
  let sp = rotateCams(five, { max: 3, speaker: true }, null, 0);
  assert.strictEqual(sp.large, 'a', 'nobody spoke: the first');
  const talkC3 = five.map(x => (x.id === 'c' ? cam('c', true) : x));
  sp = rotateCams(talkC3, { max: 3, speaker: true }, sp.st, 1000);
  sp = rotateCams(talkC3, { max: 3, speaker: true }, sp.st, 2600);
  assert.strictEqual(sp.large, 'c');
  const talkB3 = five.map(x => (x.id === 'b' ? cam('b', true) : x));
  sp = rotateCams(talkB3, { max: 3, speaker: true }, sp.st, 3000);
  sp = rotateCams(talkB3, { max: 3, speaker: true }, sp.st, 4600);
  assert.strictEqual(sp.large, 'c', 'held 3 s');
  sp = rotateCams(talkB3, { max: 3, speaker: true }, sp.st, 5700);
  assert.strictEqual(sp.large, 'b');
  sp = rotateCams(talkB3, { max: 3, speaker: true, spot: 'A' }, sp.st, 5800);
  assert.strictEqual(sp.large, 'a', 'spotlight');
  assert.strictEqual(rotateCams(five, { max: 3 }, null, 0).large, null, 'Everyone view has no large');
  assert.deepStrictEqual(rotateCams([], { max: 3, speaker: true }, null, 0), {
    shown: [],
    extra: [],
    large: null,
    st: { talk: {}, last: {}, on: {}, large: null, largeSince: 0 }
  });
  // the input state is never modified
  const frozen = JSON.parse(JSON.stringify(st));
  rotateCams(talkE, { max: 1 }, st, 99999);
  assert.deepStrictEqual(st, frozen);
  assert.deepStrictEqual([1, 2, 3, 4, 9].map(speakerCols), [1, 1, 2, 3, 3]);
  console.log('ok  camera rotation');
}

// --- host theme adoption ---
const {
  parseRgb,
  firstRgb,
  pickAccent,
  pickBase,
  liftAccent,
  themeVars,
  contrast
} = require('../../web/chat-overlay.js');
assert.deepStrictEqual(parseRgb('rgb(0, 164, 220)'), [0, 164, 220]);
assert.deepStrictEqual(parseRgb('rgba(0, 164, 220, 0.95)'), [0, 164, 220]);
assert.deepStrictEqual(parseRgb('rgb(0 164 220 / 100%)'), [0, 164, 220]);
assert.strictEqual(parseRgb('rgba(0, 0, 0, 0)'), null); // transparent
assert.strictEqual(parseRgb('rgba(0, 0, 0, 0.86)'), null); // see-through backdrop tint
assert.strictEqual(parseRgb('oklch(0.7 0.1 200)'), null);
assert.strictEqual(parseRgb(undefined), null);
assert.deepStrictEqual(firstRgb('linear-gradient(130deg, rgb(169, 91, 194), rgb(0, 164, 219))'), [169, 91, 194]);
assert.strictEqual(firstRgb('none'), null);
// most-agreed colourful value wins; greys/white/near-black never count
const blue = [0, 164, 220],
  purple = [133, 100, 255];
assert.deepStrictEqual(pickAccent([[255, 255, 255], blue, null, purple, purple, [16, 16, 16]]), purple);
assert.deepStrictEqual(
  pickAccent([
    [200, 200, 200],
    [255, 255, 255],
    [10, 10, 12]
  ]),
  null
);
assert.deepStrictEqual(pickAccent([purple, blue]), blue); // tie → more colourful (chroma 220 > 155)
// base: first candidate, only when dark
assert.deepStrictEqual(
  pickBase([
    [17, 14, 30],
    [16, 16, 16]
  ]),
  [17, 14, 30]
);
assert.strictEqual(pickBase([[242, 242, 242]]), null); // light theme keeps the dark panel
assert.strictEqual(pickBase([]), undefined); // nothing opaque: keep the current one
// lift: a too-dark accent is mixed toward white until it reads as text
const dim = [60, 20, 140],
  base = [16, 16, 20];
assert.ok(contrast(dim, base) < 4.5 && contrast(liftAccent(dim, base), base) >= 4.5);
assert.deepStrictEqual(liftAccent(blue, base), blue);
// themeVars: nothing sampled → every property falls back to the stylesheet
assert.deepStrictEqual(themeVars([], [], base), {
  '--wp-base-rgb': undefined,
  '--wp-accent-rgb': null,
  '--wp-on-accent': null
});
assert.strictEqual(themeVars([], [[242, 242, 242]], base)['--wp-base-rgb'], null); // light → default
// see-through page: the base in effect is kept and the on-accent ink is judged against it
assert.strictEqual(themeVars([purple], [], base, [17, 14, 30])['--wp-on-accent'], 'rgb(17, 14, 30)');
const tv = themeVars([purple, purple], [[17, 14, 30]], base);
assert.strictEqual(tv['--wp-accent-rgb'], '133, 100, 255');
assert.strictEqual(tv['--wp-base-rgb'], '17, 14, 30');
assert.ok(tv['--wp-on-accent'] === 'rgb(17, 14, 30)' || tv['--wp-on-accent'] === '#fff');

// ---- stickers + message pop-ups (spec 2026-09-30) ----
{
  const {
    snapScale,
    stickerCost,
    contentRect,
    stickerBox,
    stickerFrac,
    toastDurationMs,
    toastShouldShow
  } = require('../../web/chat-overlay.js');
  assert.strictEqual(snapScale(1.13), 1.25);
  assert.strictEqual(snapScale(0.1), 0.5);
  assert.strictEqual(snapScale(7), 2);
  assert.strictEqual(snapScale('x'), 1);
  assert.strictEqual(stickerCost(2), 4);
  assert.strictEqual(stickerCost(0.5), 0.25);
  // 16:9 picture letterboxed in a 16:10 box
  assert.deepStrictEqual(contentRect({ left: 0, top: 0, width: 1920, height: 1200 }, 1920, 1080), {
    left: 0,
    top: 60,
    width: 1920,
    height: 1080
  });
  // not loaded yet: the box itself
  assert.deepStrictEqual(contentRect({ left: 5, top: 6, width: 100, height: 50 }, 0, 0), {
    left: 5,
    top: 6,
    width: 100,
    height: 50
  });
  const pic = { left: 100, top: 50, width: 1000, height: 500 };
  let b = stickerBox(pic, 0.5, 0.5, 1);
  assert.deepStrictEqual(b, { left: 575, top: 275, size: 50 });
  b = stickerBox(pic, 1, 1, 2); // corner: kept inside
  assert.deepStrictEqual(b, { left: 1000, top: 450, size: 100 });
  b = stickerBox(pic, 0, 0, 1);
  assert.deepStrictEqual(b, { left: 100, top: 50, size: 50 });
  assert.deepStrictEqual(stickerFrac(pic, 600, 300), { x: 0.5, y: 0.5 });
  assert.strictEqual(stickerFrac(pic, 50, 300), null); // left of the picture
  assert.strictEqual(stickerFrac(null, 1, 1), null);
  assert.strictEqual(toastDurationMs(''), 4000);
  assert.strictEqual(toastDurationMs('x'.repeat(50)), 6000);
  assert.strictEqual(toastDurationMs('x'.repeat(500)), 9000);
  const m = { user: 'Bob', text: 'hi' };
  assert.strictEqual(toastShouldShow(m, 'Alice', false), true);
  assert.strictEqual(toastShouldShow(m, 'Bob', false), false); // own
  assert.strictEqual(toastShouldShow(m, 'Alice', true), false); // history replay
  assert.strictEqual(toastShouldShow({ user: 'Bob', text: '  ' }, 'Alice', false), false);
}
{
  const { nativeCueShowing } = require('../../web/chat-overlay.js');
  const tr = (mode, n) => ({ mode, activeCues: { length: n } });
  assert.strictEqual(nativeCueShowing({ textTracks: [tr('showing', 1)] }), true);
  assert.strictEqual(nativeCueShowing({ textTracks: [tr('showing', 0)] }), false); // between lines
  assert.strictEqual(nativeCueShowing({ textTracks: [tr('hidden', 1)] }), false); // Jellyfin's custom-element mode
  assert.strictEqual(nativeCueShowing({ textTracks: [] }), false);
  assert.strictEqual(nativeCueShowing(null), false);
}

{
  // a group poll without us: wait it out (a minute in a call, two polls otherwise)
  const { noGroupPlan } = require('../../web/chat-overlay.js');
  assert.strictEqual(noGroupPlan(1000, 1000, true), 'wait');
  assert.strictEqual(noGroupPlan(1000, 40000, true), 'wait'); // 2026-10-05 22:52: 36 s leave/rejoin
  assert.strictEqual(noGroupPlan(1000, 61000, true), 'leave');
  assert.strictEqual(noGroupPlan(1000, 5000, false), 'wait');
  assert.strictEqual(noGroupPlan(1000, 9000, false), 'leave');
}
{
  // this page's group: the account must be listed in it AND this page must have joined it
  const { pageGroupId } = require('../../web/chat-overlay.js');
  const gs = [
    { GroupId: '0f8fad5bd9cb469fa16570867728950e', Participants: ['Bob', 'Carol'] },
    { GroupId: 'a1b2c3d4e5f60718293a4b5c6d7e8f90', Participants: ['Alice', 'Dave'] }
  ];
  // not known (hooked too late / never fed): by account, as before
  assert.strictEqual(pageGroupId(gs, 'Alice', undefined, false), 'a1b2c3d4e5f60718293a4b5c6d7e8f90');
  // a second device / tab signed in as Alice that never joined: no party
  assert.strictEqual(pageGroupId(gs, 'Alice', null, false), null);
  // ...but "in no group" never ends a call: in one, it's by account
  assert.strictEqual(pageGroupId(gs, 'Alice', null, true), 'a1b2c3d4e5f60718293a4b5c6d7e8f90');
  // the page's own group, matched dash-/case-blind, returned the way the list spells it
  assert.strictEqual(
    pageGroupId(gs, 'Alice', 'A1B2C3D4-E5F6-0718-293A-4B5C6D7E8F90', false),
    'a1b2c3d4e5f60718293a4b5c6d7e8f90'
  );
  // Bob's TV is in g1, this page of Bob's joined g2's id where Bob isn't listed: no party (not g1)
  assert.strictEqual(pageGroupId(gs, 'Bob', 'a1b2c3d4e5f60718293a4b5c6d7e8f90', false), null);
  assert.strictEqual(pageGroupId(gs, 'Bob', 'a1b2c3d4e5f60718293a4b5c6d7e8f90', true), null); // noGroupPlan's grace applies
  // the joined group is gone from the list
  assert.strictEqual(pageGroupId(gs, 'Alice', 'ffffffffffffffffffffffffffffffff', false), null);
  assert.strictEqual(pageGroupId(null, 'Alice', 'a1b2c3d4e5f60718293a4b5c6d7e8f90', false), null);
  assert.strictEqual(pageGroupId(gs, null, 'a1b2c3d4e5f60718293a4b5c6d7e8f90', false), null);
}
{
  // what a jellyfin-web socket message says about this page's group
  const { syncPlayUpdate } = require('../../web/chat-overlay.js');
  const up = (Type, Data, GroupId) => ({ MessageType: 'SyncPlayGroupUpdate', Data: { GroupId, Type, Data } });
  assert.strictEqual(syncPlayUpdate(up('GroupJoined', { GroupId: 'g9', Participants: ['Alice'] }, 'g9')), 'g9');
  assert.strictEqual(syncPlayUpdate(up('GroupJoined', null, 'g9')), 'g9');
  assert.strictEqual(syncPlayUpdate(up('GroupLeft', 'g9', 'g9')), null);
  assert.strictEqual(syncPlayUpdate(up('NotInGroup', null, '00000000000000000000000000000000')), null);
  // a failed join leaves the page where it was
  assert.strictEqual(syncPlayUpdate(up('GroupDoesNotExist', null, 'g9')), undefined);
  assert.strictEqual(syncPlayUpdate(up('UserJoined', 'Bob', 'g9')), undefined);
  assert.strictEqual(syncPlayUpdate(up('StateUpdate', { State: 'Playing' }, 'g9')), undefined);
  assert.strictEqual(syncPlayUpdate({ MessageType: 'ForceKeepAlive', Data: 60 }), undefined);
  assert.strictEqual(
    syncPlayUpdate({ MessageType: 'SyncPlayCommand', Data: { GroupId: 'g9', Command: 'Unpause' } }),
    undefined
  );
  assert.strictEqual(syncPlayUpdate(null), undefined);
}
{
  // back in the group (2026-10-10 23:22): what the queue a rejoining page is sent means for it.
  // jellyfin-web's QueueCore drops an update that isn't newer than the last it applied.
  const { rejoinQueuePlan, rejoinReady } = require('../../web/chat-overlay.js');
  const T1 = '2026-10-11T06:20:00.000Z',
    t1 = Date.parse(T1);
  const q = o =>
    Object.assign(
      {
        Reason: 'NewPlaylist',
        LastUpdate: T1,
        PlayingItemIndex: 1,
        StartPositionTicks: 0,
        Playlist: [
          { ItemId: 'e16', PlaylistItemId: 'p16' },
          { ItemId: 'e17', PlaylistItemId: 'p17' }
        ]
      },
      o
    );
  // a blip with no queue change: jellyfin-web ignores it -> report Ready for a loaded movie
  assert.strictEqual(rejoinQueuePlan(q({}), t1, true), 'ready');
  // ...and with nothing loaded only a fresh page brings the item back
  assert.strictEqual(rejoinQueuePlan(q({}), t1, false), 'reload');
  // the group moved on while we were out (NextItem): jellyfin-web restarts the item itself
  assert.strictEqual(rejoinQueuePlan(q({ LastUpdate: '2026-10-11T06:23:56.258Z' }), t1, true), 'jf');
  assert.strictEqual(rejoinQueuePlan(q({ LastUpdate: '2026-10-11T06:23:56.258Z' }), t1, false), 'jf');
  // a page that never saw a queue (fresh after a reload): jellyfin-web applies anything
  assert.strictEqual(rejoinQueuePlan(q({}), 0, false), 'jf');
  // an older queue than the one held is ignored too
  assert.strictEqual(rejoinQueuePlan(q({ LastUpdate: '2026-10-11T06:00:00Z' }), t1, true), 'ready');
  // unparseable: jellyfin-web's own compare is false, so it applies it
  assert.strictEqual(rejoinQueuePlan(q({ LastUpdate: 'garbage' }), t1, true), 'jf');
  // nothing playing in the group: nobody waits for us
  assert.strictEqual(rejoinQueuePlan(q({ Playlist: [], PlayingItemIndex: -1 }), t1, true), 'none');
  assert.strictEqual(rejoinQueuePlan(q({ PlayingItemIndex: -1 }), t1, true), 'none');
  assert.strictEqual(rejoinQueuePlan(q({ PlayingItemIndex: 5 }), t1, true), 'none');
  assert.strictEqual(rejoinQueuePlan(null, t1, true), 'none');
  // the Ready jellyfin-web would send: paused, at the movie's position, for the playing item
  assert.deepStrictEqual(rejoinReady(q({}), 1268.4, Date.parse('2026-10-11T06:24:30Z')), {
    When: '2026-10-11T06:24:30.000Z',
    PositionTicks: 12684000000,
    IsPlaying: false,
    PlaylistItemId: 'p17'
  });
  assert.strictEqual(rejoinReady(q({}), NaN, 0).PositionTicks, 0);
  assert.strictEqual(rejoinReady(q({}), -3, 0).PositionTicks, 0);
}
{
  // camera tile trouble: [] when it's on screen and painting
  const { tileTrouble } = require('../../web/chat-overlay.js');
  const ok = {
    connected: true,
    hidden: false,
    w: 320,
    h: 180,
    left: 900,
    top: 72,
    right: 1220,
    bottom: 252,
    vw: 1280,
    vh: 720,
    srcOk: true,
    paused: false,
    frames: 120,
    lastFrames: 60
  };
  const T = o => tileTrouble(Object.assign({}, ok, o));
  assert.deepStrictEqual(T({}), []);
  assert.deepStrictEqual(T({ connected: false }), ['detached']);
  assert.deepStrictEqual(T({ hidden: true }), ['hidden']);
  assert.deepStrictEqual(T({ w: 0, h: 0 }), ['zero-size']);
  assert.deepStrictEqual(T({ left: 1300, right: 1620 }), ['offscreen']);
  assert.deepStrictEqual(T({ top: -300, bottom: -120 }), ['offscreen']);
  assert.deepStrictEqual(T({ srcOk: false }), ['no-stream']);
  assert.deepStrictEqual(T({ paused: true }), ['paused']);
  assert.deepStrictEqual(T({ frames: 60, lastFrames: 60 }), ['stuck']);
  assert.deepStrictEqual(T({ frames: null, lastFrames: null }), []); // no rVFC: never judged stuck
  assert.deepStrictEqual(T({ frames: 5, lastFrames: null }), []); // first sample
}

// ---- pure call stage (spec 2026-10-10) ----
{
  const { stageRects, moviePlaying, photoFileName, photoStatus } = require('../../web/chat-overlay.js');
  const inside = (r, W, H) => r.left >= 0 && r.top >= 0 && r.left + r.width <= W && r.top + r.height <= H;
  const overlap = (a, b) =>
    a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height;
  const ok169 = r => Math.abs(r.width / r.height - 16 / 9) < 0.02;
  assert.deepStrictEqual(stageRects(0, 1600, 900, false), []);
  assert.deepStrictEqual(stageRects(2, 0, 900, false), []);
  // one person fills the stage (height-bound on a 16:9 window: 900 - 2 x 12 pad = 876 tall)
  const one = stageRects(1, 1600, 900, false);
  assert.strictEqual(one.length, 1);
  assert.strictEqual(one[0].height, 876);
  assert.ok(Math.abs(one[0].left + one[0].width / 2 - 800) <= 1, 'centred');
  // everyone view: two side by side, four in a 2x2, three = 2 + a centred 1; all 16:9, inside, apart
  for (const [n, W, H] of [
    [2, 1600, 900],
    [3, 1600, 900],
    [4, 1600, 900],
    [6, 1280, 720],
    [5, 800, 1000]
  ]) {
    const rs = stageRects(n, W, H, false);
    assert.strictEqual(rs.length, n);
    rs.forEach((r, i) => {
      assert.ok(inside(r, W, H), 'inside ' + n);
      assert.ok(ok169(r), '16:9 ' + n);
      rs.slice(i + 1).forEach(q => assert.ok(!overlap(r, q), 'apart ' + n));
    });
  }
  const two = stageRects(2, 1600, 900, false);
  assert.strictEqual(two[0].top, two[1].top, 'two side by side');
  const three = stageRects(3, 1600, 900, false);
  assert.ok(Math.abs(three[2].left + three[2].width / 2 - 800) <= 1, 'short last row centred');
  // speaker view: the first one large above a strip of the rest, all on the stage, apart
  const sp = stageRects(4, 1600, 900, true);
  assert.strictEqual(sp.length, 4);
  assert.ok(sp[0].height > sp[1].height * 3, 'large picture');
  assert.ok(
    sp.slice(1).every(r => r.top >= sp[0].top + sp[0].height && r.top === sp[1].top),
    'strip below, one row'
  );
  sp.forEach((r, i) => {
    assert.ok(inside(r, 1600, 900));
    sp.slice(i + 1).forEach(q => assert.ok(!overlap(r, q)));
  });
  assert.deepStrictEqual(stageRects(1, 1600, 900, true), one, 'speaker view of one = just them');
  // a playing movie (pure call pauses it); paused / ended / none are not
  assert.deepStrictEqual(
    [{ paused: false, ended: false }, { paused: true, ended: false }, { paused: false, ended: true }, null].map(
      moviePlaying
    ),
    [true, false, false, false]
  );
  // photo file names: local time, a safe name
  assert.strictEqual(photoFileName('Bob', new Date(2026, 9, 10, 22, 15, 2)), 'watchparty-Bob-20261010-221502.jpg');
  assert.strictEqual(photoFileName('../a b?', new Date(2026, 0, 2, 3, 4, 5)), 'watchparty-a-b-20260102-030405.jpg');
  assert.strictEqual(photoFileName('', new Date(2026, 0, 2, 3, 4, 5)), 'watchparty-call-20260102-030405.jpg');
  // the settings line: what the room still needs, by name
  assert.strictEqual(
    photoStatus({ mine: true, allOn: true, off: [] }, true, true),
    'On for everyone: hover a camera and press its photo button.'
  );
  assert.strictEqual(
    photoStatus({ mine: true, allOn: false, off: ['Bob', 'Cara'] }, true, true),
    'Waiting for: Bob, Cara.'
  );
  assert.strictEqual(
    photoStatus({ mine: false, allOn: false, off: ['Bob'] }, true, false),
    'Off for you (also off: Bob).'
  );
  assert.strictEqual(
    photoStatus({ mine: true, allOn: false, off: [] }, true, true),
    'Needs at least two people in the call.'
  );
  assert.strictEqual(photoStatus(null, false, false), '');
}

// ---- review 2026-10-10 ----
// a /nick cut by UTF-16 units could leave half an emoji; cut by code points as the server counts
{
  const { cutCodePoints } = require('../../web/chat-overlay.js');
  const emoji = String.fromCodePoint(0x1f600);
  const cut = cutCodePoints('x'.repeat(63) + emoji + 'tail', 64);
  assert.strictEqual(cut, 'x'.repeat(63) + emoji); // the emoji stays whole
  assert.ok(!/[\uD800-\uDBFF]$/.test(cutCodePoints('x'.repeat(63) + emoji, 63))); // never half of one
  assert.strictEqual(cutCodePoints('abc', 64), 'abc');
  assert.strictEqual(cutCodePoints(null, 4), '');
}
// mentions: letters with case beyond ASCII are word characters
{
  const { mentionsMe, mentionToken } = require('../../web/chat-overlay.js');
  assert.strictEqual(mentionToken('José', ['José']), true);
  assert.strictEqual(mentionToken('@josé!', ['José']), true);
  assert.strictEqual(mentionsMe('hola José', ['Jos']), false); // "Jos" is not "José"
  assert.strictEqual(mentionsMe('hola José!', ['José']), true);
  assert.strictEqual(mentionsMe('Привет Иван', ['иван']), true);
  assert.strictEqual(mentionsMe('Иванов', ['Иван']), false);
  assert.strictEqual(mentionToken('Alice:', ['Alice']), true); // ASCII unchanged
}

// ---- subtitle offset: what the tuner and the room's sync accept ----
{
  const { subRound, subItemKey, subOffsetText, subOffsetMap } = require('../../web/chat-overlay.js');
  assert.strictEqual(subRound(2.345), 2.35);
  assert.strictEqual(subRound(0.1 + 0.2), 0.3); // a nudge never shows 0.30000000000000004
  assert.ok(Object.is(subRound(-0.004), 0)); // never -0
  assert.strictEqual(subRound(900), 300);
  assert.strictEqual(subRound(-301), -300);
  assert.strictEqual(subRound('4.5'), 4.5); // a slider's value is a string
  [null, '', 'x', NaN, Infinity, true, undefined].forEach(v => assert.strictEqual(subRound(v), null, String(v)));
  assert.strictEqual(subItemKey('85BF5A79-3047-AF6A-D042-58BE4FF9FFB2'), '85bf5a793047af6ad04258be4ff9ffb2');
  assert.strictEqual(subItemKey('85bf5a793047af6ad04258be4ff9ffb2'), '85bf5a793047af6ad04258be4ff9ffb2');
  assert.strictEqual(subItemKey('nope'), '');
  assert.strictEqual(subItemKey(null), '');
  assert.strictEqual(subOffsetText(2.3), '+2.3 s');
  assert.strictEqual(subOffsetText(-1.25), '−1.25 s');
  assert.strictEqual(subOffsetText(0), '0 s');
  assert.deepStrictEqual(
    subOffsetMap({ '85bf5a793047af6ad04258be4ff9ffb2': 1.5, bad: 2, '38e9bc40b37a1fc0fd03cb49220692e3': 'x' }),
    { '85bf5a793047af6ad04258be4ff9ffb2': 1.5 }
  );
  assert.deepStrictEqual(subOffsetMap(null), {});
}
console.log('review 2026-10-10 overlay helpers ok');

// ---- Watch together (details page) ----
{
  const h2 = require('../../web/chat-overlay.js');
  assert.deepStrictEqual(
    [
      h2.detailsIdFrom('#/details?id=38E9BC40B37A1FC0FD03CB49220692E3&serverId=x'),
      h2.detailsIdFrom('#/details?serverId=x&id=38e9bc40b37a1fc0fd03cb49220692e3'),
      h2.detailsIdFrom('#/home'),
      h2.detailsIdFrom('#/details?id=short'),
      h2.detailsIdFrom('')
    ],
    ['38e9bc40b37a1fc0fd03cb49220692e3', '38e9bc40b37a1fc0fd03cb49220692e3', null, null, null]
  );
  assert.deepStrictEqual(
    [
      { Type: 'Movie', MediaType: 'Video' },
      { Type: 'Episode', MediaType: 'Video' },
      { Type: 'Series' },
      { Type: 'Season' },
      { Type: 'MusicAlbum' },
      { Type: 'TvChannel', MediaType: 'Video' },
      { Type: 'Movie', MediaType: 'Video', LocationType: 'Virtual' },
      null
    ].map(h2.watchTogetherFor),
    [true, true, true, true, false, false, false, false]
  );
  console.log('watch together helpers ok');
}

// ---- movie volume: the soft clipper is the same copy as the party room's ----
{
  const ov = require('../../web/chat-overlay.js'),
    rm = require('../../web/room.js');
  for (const [max, n] of [
    [1.5, 4097],
    [2, 257],
    [1.5, 9]
  ]) {
    assert.deepStrictEqual(
      Array.from(ov.clipCurve(max, n)),
      Array.from(rm.clipCurve(max, n)),
      'clipCurve copies agree at ' + max + 'x'
    );
  }
  console.log('movie volume clipper ok');
}

// ---- drift resync (a lost SyncPlay/Buffering POST leaves a page behind a group that's Playing) ----
{
  const { groupPosAt, driftDue } = require('../../web/chat-overlay.js');
  // the group's position from its last command
  assert.strictEqual(groupPosAt({ pos: 12.5, when: 1000, playing: true }, 31000), 42.5);
  assert.strictEqual(groupPosAt({ pos: 12.5, when: 1000, playing: true }, 500), 12.5); // before its start
  assert.strictEqual(groupPosAt({ pos: 12.5, when: 1000, playing: false }, 99000), 12.5); // paused
  const O = { windowMs: 10000, minS: 8, wobbleS: 3, graceMs: 20000 };
  const run = (ds, step = 2000) => ds.map((d, i) => ({ t: i * step, d }));
  const at = (ds, step = 2000) => (ds.length - 1) * step;
  // 2b's lost-Buffering mode: 42 s behind, steady, the last state change long ago -> due
  const lost = run([42, 42.1, 41.9, 42, 42.2, 42]);
  assert.strictEqual(driftDue(lost, at([1, 2, 3, 4, 5, 6]), 120000, O), 42);
  // ahead works the same way (negative)
  assert.strictEqual(driftDue(run([-20, -20, -20, -20, -20, -20]), 10000, 120000, O), -20);
  // not a full window yet
  assert.strictEqual(driftDue(run([42, 42, 42]), 4000, 120000, O), null);
  // small drift: SyncPlay's own business
  assert.strictEqual(driftDue(run([5, 5, 5, 5, 5, 5]), 10000, 120000, O), null);
  // shrinking 1 s/s: the server is holding the others while this page catches up (2b recovers)
  assert.strictEqual(driftDue(run([42, 40, 38, 36, 34, 32]), 10000, 120000, O), null);
  // steady, but the group changed state too recently for its own catch-up to be over (42 s + 20 s)
  assert.strictEqual(driftDue(lost, 10000, 50000, O), null);
  // a sign flip in the window
  assert.strictEqual(driftDue(run([9, 9, -9, 9, 9, 9]), 10000, 120000, O), null);
  assert.strictEqual(driftDue([], 10000, 120000, O), null);
  console.log('drift resync ok');
}
{
  const { rejoinLeftOut } = require('../../web/chat-overlay.js');
  ['gone', 'denied'].forEach(o => assert.strictEqual(rejoinLeftOut(o, 'check'), true));
  assert.strictEqual(rejoinLeftOut('gave-up', 'join'), true);
  ['joined', 'settle'].forEach(s => assert.strictEqual(rejoinLeftOut('gave-up', s), false)); // it got in
  ['synced', 'still-in', 'halt', 'other', 'left', 'reload', null].forEach(o =>
    assert.strictEqual(rejoinLeftOut(o, 'join'), false)
  );
  console.log('rejoin outcomes ok');
}

// ---- script errors, as jserror rows (2026-11-11): whose, and nothing secret in them ----
{
  const { errSource, cleanErrText, errStack } = require('../../web/chat-overlay.js');
  const B = 'https://watchparty.example.ts.net';
  assert.strictEqual(errSource(B + '/local-copy.js', B), 'local-copy.js');
  assert.strictEqual(errSource(B + '/room.js?v=2#x', B + '/'), 'room.js');
  assert.strictEqual(errSource('', B, 'Script error.'), ''); // hidden by the browser
  assert.strictEqual(errSource('', B, 'ResizeObserver loop completed with undelivered notifications.'), null); // the browser's own
  assert.strictEqual(errSource('', B), null);
  assert.strictEqual(errSource('https://jellyfin.example.ts.net/web/main.js', B), null); // jellyfin-web's own
  assert.strictEqual(errSource(B + 'evil.example/x.js', B), null); // only whole path segments
  const t = cleanErrText(
    'GET https://jf/Videos/1/stream?api_key=SECRET&static=true 404 at blob:https://wp/9f2c-11 (copy?t=TICKET)'
  );
  assert.ok(!/SECRET|TICKET|9f2c/.test(t), t);
  assert.strictEqual(cleanErrText('x'.repeat(500)).length, 200);
  assert.strictEqual(cleanErrText('a\nb\u0007c', 50), 'a b c');
  assert.strictEqual(
    errStack('TypeError: no\n    at dl (' + B + '/local-copy.js:1740:12)\n    at x (https://jf/main.js:1:1)', B),
    'at dl (local-copy.js:1740:12) | at x (https://jf/main.js:1:1)'
  );
  assert.strictEqual(errStack('', B), '');
  console.log('script errors ok');
}

// ---- the call's join / leave pop-ups: who counts, and what a roster step says ----
{
  const { callRoster, rosterStep } = require('../../web/chat-overlay.js');
  const plain = o => Object.assign({}, o);
  const M = [
    { id: 'c1', user: 'alice', nick: 'Al' },
    { id: 'c2', user: 'bob', nick: '' },
    { id: 'c3', user: 'cara', nick: 'Cara', grace: true }, // a dropped socket the server still holds
    { id: 'c4' }, // no user: never counted
    null
  ];
  assert.deepStrictEqual(plain(callRoster(M, 'c1', 'zed')), { bob: 'bob', cara: 'Cara' }); // me by call id
  assert.deepStrictEqual(plain(callRoster(M, null, 'alice')), { bob: 'bob', cara: 'Cara' }); // me by name
  assert.deepStrictEqual(plain(callRoster(null, null, '')), {});
  assert.deepStrictEqual(plain(callRoster([{ id: 'x', user: 'hasOwnProperty' }], null, '')), {
    hasOwnProperty: 'hasOwnProperty'
  });
  const seen = callRoster(
    [
      { id: 'a', user: 'bob' },
      { id: 'b', user: 'cara' }
    ],
    null,
    ''
  );
  // live: a change as it happened
  let st = rosterStep(
    seen,
    callRoster(
      [
        { id: 'b', user: 'cara' },
        { id: 'd', user: 'dan' }
      ],
      null,
      ''
    ),
    true
  );
  assert.deepStrictEqual(st.joined, ['dan']);
  assert.deepStrictEqual(st.left, ['bob']);
  assert.deepStrictEqual(plain(st.seen), { cara: 'cara', dan: 'dan' });
  // found on a (re)connect: new people merged in silently, nobody dropped (a restarted server's call
  // comes back one resume at a time)
  st = rosterStep(seen, callRoster([{ id: 'd', user: 'dan' }], null, ''), false);
  assert.deepStrictEqual([st.joined, st.left], [[], []]);
  assert.deepStrictEqual(plain(st.seen), { bob: 'bob', cara: 'cara', dan: 'dan' });
  // a later live roster settles who went
  st = rosterStep(
    st.seen,
    callRoster(
      [
        { id: 'd', user: 'dan' },
        { id: 'b2', user: 'cara' }
      ],
      null,
      ''
    ),
    true
  );
  assert.deepStrictEqual([st.joined, st.left], [[], ['bob']]);
  // a new display name alone is no join
  st = rosterStep(
    seen,
    callRoster(
      [
        { id: 'a', user: 'bob', nick: 'B' },
        { id: 'b', user: 'cara' }
      ],
      null,
      ''
    ),
    true
  );
  assert.deepStrictEqual([st.joined, st.left, st.seen.bob], [[], [], 'B']);
  console.log('call roster pop-ups ok');
}
