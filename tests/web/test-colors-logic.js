// The Colors block, what the page is drawn in, and light or dark (web/src/colors/): what is shown, sent and kept. How the
// colors are made readable is in test-room-logic.ts. Run: node tests/web/test-colors-logic.js
'use strict';
const assert = require('assert');
const { mock } = require('node:test');
const { createBlock, shownTheme } = require('../../web/src/colors/block.ts');
const { themeColors, themeVars } = require('../../web/src/colors/math.ts');
const { createMode } = require('../../web/src/colors/mode.ts');
const { createPaint } = require('../../web/src/colors/paint.ts');

mock.timers.enable({ apis: ['setTimeout'] });
const eq = (name, got, want) => assert.deepStrictEqual(got, want, name);
const AMBER = '#ffb454',
  BLUE = '#93b5ff',
  ROSE = '#f7a1cf',
  NAVY = '#101c30';
/** A block on a room: what it previewed, and what it sent. `down`: the room can't be reached. */
function on(theme) {
  const t = { previews: [], sent: [], down: false };
  t.block = createBlock(
    theme,
    p => t.previews.push(p),
    p => {
      if (!t.down) t.sent.push(p);
      return !t.down;
    }
  );
  t.now = () => shownTheme(t.block.store.get());
  t.given = () => t.block.store.get().given;
  return t;
}

// ---- a suggestion ----
{
  const t = on(null);
  eq('nothing picked: what the two pickers start from', t.given(), { accent: AMBER, bg: '#101014' });
  t.block.pick('accent', ROSE);
  eq('picked: sent, and there', [t.sent, t.now()], [[{ accent: ROSE }], { accent: ROSE }]);
  t.block.pick('accent', ROSE);
  eq('the same one asks nothing', t.sent.length, 1);
  t.block.pick('accent', AMBER);
  eq('the default is none at all', t.sent[1], null);
  t.down = true;
  t.block.pick('accent', BLUE);
  eq('one that can’t be sent: as it was', [t.sent.length, t.now(), t.given().accent], [2, null, AMBER]);
}

// ---- a drag in a browser's picker ----
{
  const t = on({ accent: ROSE });
  t.block.enter('bg');
  t.block.drag('bg', NAVY);
  eq('shown, not sent', [t.previews, t.sent], [[{ accent: ROSE, bg: NAVY }], []]);
  const { bg } = t.given();
  t.block.set({ accent: BLUE, bg: '#302010' });
  eq('somebody else’s accent comes in under it', t.now(), { accent: BLUE, bg: NAVY });
  eq('...and leaves the open field alone, not the other', t.given(), { accent: BLUE, bg });
  t.block.close('bg', NAVY);
  eq('closed: both are sent, theirs and this one', t.sent, [{ accent: BLUE, bg: NAVY }]);
  t.block.pick('bg', '');
  eq('Auto: the background is the accent’s again', t.sent[1], { accent: BLUE });
}
{
  const t = on(null);
  t.block.drag('bg', NAVY);
  t.block.close('bg', t.given().bg);
  eq(
    'closed at the color it began with: over, and none is picked',
    [t.sent, t.previews.at(-1), t.now()],
    [[], undefined, null]
  );
}

// ---- the field is left ----
{
  const t = on(null);
  const drag = () => {
    t.block.enter('bg');
    t.block.drag('bg', NAVY);
    t.block.leave('bg');
  };
  drag();
  eq('at first it stays: the pick may still come', t.now(), { bg: NAVY });
  t.block.close('bg', NAVY);
  mock.timers.tick(1000);
  eq('it came: sent once, and not given up after', [t.sent, t.now()], [[{ bg: NAVY }], { bg: NAVY }]);
  t.block.pick('bg', '');
  drag();
  mock.timers.tick(1000);
  eq('none came: given up', [t.sent.length, t.previews.at(-1), t.now()], [2, undefined, null]);
  drag();
  t.block.drag('bg', '#302010');
  mock.timers.tick(1000);
  eq('still being dragged: not given up', t.now(), { bg: '#302010' });
  t.block.end();
  eq('out of sight: given up at once', [t.previews.at(-1), t.now()], [undefined, null]);
}
{
  const t = on(null);
  t.block.enter('accent');
  t.block.set({ accent: BLUE });
  eq('a field with the keyboard keeps its color', t.given().accent, AMBER);
  t.block.leave('accent');
  eq('...until it is left', [t.given().accent, t.previews], [BLUE, []]);
}

// ---- what the page is drawn in ----
{
  const vars = new Map();
  let said = 0;
  const paint = createPaint({ style: { setProperty: (k, v) => vars.set(k, v) } }, () => said++);
  const drawn = theme => eq('drawn in it', Object.fromEntries(vars), themeVars(theme));
  paint.show({ accent: ROSE });
  drawn({ accent: ROSE });
  eq('for a dark page and for a light one', vars.get('--wp-light-base-rgb'), themeColors({ accent: ROSE }).light.base);
  paint.preview({ accent: BLUE });
  drawn({ accent: BLUE });
  paint.show({ bg: NAVY });
  drawn({ accent: BLUE }); // (a color being picked wins)
  paint.preview(null);
  drawn(null); // (the default is a color too)
  paint.preview(undefined);
  drawn({ bg: NAVY });
  eq('each time it is said', said, 5);
}

// ---- light or dark ----
{
  const kept = new Map();
  let said = 0;
  const make = () =>
    createMode(
      {
        pref: (k, d) => kept.get(k) ?? d,
        setPref: (k, v) => (v === null ? kept.delete(k) : kept.set(k, v))
      },
      () => said++
    );
  const mode = make();
  eq('dark, without a choice', mode.store.get().mode, 'dark');
  mode.pick('auto');
  eq('kept, and said', [kept.get('wp_mode'), said, make().store.get().mode], ['auto', 1, 'auto']);
  mode.pick('dark');
  eq('dark keeps nothing', [kept.size, mode.store.get().mode], [0, 'dark']);
  kept.set('wp_mode', 'light');
  mode.read();
  eq('another tab picked', [mode.store.get().mode, said], ['light', 2]);
  kept.set('wp_mode', 'sepia');
  mode.read();
  eq('nothing we know: dark, as room.html shows it', mode.store.get().mode, 'dark');
}
console.log('all tests of the colors passed');
