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
console.log('overlay logic OK');
