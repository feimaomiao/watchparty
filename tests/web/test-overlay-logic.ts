import assert from 'node:assert';
import type { Box, CallMembers, Cam, EmoteMap, LinkLook, TileLook, Token } from '../../web/src/overlay/app.ts';
import {
  callButtonView,
  callRoster,
  moviePlaying,
  photoFileName,
  photoStatus,
  rosterStep
} from '../../web/src/overlay/call.ts';
import { gridLayout, linkNote, rotateCams, speakerCols, tileTrouble } from '../../web/src/overlay/cams.ts';
import {
  currentWord,
  emoteChangeLines,
  emoteSuggestions,
  filterEmotes,
  groupEmoteStacks,
  isEmoteOnly,
  pushRecent,
  tokenizeEmotes
} from '../../web/src/overlay/emotes.ts';
import { emoticonAcItems, emoticonList, emoticonToken } from '../../web/src/overlay/emoticons.ts';
import { cleanErrText, errSource, errStack } from '../../web/src/overlay/errors.ts';
import {
  asMine,
  gifKey,
  gifPath,
  gifTokens,
  gifWidth,
  klipyUrl,
  mergeEmotes,
  onlyGif
} from '../../web/src/overlay/gifs.ts';
import { messageLine, reactionView, shouldGroupMessage } from '../../web/src/overlay/messages.ts';
import {
  chatHeight,
  chatWidth,
  effectiveLayout,
  floatFrac,
  floatPlace,
  floatWidth
} from '../../web/src/overlay/places.ts';
import { flyBox, stageRects } from '../../web/src/overlay/stage.ts';
import {
  contentRect,
  snapScale,
  stickerBox,
  stickerCost,
  stickerFrac,
  toastDurationMs,
  toastShouldShow
} from '../../web/src/overlay/stickers.ts';
import {
  formatEpisode,
  mentionToken,
  mentionsMe,
  newMsgLabel,
  parseColor,
  parseCommand,
  replyExcerpt,
  splitLink,
  typingLabel
} from '../../web/src/overlay/words.ts';
import { cleanNick, displayName, validColor } from '../../web/src/shared/person.ts';
import type { EmoteGroup } from '../../web/src/overlay/emotes.ts';
import { dict, lookUp } from '../../web/src/shared/dict.ts';
import type { Gif, KlipyAttached, MemberView, MineAttached } from '../../web/src/shared/protocol.gen.ts';
import { loosely, there } from './typed.ts';

const none = <T>(): Record<string, T> => structuredClone(dict<T>());

