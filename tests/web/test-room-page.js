// room.js as it is served, on a page of its own (fake-room.js): what its controls do.
// Run: node tests/web/test-room-page.js
'use strict';
const assert = require('assert'),
  path = require('path');
const { WEB_DIST } = require('../toolchain');
const { roomPage } = require('./fake-room.js');

// what the page calls of its parts as it starts, and here has no use for
const NO_PARTS = Object.fromEntries(
  'tick applyVolume wireSubStyle wireShows sendCopyState startRoomNav resetTheme togglePlay playNext pressSkip cancelNext toggleFullscreen'
    .split(' ')
    .map(name => [name, () => {}])
);

async function quality() {
  const open = async kept => {
    const page = roomPage({ files: [path.join(WEB_DIST, 'room.js')], kept });
    const loads = [];
    await page.start({ ...NO_PARTS, curPos: () => 61, loadItem: (id, o) => loads.push([id, o.start, page.R.bitrate]) });
    page.R.P = { item: 'i1' };
    return Object.assign(page, { loads });
  };
  const pick = (page, level) => {
    page.$('wp-quality').value = level;
    page.$('wp-quality').fire('change');
  };
  const kept = page => JSON.parse(page.kept.get('wp_room_set:abcdefgh23')).v;
  const shown = page => {
    page.$('wp-quality').fire('focus'); // (drawn again as it is opened)
    return page.$('wp-quality').value;
  };

  let page = await open();
  assert.strictEqual(shown(page), '0', 'Auto to begin with');
  page.R.bitrate = 9e6;
  pick(page, '4000000');
  assert.deepStrictEqual(kept(page), { wp_room_bitrate: '4000000' }, 'the level picked is kept, for this room');
  assert.strictEqual(shown(page), '4000000', 'and shown');
  assert.deepStrictEqual(page.loads, [['i1', 61, null]], 'the stream is loaded again where it is, at the new level');
  page.$('wp-search').value = 'ab';
  page.$('wp-search').fire('input'); // (a search under way counts its requests)
  await page.pass(300);
  pick(page, '3000000');
  assert.strictEqual(kept(page).wp_room_bitrate, '3000000', 'a search changes nothing about that');

  page = await open(page.kept);
  assert.strictEqual(shown(page), '3000000', 'a reload keeps the pick');
  pick(page, '0');
  assert.deepStrictEqual([kept(page), shown(page)], [{}, '0'], 'Auto forgets it');

  // what a pick left in browsers until 2026-12-24
  page.R.setPref('wp_room_bitrate', 'undefined');
  assert.strictEqual(shown(await open(page.kept)), '0', '"undefined" is Auto');
}

quality().then(
  () => console.log('all room page tests passed'),
  e => {
    console.error(e);
    process.exitCode = 1;
  }
);
