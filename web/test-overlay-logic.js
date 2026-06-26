const assert = require('assert');
const { pickGroupId } = require('./chat-overlay.js');

// finds the group whose Participants include the current user
const groups = [
  { GroupId: 'g1', Participants: ['Bob', 'Carol'] },
  { GroupId: 'g2', Participants: ['Alice', 'Dave'] },
];
assert.strictEqual(pickGroupId(groups, 'Alice'), 'g2');
assert.strictEqual(pickGroupId(groups, 'Bob'), 'g1');
// not in any group → null
assert.strictEqual(pickGroupId(groups, 'Zoe'), null);
// empty / malformed input → null (never throws)
assert.strictEqual(pickGroupId([], 'Alice'), null);
assert.strictEqual(pickGroupId(null, 'Alice'), null);
const { newMsgLabel } = require('./chat-overlay.js');
assert.strictEqual(newMsgLabel(1), '1 new message ↓');
assert.strictEqual(newMsgLabel(3), '3 new messages ↓');
const { reactionView } = require('./chat-overlay.js');
assert.deepStrictEqual(reactionView(['Alice', 'Bob'], 'Alice'), { count: 2, mine: true });
assert.deepStrictEqual(reactionView(['Bob'], 'Alice'), { count: 1, mine: false });
assert.deepStrictEqual(reactionView([], 'Alice'), { count: 0, mine: false });
assert.deepStrictEqual(reactionView(null, 'Alice'), { count: 0, mine: false });
const { tokenizeEmotes } = require('./chat-overlay.js');
const emap = { 'KEKW': 'https://cdn.7tv.app/emote/x/1x.webp' };
assert.deepStrictEqual(tokenizeEmotes('lol KEKW yes', emap), [
  { type: 'text', value: 'lol' },
  { type: 'text', value: ' ' },
  { type: 'emote', name: 'KEKW', url: 'https://cdn.7tv.app/emote/x/1x.webp' },
  { type: 'text', value: ' ' },
  { type: 'text', value: 'yes' },
]);
assert.deepStrictEqual(tokenizeEmotes('hi', {}), [{ type: 'text', value: 'hi' }]);
assert.deepStrictEqual(tokenizeEmotes(null, emap), [{ type: 'text', value: '' }]);
const { filterEmotes } = require('./chat-overlay.js');
const _em = { RainTime: 'u1', KEKW: 'u2', kek: 'u3' };
assert.deepStrictEqual(filterEmotes(_em, 'kek'), [{ name: 'KEKW', url: 'u2' }, { name: 'kek', url: 'u3' }]);
assert.strictEqual(filterEmotes(_em, '').length, 3);
assert.deepStrictEqual(filterEmotes(null, 'x'), []);
const { deriveWsUrl } = require('./chat-overlay.js');
assert.strictEqual(deriveWsUrl('https://h.example/watchparty'), 'wss://h.example/watchparty/ws');
assert.strictEqual(deriveWsUrl('http://127.0.0.1:8770'), 'ws://127.0.0.1:8770/ws');
assert.strictEqual(deriveWsUrl('https://h.example/watchparty/'), 'wss://h.example/watchparty/ws'); // trailing slash
const { mergeEmoteMaps } = require('./chat-overlay.js');
assert.deepStrictEqual(mergeEmoteMaps([{a:'1',b:'2'},{b:'X',c:'3'}]), {a:'1',b:'X',c:'3'}); // later map wins
assert.deepStrictEqual(mergeEmoteMaps([]), {});
assert.deepStrictEqual(mergeEmoteMaps([null,{a:'1'}]), {a:'1'});
const { currentWord, emoteSuggestions } = require('./chat-overlay.js');
assert.deepStrictEqual(currentWord('lol meo', 7), { word: 'meo', start: 4, end: 7 });
assert.deepStrictEqual(currentWord('hi ', 3), { word: '', start: 3, end: 3 });   // after a space
assert.deepStrictEqual(currentWord('meow', 2), { word: 'me', start: 0, end: 2 }); // caret mid-word
const _ac = { meow: 'u1', meowww: 'u2', creamy: 'u3' };
assert.deepStrictEqual(emoteSuggestions(_ac, 'me', 8).map(function (s) { return s.name; }), ['meow', 'meowww']); // prefix first
assert.deepStrictEqual(emoteSuggestions(_ac, 'eam', 8).map(function (s) { return s.name; }), ['creamy']);        // substring
assert.deepStrictEqual(emoteSuggestions(_ac, 'me', 1).map(function (s) { return s.name; }), ['meow']);           // limit
assert.deepStrictEqual(emoteSuggestions(_ac, '', 8), []);
assert.deepStrictEqual(emoteSuggestions(null, 'x', 8), []);
const { formatPlaybackPos } = require('./chat-overlay.js');
assert.strictEqual(formatPlaybackPos(755), '12:35');     // under an hour -> M:SS
assert.strictEqual(formatPlaybackPos(3755), '1:02:35');  // over an hour -> H:MM:SS
assert.strictEqual(formatPlaybackPos(5), '0:05');
assert.strictEqual(formatPlaybackPos(0), '0:00');
assert.strictEqual(formatPlaybackPos(12.7), '0:12');     // floors fractional seconds
assert.strictEqual(formatPlaybackPos(null), null);
assert.strictEqual(formatPlaybackPos(undefined), null);
assert.strictEqual(formatPlaybackPos(-5), null);
assert.strictEqual(formatPlaybackPos(NaN), null);
assert.strictEqual(formatPlaybackPos(Infinity), null);
const { parseCommand, displayName } = require('./chat-overlay.js');
assert.deepStrictEqual(parseCommand('/nickname Foo'), { cmd: 'nick', arg: 'Foo' });
assert.deepStrictEqual(parseCommand('/nick Bar Baz'), { cmd: 'nick', arg: 'Bar Baz' }); // arg keeps inner spaces
assert.deepStrictEqual(parseCommand('/NICK x'), { cmd: 'nick', arg: 'x' });             // case-insensitive
assert.deepStrictEqual(parseCommand('/nickname'), { cmd: 'nick', arg: '' });            // bare -> reset
assert.deepStrictEqual(parseCommand('/nick   '), { cmd: 'nick', arg: '' });             // trailing ws trimmed
assert.strictEqual(parseCommand('/nicknameabc'), null);   // must be a whole token
assert.strictEqual(parseCommand('hello /nick'), null);    // not at start
assert.strictEqual(parseCommand('/me waves'), null);      // unknown command
assert.strictEqual(parseCommand('just text'), null);
assert.strictEqual(parseCommand(''), null);
assert.strictEqual(parseCommand(null), null);
assert.strictEqual(displayName('Bob', 'alice'), 'Bob');
assert.strictEqual(displayName('', 'alice'), 'alice');
assert.strictEqual(displayName('   ', 'alice'), 'alice');  // whitespace nick -> fall back
assert.strictEqual(displayName(null, 'alice'), 'alice');
assert.strictEqual(displayName('Bob', ''), 'Bob');
console.log('overlay logic OK');