assert.strictEqual(newMsgLabel(1), '1 new message');
assert.strictEqual(newMsgLabel(3), '3 new messages');
assert.deepStrictEqual(reactionView(['Alice', 'Bob'], 'Alice'), { count: 2, mine: true });
assert.deepStrictEqual(reactionView(['Bob'], 'Alice'), { count: 1, mine: false });
assert.deepStrictEqual(reactionView([], 'Alice'), { count: 0, mine: false });
assert.deepStrictEqual(reactionView(null, 'Alice'), { count: 0, mine: false });
const emap: EmoteMap = {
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
assert.deepStrictEqual(tokenizeEmotes('hi', none()), [{ type: 'text', value: 'hi' }]);
assert.deepStrictEqual(tokenizeEmotes(null, emap), [{ type: 'text', value: '' }]);
const _em: EmoteMap = {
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
assert.deepStrictEqual(currentWord('lol meo', 7), { word: 'meo', start: 4, end: 7 });
assert.deepStrictEqual(currentWord('hi ', 3), { word: '', start: 3, end: 3 });
assert.deepStrictEqual(currentWord('meow', 2), { word: 'me', start: 0, end: 2 });
const _ac: EmoteMap = {
  meow: { url: 'u1', srcset: 'u1 1x', zw: false },
  meowww: { url: 'u2', srcset: 'u2 1x', zw: false },
  creamy: { url: 'u3', srcset: 'u3 1x', zw: false }
};
assert.deepStrictEqual(
  emoteSuggestions(_ac, 'me', 8).map(function (s) {
    return s.name;
  }),
  ['meow', 'meowww']
);
assert.deepStrictEqual(
  emoteSuggestions(_ac, 'eam', 8).map(function (s) {
    return s.name;
  }),
  ['creamy']
);
assert.deepStrictEqual(
  emoteSuggestions(_ac, 'me', 1).map(function (s) {
    return s.name;
  }),
  ['meow']
);
assert.deepStrictEqual(emoteSuggestions(_ac, '', 8), []);
assert.deepStrictEqual(emoteSuggestions(null, 'x', 8), []);
assert.deepStrictEqual(emoteSuggestions(_ac, 'meow', 8)[0], { name: 'meow', url: 'u1', srcset: 'u1 1x' });
assert.deepStrictEqual(parseCommand('/nickname Foo'), { cmd: 'nick', arg: 'Foo' });
assert.deepStrictEqual(parseCommand('/nick Bar Baz'), { cmd: 'nick', arg: 'Bar Baz' });
assert.deepStrictEqual(parseCommand('/NICK x'), { cmd: 'nick', arg: 'x' });
assert.deepStrictEqual(parseCommand('/nickname'), { cmd: 'nick', arg: '' });
assert.deepStrictEqual(parseCommand('/nick   '), { cmd: 'nick', arg: '' });
assert.strictEqual(parseCommand('/nicknameabc'), null);
assert.strictEqual(parseCommand('hello /nick'), null);
assert.strictEqual(parseCommand('/me waves'), null);
assert.strictEqual(parseCommand('just text'), null);
assert.strictEqual(parseCommand(''), null);
assert.strictEqual(parseCommand(null), null);
assert.deepStrictEqual(parseCommand('/help'), { cmd: 'help', arg: '' });
assert.deepStrictEqual(parseCommand('/HELP'), { cmd: 'help', arg: '' });
assert.deepStrictEqual(parseCommand('/help please'), { cmd: 'help', arg: '' });
assert.strictEqual(parseCommand('/helping'), null);
assert.strictEqual(parseCommand('/shrug'), null);
assert.strictEqual(displayName('Bob', 'alice'), 'Bob');
assert.strictEqual(displayName('', 'alice'), 'alice');
assert.strictEqual(displayName('   ', 'alice'), 'alice');
assert.strictEqual(displayName(null, 'alice'), 'alice');
assert.strictEqual(displayName('Bob', ''), 'Bob');
assert.deepStrictEqual(parseCommand('/color #f0a'), { cmd: 'color', arg: '#f0a' });
assert.deepStrictEqual(parseCommand('/colour red'), { cmd: 'color', arg: 'red' });
assert.deepStrictEqual(parseCommand('/color'), { cmd: 'color', arg: '' });
assert.deepStrictEqual(parseCommand('/COLOR Blue'), { cmd: 'color', arg: 'Blue' });
assert.strictEqual(parseCommand('/colorblind'), null);
assert.strictEqual(parseColor('#f0a'), '#ff00aa');
assert.strictEqual(parseColor('#FF00AA'), '#ff00aa');
assert.strictEqual(parseColor('ff00aa'), '#ff00aa');
assert.strictEqual(parseColor('red'), '#ff4d4d');
assert.strictEqual(parseColor('  Teal '), '#1abc9c');
assert.strictEqual(parseColor(''), null);
assert.strictEqual(parseColor('notacolor'), null);
assert.strictEqual(parseColor('#12'), null);
assert.strictEqual(parseColor(null), null);
assert.strictEqual(validColor('#ff00aa'), '#ff00aa');
assert.strictEqual(validColor('#FF00AA'), '#FF00AA');
assert.strictEqual(validColor('#fff'), '');
assert.strictEqual(validColor('red'), '');
assert.strictEqual(validColor(''), '');
assert.strictEqual(validColor(null), '');
assert.strictEqual(cleanNick('  Al\nly\t '), 'Ally');
assert.strictEqual(cleanNick('x'.repeat(100)), 'x'.repeat(64));
assert.strictEqual(cleanNick('a'.repeat(63) + '\u{1f600}\u{1f600}'), 'a'.repeat(63) + '\u{1f600}');
assert.strictEqual(cleanNick(null), '');

assert.strictEqual(formatEpisode({ season: 1, episode: 5, title: 'The Reveal' }), 'S01E05 · The Reveal');
assert.strictEqual(formatEpisode({ season: 1, episode: 5 }), 'S01E05');
assert.strictEqual(formatEpisode({ season: 12, episode: 134, title: 'X' }), 'S12E134 · X');
assert.strictEqual(formatEpisode({ title: 'A Movie' }), 'A Movie');
assert.strictEqual(formatEpisode({ season: 1, episode: 5, title: '' }), 'S01E05');
assert.strictEqual(formatEpisode({}), '');
assert.strictEqual(formatEpisode(null), '');
assert.strictEqual(formatEpisode({ season: null, episode: 5, title: 'T' }), 'T');

assert.strictEqual(typingLabel([]), '');
assert.strictEqual(typingLabel(['Ann']), 'Ann is typing…');
assert.strictEqual(typingLabel(['Ann', 'Bo']), 'Ann and Bo are typing…');
assert.strictEqual(typingLabel(['Ann', 'Bo', 'Cy']), 'Several people are typing…');
assert.strictEqual(typingLabel(['Ann', '', 'Cy']), 'Ann and Cy are typing…');
assert.strictEqual(typingLabel(null), '');
function E(name: string, zw = false): Token {
  return { type: 'emote', name, url: name + 'U', srcset: name + 'S', zw };
}
function W(): Token {
  return { type: 'text', value: ' ' };
}
function T(v: string): Token {
  return { type: 'text', value: v };
}
function EM(name: string, char = '', label = ''): Token {
  return { type: 'emoji', name, char, label };
}
function stack(g: EmoteGroup | undefined) {
  if (g?.type !== 'stack') throw new Error('no stack: ' + g?.type);
  return g;
}
assert.deepStrictEqual(groupEmoteStacks([E('Dance'), W(), E('RainTime', true)]), [
  {
    type: 'stack',
    base: { name: 'Dance', url: 'DanceU', srcset: 'DanceS' },
    overlays: [{ name: 'RainTime', url: 'RainTimeU', srcset: 'RainTimeS' }]
  }
]);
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
assert.deepStrictEqual(groupEmoteStacks([E('RainTime', true)]), [
  { type: 'stack', base: { name: 'RainTime', url: 'RainTimeU', srcset: 'RainTimeS' }, overlays: [] }
]);
assert.deepStrictEqual(groupEmoteStacks([T('hi'), W(), E('RainTime', true)]), [
  { type: 'text', value: 'hi' },
  { type: 'text', value: ' ' },
  { type: 'stack', base: { name: 'RainTime', url: 'RainTimeU', srcset: 'RainTimeS' }, overlays: [] }
]);
assert.deepStrictEqual(groupEmoteStacks([E('Dance'), W(), E('Wow')]), [
  { type: 'stack', base: { name: 'Dance', url: 'DanceU', srcset: 'DanceS' }, overlays: [] },
  { type: 'text', value: ' ' },
  { type: 'stack', base: { name: 'Wow', url: 'WowU', srcset: 'WowS' }, overlays: [] }
]);
assert.deepStrictEqual(groupEmoteStacks([E('Dance'), W(), E('RainTime', true), W(), T('cool')]), [
  {
    type: 'stack',
    base: { name: 'Dance', url: 'DanceU', srcset: 'DanceS' },
    overlays: [{ name: 'RainTime', url: 'RainTimeU', srcset: 'RainTimeS' }]
  },
  { type: 'text', value: ' ' },
  { type: 'text', value: 'cool' }
]);
assert.deepStrictEqual(groupEmoteStacks([{ type: 'text', value: '' }]), [{ type: 'text', value: '' }]);
assert.deepStrictEqual(groupEmoteStacks([]), []);
assert.deepStrictEqual(groupEmoteStacks(null), []);
assert.deepStrictEqual(groupEmoteStacks(undefined), []);
assert.deepStrictEqual(loosely(groupEmoteStacks, 'x'), []);

const _m = function (names: string[]) {
  const o: EmoteMap = none();
  for (const n of names) o[n] = { url: 'u', srcset: 'u 1x', zw: false };
  return o;
};
assert.deepStrictEqual(emoteChangeLines(_m(['A']), _m(['A'])), []);
assert.deepStrictEqual(emoteChangeLines(_m(['A']), _m(['A', 'B'])), ['— emotes added: B —']);
assert.deepStrictEqual(emoteChangeLines(_m(['A', 'B']), _m(['A'])), ['— emotes removed: B —']);
assert.deepStrictEqual(emoteChangeLines(_m(['A', 'B']), _m(['A', 'C'])), [
  '— emotes added: C —',
  '— emotes removed: B —'
]);
assert.deepStrictEqual(emoteChangeLines(none(), _m(['B', 'A'])), ['— emotes added: A, B —']);
assert.deepStrictEqual(emoteChangeLines(_m(['A']), none()), ['— emotes removed: A —']);
assert.deepStrictEqual(emoteChangeLines(none(), _m(['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8'])), [
  '— emotes added: a1, a2, a3, a4, a5, a6 (+2 more) —'
]);
assert.deepStrictEqual(emoteChangeLines(_m(['b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'b7']), none()), [
  '— emotes removed: b1, b2, b3, b4, b5, b6 (+1 more) —'
]);
assert.deepStrictEqual(emoteChangeLines(none(), _m(['x1', 'x2', 'x3']), 2), ['— emotes added: x1, x2 (+1 more) —']);
assert.deepStrictEqual(emoteChangeLines(_m(['toString']), _m(['toString'])), []);
assert.deepStrictEqual(emoteChangeLines(none(), _m(['toString'])), ['— emotes added: toString —']);
assert.deepStrictEqual(emoteChangeLines(null, null), []);
assert.deepStrictEqual(emoteChangeLines(null, _m(['A'])), ['— emotes added: A —']);

assert.strictEqual(mentionsMe('hey Alice look', ['Alice']), true);
assert.strictEqual(mentionsMe('hey @alice look', ['Alice']), true);
assert.strictEqual(mentionsMe('Alice: hi', ['Alice']), true);
assert.strictEqual(mentionsMe('Alice', ['Alice']), true);
assert.strictEqual(mentionsMe('malice in wonderland', ['Alice']), false);
assert.strictEqual(mentionsMe('Alicerules', ['Alice']), false);
assert.strictEqual(mentionsMe('hi bob', ['Alice', 'Bob']), true);
assert.strictEqual(mentionsMe('nobody home', ['Alice']), false);
assert.strictEqual(mentionsMe('hi Big Bob', ['Big Bob']), true);
assert.strictEqual(mentionsMe('anything', []), false);
assert.strictEqual(mentionsMe('anything', null), false);
assert.strictEqual(mentionsMe(null, ['Alice']), false);
assert.strictEqual(mentionsMe('a.b matched?', ['a.b']), true);
assert.strictEqual(mentionsMe('axb', ['a.b']), false);
assert.strictEqual(mentionToken('@Alice', ['Alice']), true);
assert.strictEqual(mentionToken('Alice:', ['Alice']), true);
assert.strictEqual(mentionToken('alice', ['Alice']), true);
assert.strictEqual(mentionToken('malice', ['Alice']), false);
assert.strictEqual(mentionToken('@', ['Alice']), false);
assert.strictEqual(mentionToken('', ['Alice']), false);
assert.strictEqual(mentionToken('Alice', []), false);

{
  const said = {
    id: '1',
    user: 'alice',
    nick: '',
    color: '',
    text: 'hi',
    item: '',
    replyTo: null,
    reactions: none<string[]>(),
    ts: new Date(2026, 0, 2, 21, 4, 37).getTime() / 1000
  };
  const line = messageLine(said, null);
  assert.ok(line.time.includes('04') && !line.time.includes('37'), line.time);
  assert.ok(line.tip.includes('37'), line.tip);
  assert.strictEqual(messageLine({ ...said, item: 'S1E1 · Pilot' }, null).tip, 'S1E1 · Pilot');
  assert.strictEqual(messageLine({ ...said, ts: 0 }, null).time, '');
}

const _p = { user: 'alice', name: 'Alice', ts: 1000 };
assert.strictEqual(shouldGroupMessage(_p, { user: 'alice', name: 'Alice', ts: 1010 }, 300), true);
assert.strictEqual(shouldGroupMessage(_p, { user: 'alice', name: 'Alice', ts: 1300 }, 300), true);
assert.strictEqual(shouldGroupMessage(_p, { user: 'alice', name: 'Alice', ts: 1301 }, 300), false);
assert.strictEqual(shouldGroupMessage(_p, { user: 'bob', name: 'Bob', ts: 1010 }, 300), false);
assert.strictEqual(shouldGroupMessage(_p, { user: 'alice', name: 'Ally', ts: 1010 }, 300), false);
assert.strictEqual(shouldGroupMessage(_p, { user: 'alice', name: 'Alice', ts: 900 }, 300), false);
assert.strictEqual(shouldGroupMessage(null, { user: 'alice', name: 'Alice', ts: 1010 }, 300), false);
assert.strictEqual(shouldGroupMessage(_p, null, 300), false);
assert.strictEqual(shouldGroupMessage({ user: '', name: '', ts: 1000 }, { user: '', name: '', ts: 1010 }, 300), false);

assert.deepStrictEqual(splitLink('https://ex.com/a'), { pre: '', url: 'https://ex.com/a', post: '' });
assert.deepStrictEqual(splitLink('http://ex.com'), { pre: '', url: 'http://ex.com', post: '' });
assert.deepStrictEqual(splitLink('https://ex.com/a.'), { pre: '', url: 'https://ex.com/a', post: '.' });
assert.deepStrictEqual(splitLink('https://ex.com/a),'), { pre: '', url: 'https://ex.com/a', post: '),' });
assert.deepStrictEqual(splitLink('(https://ex.com/a)'), { pre: '(', url: 'https://ex.com/a', post: ')' });
assert.deepStrictEqual(splitLink('https://ex.com/Foo_(bar)'), { pre: '', url: 'https://ex.com/Foo_(bar)', post: '' });
assert.strictEqual(splitLink('javascript:alert(1)'), null);
assert.strictEqual(splitLink('data:text/html,<script>'), null);
assert.strictEqual(splitLink('ftp://ex.com/a'), null);
assert.strictEqual(splitLink('ex.com'), null);
assert.strictEqual(splitLink('http://'), null);
assert.strictEqual(splitLink('hello'), null);
assert.strictEqual(splitLink(''), null);
assert.strictEqual(splitLink(null), null);
assert.deepStrictEqual(splitLink('javascript:https://ex.com'), { pre: 'javascript:', url: 'https://ex.com', post: '' });

assert.deepStrictEqual(pushRecent([], 'A', 3), ['A']);
assert.deepStrictEqual(pushRecent(['A', 'B'], 'C', 3), ['C', 'A', 'B']);
assert.deepStrictEqual(pushRecent(['A', 'B'], 'B', 3), ['B', 'A']);
assert.deepStrictEqual(pushRecent(['A', 'B', 'C'], 'D', 3), ['D', 'A', 'B']);
assert.deepStrictEqual(pushRecent(null, 'A', 3), ['A']);
assert.deepStrictEqual(pushRecent(['A', 1, null, 'B'], 'C', 5), ['C', 'A', 'B']);
assert.deepStrictEqual(pushRecent(['A'], '', 3), ['A']);

assert.strictEqual(isEmoteOnly([E('Dance')]), true);
assert.strictEqual(isEmoteOnly([E('Dance'), W(), E('Wow')]), true);
assert.strictEqual(isEmoteOnly([E('Dance'), W(), T('nice')]), false);
assert.strictEqual(isEmoteOnly([T('hi')]), false);
assert.strictEqual(isEmoteOnly([]), false);
assert.strictEqual(isEmoteOnly([T(' ')]), false);
assert.strictEqual(isEmoteOnly([E('a'), E('b'), E('c')], 2), false);
assert.strictEqual(isEmoteOnly([E('a'), E('b')], 2), true);
assert.strictEqual(isEmoteOnly(null), false);

assert.deepStrictEqual(emoticonToken(':)'), { type: 'emoji', name: ':)', char: '\u{1F642}', label: 'smile' });
assert.deepStrictEqual(emoticonToken('<3'), { type: 'emoji', name: '<3', char: '❤️', label: 'heart' });
assert.strictEqual(there(emoticonToken(':D')).char, '\u{1F604}');
assert.strictEqual(there(emoticonToken(':P')).char, there(emoticonToken(':p')).char);
assert.strictEqual(emoticonToken('nope'), null);
assert.strictEqual(emoticonToken(''), null);
assert.strictEqual(emoticonToken(null), null);
assert.strictEqual(emoticonToken(undefined), null);
assert.strictEqual(there(emoticonToken('xD')).char, '\u{1F606}');
assert.strictEqual(emoticonToken('xd'), null);
assert.strictEqual(emoticonToken('constructor'), null);
assert.strictEqual(emoticonToken('__proto__'), null);
assert.strictEqual(emoticonToken('toString'), null);

const _ovr: EmoteMap = { ':)': { url: 'ovr', srcset: 'ovr 1x', zw: false } };
assert.deepStrictEqual(tokenizeEmotes(':)', _ovr), [
  { type: 'emote', name: ':)', url: 'ovr', srcset: 'ovr 1x', zw: false }
]);
assert.deepStrictEqual(tokenizeEmotes(':)', none()), [EM(':)', '\u{1F642}', 'smile')]);
assert.deepStrictEqual(tokenizeEmotes('hi <3', none()), [T('hi'), W(), EM('<3', '❤️', 'heart')]);
assert.deepStrictEqual(tokenizeEmotes('hi <3', null), [T('hi'), W(), EM('<3', '❤️', 'heart')]);
assert.deepStrictEqual(tokenizeEmotes('2<3', none()), [T('2<3')]);
assert.deepStrictEqual(tokenizeEmotes('x:)y', none()), [T('x:)y')]);
assert.deepStrictEqual(tokenizeEmotes('http://a.b/c:D', none()), [T('http://a.b/c:D')]);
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

assert.deepStrictEqual(groupEmoteStacks([EM(':)', 'a', 'smile')]), [
  { type: 'emoji', name: ':)', char: 'a', label: 'smile' }
]);
assert.notStrictEqual(there(groupEmoteStacks([EM(':)', 'a', 'smile')])[0]).type, 'text');
const _gz = groupEmoteStacks([EM('<3', 'h', 'heart'), W(), E('RainTime', true)]);
assert.deepStrictEqual(
  _gz.map(function (g) {
    return g.type;
  }),
  ['emoji', 'text', 'stack']
);
assert.deepStrictEqual(stack(_gz[2]).overlays, []);
const _gz2 = groupEmoteStacks([E('base'), E('ov', true), EM(':)', 'a', 'smile')]);
assert.strictEqual(_gz2.length, 2);
assert.strictEqual(stack(_gz2[0]).overlays.length, 1);
assert.strictEqual(_gz2[1]?.type, 'emoji');

assert.strictEqual(isEmoteOnly([EM(':)', 'a', 'smile')]), true);
assert.strictEqual(isEmoteOnly([EM(':)', 'a', 'smile'), W(), E('Dance')]), true);
assert.strictEqual(isEmoteOnly([EM(':)', 'a', 'smile'), W(), T('nice')]), false);
assert.strictEqual(isEmoteOnly([EM('a'), EM('b'), EM('c')], 2), false);

const names = (list: { name: string }[]) => list.map(e => e.name);
const listed: [query: string, want: string[]][] = [
  ['<3', ['<3']],
  ['heart', ['<3', '</3']],
  ['HEART', ['<3', '</3']],
  [':P', [':P']],
  ['tongue', [':P', ':-P', ':p', ';P']],
  ['zzz', []]
];
for (const [q, want] of listed) assert.deepStrictEqual(names(emoticonList(q, 0)), want, q);
assert.strictEqual(emoticonList('', 0).length > 20, true);
assert.strictEqual(emoticonList('', 3).length, 3);
assert.deepStrictEqual(emoticonList(null, 0), emoticonList('', 0));
assert.deepStrictEqual(emoticonList('<3', 0)[0], { name: '<3', char: '❤️', label: 'heart' });

const completed: [query: string | null, want: string[]][] = [
  [':-', [':-)', ':-(', ':-D', ':-P']],
  ['<', ['<3', '</3']],
  [';', [';)', ';-)', ';P']],
  [':', [':)', ':-)', ':(', ':-(', ':D', ':-D', ':P', ':-P']],
  [':)', []],
  ['<3', []],
  ['D', []],
  ['x', []],
  ['B', []],
  ['', []],
  [null, []],
  [':zz', []]
];
for (const [q, want] of completed) assert.deepStrictEqual(names(emoticonAcItems(q, 8)), want, String(q));
assert.strictEqual(emoticonAcItems(':', 3).length, 3);
assert.strictEqual(emoticonAcItems('<', 8)[0]?.char, '❤️');

assert.strictEqual(replyExcerpt('  hello\n\nworld  '), 'hello world');
assert.strictEqual(replyExcerpt('a\x01b'), 'a b');
const _long = replyExcerpt('a'.repeat(200));
assert.strictEqual(_long.length, 120);
assert.ok(_long.endsWith('…'));
const _emoji = replyExcerpt('😀'.repeat(130));
assert.strictEqual(Array.from(_emoji).length, 120);
assert.ok(_emoji.endsWith('…') && !/[\uD800-\uDBFF]$/.test(_emoji.slice(0, -1)));
assert.strictEqual(replyExcerpt(null), '');
assert.strictEqual(replyExcerpt(12), '12');
const _wsBoundary = replyExcerpt('a'.repeat(118) + ' ' + 'b'.repeat(10));
assert.strictEqual(_wsBoundary, 'a'.repeat(118) + '…');
assert.strictEqual(_wsBoundary.length, 119);

const _prev = { user: 'bob', name: 'Bob', ts: 100 };
assert.strictEqual(shouldGroupMessage(_prev, { user: 'bob', name: 'Bob', ts: 120 }, 300), true);
assert.strictEqual(shouldGroupMessage(_prev, { user: 'bob', name: 'Bob', ts: 120, reply: true }, 300), false);

console.log('overlay logic OK');

const member = (id: string, user: string, more?: Partial<MemberView>): MemberView => ({
  ...{ id, user, nick: '', cam: false, mic: false, grace: false, photos: false },
  ...more
});
{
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
  const S = (o: Partial<CallMembers>): CallMembers => ({ inCall: false, members: [], ...o });
  const M = (n: number) => Array.from({ length: n }, (_, i) => member('c' + i, 'u' + i));
  const V = (snap: CallMembers | null) => {
    const v = callButtonView(snap),
      n = /\d+/.exec(v.text);
    return [v.state, v.disabled, n && +n[0]];
  };
  assert.deepStrictEqual(V(null), ['hidden', true, null]);
  assert.deepStrictEqual(V(S({})), ['idle', false, null]);
  assert.deepStrictEqual(V(S({ members: M(2) })), ['live', false, 2]);
  assert.deepStrictEqual(V(S({ members: M(12) })), ['live', false, 12]);
  assert.deepStrictEqual(V(S({ inCall: true, members: M(3) })), ['in', false, null]);
  console.log('call UI helpers ok');
}

{
  const L = (chat: boolean, chatMode: string, videoMode: string, pure = false) => ({
    chat,
    chatMode,
    videoMode,
    chatFloat: chat && chatMode === 'float',
    pure
  });
  assert.deepStrictEqual(
    effectiveLayout({ chatMode: 'float', videoMode: 'sidebar', chat: true }, true),
    L(true, 'float', 'sidebar')
  );
  assert.deepStrictEqual(
    effectiveLayout({ chatMode: 'sidebar', videoMode: 'float', chat: true }, true),
    L(true, 'sidebar', 'float')
  );
  assert.deepStrictEqual(
    effectiveLayout({ chatMode: 'float', videoMode: 'float', chat: false }, true),
    L(false, 'float', 'float')
  );
  assert.deepStrictEqual(
    effectiveLayout({ chatMode: 'float', videoMode: 'float', chat: false }, false),
    L(true, 'float', 'float')
  );
  assert.deepStrictEqual(
    effectiveLayout({ chatMode: 'theater', videoMode: 'split' }, true),
    L(true, 'sidebar', 'sidebar')
  );
  assert.deepStrictEqual(effectiveLayout(null, true), L(true, 'sidebar', 'sidebar'));
  assert.deepStrictEqual(
    effectiveLayout({ chatMode: 'float', videoMode: 'float', chat: true, pure: true }, true),
    L(true, 'float', 'float', true)
  );
  assert.deepStrictEqual(
    effectiveLayout({ chatMode: 'sidebar', videoMode: 'sidebar', pure: true }, false),
    L(true, 'sidebar', 'sidebar', false)
  );
  assert.deepStrictEqual(floatPlace(0, 0, 320, 200, 1280, 800), { left: 8, top: 8 });
  assert.deepStrictEqual(floatPlace(1, 1, 320, 200, 1280, 800), { left: 952, top: 592 });
  assert.deepStrictEqual(floatPlace(5, -2, 320, 200, 1280, 800), { left: 952, top: 8 });
  assert.deepStrictEqual(loosely(floatPlace, 'x', undefined, 320, 200, 1280, 800), { left: 8, top: 8 });
  assert.deepStrictEqual(floatPlace(1, 1, 2000, 900, 1280, 800), { left: 8, top: 8 });
  const fr = floatFrac(952, 592, 320, 200, 1280, 800);
  assert.deepStrictEqual(fr, { fx: 1, fy: 1 });
  assert.deepStrictEqual(floatPlace(fr.fx, fr.fy, 320, 200, 1920, 1080), { left: 1592, top: 872 });
  const mid = floatFrac(480, 300, 320, 200, 1280, 800);
  const back = floatPlace(mid.fx, mid.fy, 320, 200, 1280, 800);
  assert.deepStrictEqual(back, { left: 480, top: 300 });
  assert.deepStrictEqual(floatFrac(0, 0, 1280, 800, 1280, 800), { fx: 0, fy: 0 });
  assert.deepStrictEqual(floatPlace(0, 0, 320, 200, 950, 800, 330), { left: 338, top: 8 });
  assert.deepStrictEqual(floatPlace(1, 0, 320, 200, 950, 800, 330), { left: 952, top: 8 });
  assert.deepStrictEqual(floatFrac(338, 8, 320, 200, 950, 800, 330), { fx: 0, fy: 0 });
  const mid2 = floatFrac(600, 300, 320, 200, 950, 800, 330);
  assert.deepStrictEqual(floatPlace(mid2.fx, mid2.fy, 320, 200, 950, 800, 330), { left: 600, top: 300 });
  const sizes: [f: typeof floatWidth, win: number][] = [
    [floatWidth, 1280],
    [chatWidth, 1440],
    [chatHeight, 900]
  ];
  for (const [f, win] of sizes) {
    const def = f(undefined, win),
      lo = f(1, win),
      hi = f(1e6, win);
    assert.ok(lo < def && def < hi && hi <= win && f(def, win) === def, `${f.name}: ${lo} ${def} ${hi}`);
  }
  console.log('ok  layout helpers');
}
{
  const copy = structuredClone;
  const cam = (id: string, speaking = false): Cam => ({ id, user: id.toUpperCase(), speaking });
  const five = ['a', 'b', 'c', 'd', 'e'].map(x => cam(x));
  let r = rotateCams(five, { max: 3 }, null, 0);
  assert.deepStrictEqual(
    [r.shown, r.extra],
    [
      ['a', 'b', 'c'],
      ['d', 'e']
    ]
  );
  assert.deepStrictEqual(rotateCams(five, { max: 0 }, null, 0).shown, ['a', 'b', 'c', 'd', 'e']);
  r = rotateCams(five, { max: 1, pick: { E: 'pin', D: 'pin', A: 'hide' } }, null, 0);
  assert.deepStrictEqual(r.shown, ['d', 'e']);
  assert.deepStrictEqual(r.extra, ['a', 'b', 'c']);
  r = rotateCams(five, { max: 2, pick: { A: 'hide' } }, null, 0);
  assert.deepStrictEqual(r.shown, ['b', 'c']);
  let st = rotateCams(five, { max: 2 }, null, 0).st;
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
  const blipD = five.map(x => (x.id === 'd' ? cam('d', true) : x));
  r = rotateCams(blipD, { max: 2 }, st, 30000);
  st = r.st;
  r = rotateCams(five, { max: 2 }, st, 31000);
  st = r.st;
  assert.deepStrictEqual(r.shown, ['a', 'e']);
  let s2 = rotateCams(five, { max: 1 }, null, 0).st;
  const talkB = five.map(x => (x.id === 'b' ? cam('b', true) : x));
  s2 = rotateCams(talkB, { max: 1 }, s2, 10000).st;
  s2 = rotateCams(talkB, { max: 1 }, s2, 11600).st;
  assert.deepStrictEqual({ ...s2.on }, { b: 11600 });
  const talkC = five.map(x => (x.id === 'c' ? cam('c', true) : x));
  s2 = rotateCams(talkC, { max: 1 }, s2, 12000).st;
  r = rotateCams(talkC, { max: 1 }, s2, 14000);
  assert.deepStrictEqual(r.shown, ['b'], 'b keeps its slot until 21.6 s');
  r = rotateCams(talkC, { max: 1 }, r.st, 21700);
  assert.deepStrictEqual(r.shown, ['c']);
  r = rotateCams(five, { max: 1 }, rotateCams(five, { max: 3 }, { last: { c: 50 }, on: none() }, 100).st, 200);
  assert.deepStrictEqual(r.shown, ['c']);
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
  assert.deepStrictEqual(copy(rotateCams([], { max: 3, speaker: true }, null, 0)), {
    shown: [],
    extra: [],
    large: null,
    st: { talk: none(), last: none(), on: none(), large: null, largeSince: 0 }
  });
  const frozen = copy(st);
  rotateCams(talkE, { max: 1 }, st, 99999);
  assert.deepStrictEqual(copy(st), frozen);
  assert.deepStrictEqual([1, 2, 3, 4, 9].map(speakerCols), [1, 1, 2, 3, 3]);
  console.log('ok  camera rotation');
}

{
  assert.strictEqual(snapScale(1.13), 1.25);
  assert.strictEqual(snapScale(0.1), 0.5);
  assert.strictEqual(snapScale(7), 2);
  assert.strictEqual(snapScale('x'), 1);
  assert.strictEqual(stickerCost(2), 4);
  assert.strictEqual(stickerCost(0.5), 0.25);
  assert.deepStrictEqual(contentRect({ left: 0, top: 0, width: 1920, height: 1200 }, 1920, 1080), {
    left: 0,
    top: 60,
    width: 1920,
    height: 1080
  });
  assert.deepStrictEqual(contentRect({ left: 5, top: 6, width: 100, height: 50 }, 0, 0), {
    left: 5,
    top: 6,
    width: 100,
    height: 50
  });
  const pic = { left: 100, top: 50, width: 1000, height: 500 };
  let b = stickerBox(pic, 0.5, 0.5, 1);
  assert.deepStrictEqual(b, { left: 575, top: 275, size: 50 });
  b = stickerBox(pic, 1, 1, 2);
  assert.deepStrictEqual(b, { left: 1000, top: 450, size: 100 });
  b = stickerBox(pic, 0, 0, 1);
  assert.deepStrictEqual(b, { left: 100, top: 50, size: 50 });
  assert.deepStrictEqual(stickerFrac(pic, 600, 300), { x: 0.5, y: 0.5 });
  assert.strictEqual(stickerFrac(pic, 50, 300), null);
  assert.strictEqual(stickerFrac(null, 1, 1), null);
  const dur = [0, 50, 500, 5000].map(n => toastDurationMs('x'.repeat(n)));
  const [d0 = NaN, d1 = NaN, d2 = NaN, d3 = NaN] = dur;
  assert.ok(d0 >= 3000 && d0 < d1 && d1 < d2 && d2 === d3, String(dur));
  const m = { user: 'Bob', text: 'hi' };
  assert.strictEqual(toastShouldShow(m, 'Alice', false), true);
  assert.strictEqual(toastShouldShow(m, 'Bob', false), false);
  assert.strictEqual(toastShouldShow(m, 'Alice', true), false);
  assert.strictEqual(toastShouldShow({ user: 'Bob', text: '  ' }, 'Alice', false), false);
}
{
  const ok: LinkLook = {
    state: 'connected',
    hasVideo: true,
    grace: false,
    badMs: null,
    stillMs: 200,
    quietMs: 100,
    slowMs: null,
    retryMs: 15000,
    held: false
  };
  const N = (o: Partial<LinkLook>, shown = 60000) => {
    const n = linkNote({ ...ok, ...o }, shown);
    return (n.over ? '^' : '') + n.text;
  };
  const notes: [look: Partial<LinkLook>, want: string][] = [
    [{}, ''],
    [{ state: 'connecting' }, 'Connecting…'],
    [{ state: 'disconnected', badMs: 1000 }, 'Connection lost. Reconnecting…'],
    [{ state: 'disconnected', badMs: 6500 }, 'Connection lost. Reconnecting… A fresh try in 8 s'],
    [{ state: 'failed', badMs: 14800 }, 'Connection lost. Reconnecting…'],
    [{ state: 'disconnected', badMs: 6500, grace: true }, 'They lost the connection. Waiting for them…'],
    [{ held: true, hasVideo: false, stillMs: null }, 'Camera paused to protect the movie'],
    [{ hasVideo: false, stillMs: 1500 }, ''],
    [{ hasVideo: false, stillMs: 5200, quietMs: 5200 }, '^Nothing is coming through. Waiting… 5 s'],
    [{ hasVideo: false, stillMs: 5200, quietMs: 300 }, '^Picture stopped, the sound still works… 5 s'],
    [{ hasVideo: false, stillMs: 90000, quietMs: 300 }, 'Camera paused'],
    [{ hasVideo: false, stillMs: null }, 'Camera paused'],
    [{ slowMs: 2000 }, ''],
    [{ slowMs: 6000 }, '^Weak connection: the picture is slow']
  ];
  for (const [o, want] of notes) assert.strictEqual(N(o), want, JSON.stringify(o));
  assert.strictEqual(N({ held: true, hasVideo: false }, 1000), '', 'one that just came into the rotation: no alarm');
}
{
  const ok: TileLook = {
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
  const T = (o: Partial<TileLook>) => tileTrouble({ ...ok, ...o });
  assert.deepStrictEqual(T({}), []);
  assert.deepStrictEqual(T({ connected: false }), ['detached']);
  assert.deepStrictEqual(T({ hidden: true }), ['hidden']);
  assert.deepStrictEqual(T({ w: 0, h: 0 }), ['zero-size']);
  assert.deepStrictEqual(T({ left: 1300, right: 1620 }), ['offscreen']);
  assert.deepStrictEqual(T({ top: -300, bottom: -120 }), ['offscreen']);
  assert.deepStrictEqual(T({ srcOk: false }), ['no-stream']);
  assert.deepStrictEqual(T({ paused: true }), ['paused']);
  assert.deepStrictEqual(T({ frames: 60, lastFrames: 60 }), ['stuck']);
  assert.deepStrictEqual(T({ frames: null, lastFrames: null }), []);
  assert.deepStrictEqual(T({ frames: 5, lastFrames: null }), []);
}

{
  const inside = (r: Box, W: number, H: number) =>
    r.left >= 0 && r.top >= 0 && r.left + r.width <= W && r.top + r.height <= H;
  const overlap = (a: Box, b: Box) =>
    a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height;
  const ok169 = (r: Box) => Math.abs(r.width / r.height - 16 / 9) < 0.02;
  const middle = (r: Box | undefined) => there(r).left + there(r).width / 2;
  assert.deepStrictEqual(stageRects(0, 1600, 900, false), []);
  assert.deepStrictEqual(stageRects(2, 0, 900, false), []);
  const one = stageRects(1, 1600, 900, false);
  assert.strictEqual(one.length, 1);
  assert.strictEqual(one[0]?.height, 876);
  assert.ok(Math.abs(middle(one[0]) - 800) <= 1, 'centred');
  const windows: [people: number, width: number, height: number][] = [
    [2, 1600, 900],
    [3, 1600, 900],
    [4, 1600, 900],
    [6, 1280, 720],
    [5, 800, 1000]
  ];
  for (const [n, W, H] of windows) {
    const rs = stageRects(n, W, H, false);
    assert.strictEqual(rs.length, n);
    rs.forEach((r, i) => {
      assert.ok(inside(r, W, H), 'inside ' + n);
      assert.ok(ok169(r), '16:9 ' + n);
      rs.slice(i + 1).forEach(q => assert.ok(!overlap(r, q), 'apart ' + n));
    });
  }
  const two = stageRects(2, 1600, 900, false);
  assert.strictEqual(there(two[0]).top, two[1]?.top, 'two side by side');
  const three = stageRects(3, 1600, 900, false);
  assert.ok(Math.abs(middle(three[2]) - 800) <= 1, 'short last row centred');
  const sp = stageRects(4, 1600, 900, true);
  assert.strictEqual(sp.length, 4);
  const large = there(sp[0]),
    strip = there(sp[1]);
  assert.ok(large.height > strip.height * 3, 'large picture');
  assert.ok(
    sp.slice(1).every(r => r.top >= large.top + large.height && r.top === strip.top),
    'strip below, one row'
  );
  sp.forEach((r, i) => {
    assert.ok(inside(r, 1600, 900));
    sp.slice(i + 1).forEach(q => assert.ok(!overlap(r, q)));
  });
  assert.deepStrictEqual(stageRects(1, 1600, 900, true), one, 'speaker view of one = just them');
  const from = { left: 1000, top: 200, width: 320, height: 180 },
    to = { left: 10, top: 20, width: 1280, height: 720 };
  assert.deepStrictEqual(flyBox(from, to, 0), from);
  assert.deepStrictEqual(flyBox(from, to, -1), from);
  assert.deepStrictEqual(flyBox(from, to, 1), to);
  assert.deepStrictEqual(flyBox(from, to, 7), to);
  const half = flyBox(from, to, 0.5);
  assert.ok(half.left < 505 && half.left > 10 && half.width > 800 && half.width < 1280, 'over half way at half time');
  assert.ok(Math.abs(half.width / half.height - 16 / 9) < 0.001, 'the shape is kept');
  assert.deepStrictEqual(
    [{ paused: false, ended: false }, { paused: true, ended: false }, { paused: false, ended: true }, null].map(
      moviePlaying
    ),
    [true, false, false, false]
  );
  assert.strictEqual(photoFileName('Bob', new Date(2026, 9, 10, 22, 15, 2)), 'watchparty-Bob-20261010-221502.jpg');
  assert.strictEqual(photoFileName('../a b?', new Date(2026, 0, 2, 3, 4, 5)), 'watchparty-a-b-20260102-030405.jpg');
  assert.strictEqual(photoFileName('', new Date(2026, 0, 2, 3, 4, 5)), 'watchparty-call-20260102-030405.jpg');
  const ready = photoStatus({ mine: true, allOn: true, off: [] }, true, true),
    waiting = photoStatus({ mine: true, allOn: false, off: ['Bob', 'Cara'] }, true, true),
    mineOff = photoStatus({ mine: false, allOn: false, off: ['Bob'] }, true, false),
    alone = photoStatus({ mine: true, allOn: false, off: [] }, true, true);
  assert.ok(/everyone/i.test(ready), ready);
  assert.ok(/Bob, Cara/.test(waiting), waiting);
  assert.ok(/for you/.test(mineOff) && /Bob/.test(mineOff), mineOff);
  assert.ok(alone && !/Bob/.test(alone) && alone !== ready, alone);
  assert.strictEqual(photoStatus(null, false, false), '');
}

{
  const emoji = String.fromCodePoint(0x1f600);
  const cut = cleanNick('x'.repeat(63) + emoji + 'tail');
  assert.strictEqual(cut, 'x'.repeat(63) + emoji);
  assert.ok(!/[\uD800-\uDBFF]$/.test(cleanNick('x'.repeat(64) + emoji)));
  assert.strictEqual(cleanNick('abc'), 'abc');
  assert.strictEqual(cleanNick(null), '');
}
{
  assert.strictEqual(mentionToken('José', ['José']), true);
  assert.strictEqual(mentionToken('@josé!', ['José']), true);
  assert.strictEqual(mentionsMe('hola José', ['Jos']), false);
  assert.strictEqual(mentionsMe('hola José!', ['José']), true);
  assert.strictEqual(mentionsMe('Привет Иван', ['иван']), true);
  assert.strictEqual(mentionsMe('Иванов', ['Иван']), false);
}
console.log('review 2026-10-10 overlay helpers ok');

{
  const B = 'https://watchparty.example.ts.net';
  assert.strictEqual(errSource(B + '/local-copy.js', B), 'local-copy.js');
  assert.strictEqual(errSource(B + '/room.js?v=2#x', B + '/'), 'room.js');
  assert.strictEqual(errSource('', B, 'Script error.'), '');
  assert.strictEqual(errSource('', B, 'ResizeObserver loop completed with undelivered notifications.'), null);
  assert.strictEqual(errSource('', B), null);
  assert.strictEqual(errSource('https://cdn.example.net/lib.js', B), null);
  assert.strictEqual(errSource(B + 'evil.example/x.js', B), null);
  const t = cleanErrText(
    'GET https://jf/Videos/1/stream?api_key=SECRET&static=true 404 at blob:https://wp/9f2c-11 (copy?t=TICKET)'
  );
  assert.ok(!/SECRET|TICKET|9f2c/.test(t), t);
  assert.strictEqual(cleanErrText('x'.repeat(500)).length, 200);
  assert.strictEqual(cleanErrText('a\nb\u0007c', 50), 'a b c');
  assert.strictEqual(
    errStack(
      'TypeError: no\n    at dl (' + B + '/local-copy.js:1740:12)\n    at x (https://cdn.example.net/lib.js:1:1)',
      B
    ),
    'at dl (local-copy.js:1740:12) | at x (https://cdn.example.net)'
  );
  const K = 'https://api.klipy.com/api/v1/MADEUPkey/gifs/search';
  const cleaned: [said: string, want: string][] = [
    ['Failed to fetch ' + K + '?q=a', 'Failed to fetch https://api.klipy.com'],
    ["it's " + K + "?q=it's(a)b no", "it's https://api.klipy.com no"], // (encodeURIComponent leaves ' ( ) as they are)
    [
      '"' + K + '": (' + K + ') ' + K + ', ' + K + '.',
      '"https://api.klipy.com": (https://api.klipy.com) https://api.klipy.com, https://api.klipy.com.'
    ],
    ['HTTPS://me:pw@api.klipy.com:8443/MADEUPkey', 'HTTPS://api.klipy.com:8443'],
    ['wss://x.example/MADEUPkey', 'wss://x.example'],
    [B + '.evil.example/MADEUPkey', B + '.evil.example'],
    ['no ' + B + '/room/abc?t=1 there', 'no ' + B + '/room/abc there']
  ];
  for (const [said, want] of cleaned) assert.strictEqual(cleanErrText(said, 200, B), want);
  assert.strictEqual(cleanErrText('no ' + K), 'no https://api.klipy.com');
  const st = errStack('TypeError: x\n    at ' + K + '?q=a:1:1\n    at f (' + B + '/room.js:2:3)', B);
  assert.strictEqual(st, 'at https://api.klipy.com | at f (room.js:2:3)');
  assert.strictEqual(errStack('', B), '');
  console.log('script errors ok');
}

{
  const plain = (x: unknown): unknown => structuredClone(x);
  const M = [
    member('c1', 'alice', { nick: 'Al' }),
    member('c2', 'bob'),
    member('c3', 'cara', { nick: 'Cara', grace: true }),
    { id: 'c4' },
    null
  ];
  assert.deepStrictEqual(plain(loosely(callRoster, M, 'c1', 'zed')), { bob: 'bob', cara: 'Cara' });
  assert.deepStrictEqual(plain(loosely(callRoster, M, null, 'alice')), { bob: 'bob', cara: 'Cara' });
  assert.deepStrictEqual(plain(callRoster(null, null, '')), none());
  assert.deepStrictEqual(plain(callRoster([member('x', 'hasOwnProperty')], null, '')), {
    hasOwnProperty: 'hasOwnProperty'
  });
  const seen = callRoster([member('a', 'bob'), member('b', 'cara')], null, '');
  let st = rosterStep(seen, callRoster([member('b', 'cara'), member('d', 'dan')], null, ''), true);
  assert.deepStrictEqual(st.joined, ['dan']);
  assert.deepStrictEqual(st.left, ['bob']);
  assert.deepStrictEqual(plain(st.seen), { cara: 'cara', dan: 'dan' });
  st = rosterStep(seen, callRoster([member('d', 'dan')], null, ''), false);
  assert.deepStrictEqual([st.joined, st.left], [[], []]);
  assert.deepStrictEqual(plain(st.seen), { bob: 'bob', cara: 'cara', dan: 'dan' });
  st = rosterStep(st.seen, callRoster([member('d', 'dan'), member('b2', 'cara')], null, ''), true);
  assert.deepStrictEqual([st.joined, st.left], [[], ['bob']]);
  st = rosterStep(seen, callRoster([member('a', 'bob', { nick: 'B' }), member('b', 'cara')], null, ''), true);
  assert.deepStrictEqual([st.joined, st.left, st.seen.bob], [[], [], 'B']);
  console.log('call roster pop-ups ok');
}
{
  const id = (n: number) => String(n).repeat(32);
  const cat: Gif = { name: 'cat', id: id(1), ext: 'gif', w: 320, h: 240, size: 9, by: 'bob' };
  const odd: Gif = { ...cat, name: '__proto__', id: id(2), ext: 'webp', w: 10, h: 20 };
  assert.strictEqual(gifPath(cat), '/gifs/' + id(1) + '.gif');
  const refused = [
    null,
    none(),
    { ...cat, id: '../../config' },
    { ...cat, id: id(1) + '0' },
    { ...cat, ext: 'svg' },
    { ...cat, ext: 'gif?x' }
  ];
  assert.deepStrictEqual([...new Set(refused.map(g => loosely(gifPath, g)))], ['']);

  const map7: EmoteMap = {
    cat: { url: '7tv', srcset: '7tv 1x', zw: true },
    KEKW: { url: 'k', srcset: 'k 1x', zw: false }
  };
  const map = mergeEmotes(map7, [cat, odd, { ...cat, name: 'bad', id: 'x' }], 'https://x.test/wp');
  assert.deepStrictEqual(Object.keys(map).sort(), ['KEKW', '__proto__', 'cat']);
  assert.deepStrictEqual(map.cat, { url: 'https://x.test/wp/gifs/' + id(1) + '.gif', gif: true, w: 320, h: 240 });
  assert.strictEqual(lookUp(map, '__proto__')?.url, 'https://x.test/wp/gifs/' + id(2) + '.webp');
  assert.strictEqual(map.KEKW, map7.KEKW);
  assert.strictEqual(map7.cat?.url, '7tv');
  assert.deepStrictEqual(Object.keys(mergeEmotes(null, null, '')), []);

  assert.deepStrictEqual(names(filterEmotes(map, '')), ['KEKW']);
  assert.deepStrictEqual(names(emoteSuggestions(map, 'ca', 8)), ['cat']);
  assert.deepStrictEqual(names(emoteSuggestions(map, ':ca', 8)), ['cat']);
  assert.deepStrictEqual(emoteSuggestions(map, ':c', 8), []);

  const only = (t: string) => onlyGif(tokenizeEmotes(t, map))?.name;
  assert.strictEqual(only('cat'), 'cat');
  assert.strictEqual(only('  cat \n'), 'cat');
  ['cat cat', 'cat!', 'a cat', 'cat KEKW', 'cat :)', 'KEKW', '', ' '].forEach(t =>
    assert.strictEqual(only(t), undefined, JSON.stringify(t))
  );
  const { base } = stack(groupEmoteStacks(tokenizeEmotes('cat', map))[0]);
  assert.deepStrictEqual([base.gif, base.w, base.h], [true, 320, 240]);

  const sizes: [w: number, h: number][] = [[320, 240], [2048, 100], [100, 2048], [1, 2048], [20, 10], [48, 48]]; // prettier-ignore
  assert.deepStrictEqual(sizes.map(s => gifWidth(...s)), [213, 2048, 8, 1, 96, 48]); // prettier-ignore

  const att: MineAttached = { kind: 'mine', name: 'cat', id: id(3), ext: 'webp', w: 100, h: 50 };
  const mine = { ...att, kind: 'x', size: 9, junk: 1 };
  assert.deepStrictEqual(asMine([mine]), [att]);
  assert.deepStrictEqual(asMine(undefined), []);
  assert.strictEqual(gifPath(att), '/profile-gifs/' + id(3) + '.webp');
  const later = [
    { ...att, kind: 'search' },
    { ...att, kind: 'constructor' },
    { ...att, id: '../x' },
    { ...att, ext: 'svg' }
  ];
  assert.deepStrictEqual([...new Set(later.map(g => loosely(gifPath, g)))], ['']);
  const drawn = gifTokens(att, 'https://x.test/wp');
  const word = there(drawn[0]);
  assert.strictEqual(word.type === 'emote' && word.url, 'https://x.test/wp/profile-gifs/' + id(3) + '.webp');
  assert.strictEqual(onlyGif(drawn), word);
  assert.deepStrictEqual(word.type === 'emote' && [word.w, word.h], [100, 50]);
  for (const t of [gifTokens(att, '', true), loosely(gifTokens, later[0], '')])
    assert.deepStrictEqual(t, [{ type: 'text', value: 'cat' }]);

  const at = 'https://static.klipy.com/ii/0f/party-cat.webp?x=1&y=%20';
  const pick: KlipyAttached = { kind: 'klipy', id: 'party-cat', url: at, w: 498, h: 280, name: 'Party Cat' };
  const big = there(onlyGif(gifTokens(pick, 'https://x.test/wp')));
  assert.deepStrictEqual([big.url, big.name, big.w, big.h], [at, 'Party Cat', 498, 280]);
  for (const host of ['static1', 'static2']) {
    const url = at.replace('static', host);
    assert.strictEqual(klipyUrl(url), url);
  }
  const elsewhere = [
    at.replace('https', 'http'),
    at.replace('https:', ''),
    at.replace('static', 'api'),
    at.replace('static', 'static3'),
    at.replace('.com', '.com.evil.example'),
    at.replace('.com', '.com:8443'),
    at.replace('static', 'evil.example/static'),
    at.replace('static', 'evil@static'),
    at.replace('.com', '.com@evil.example'),
    at.replace('.com/', '.com\\'),
    at + '"',
    at + '\n',
    at + 'a'.repeat(500),
    'javascript:alert(1)//static.klipy.com/',
    '',
    undefined,
    [at],
    { toString: () => at }
  ];
  for (const url of elsewhere)
    assert.deepStrictEqual(
      loosely(gifTokens, { ...pick, url }, ''),
      [{ type: 'text', value: 'Party Cat' }],
      String(url)
    );
  assert.strictEqual(gifKey({ ...pick, id: id(3) }), at);
  assert.strictEqual(gifKey(att), id(3));
  console.log("room and people's GIFs ok");
}
