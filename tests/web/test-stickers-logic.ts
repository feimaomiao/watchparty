// What the stickers over the picture decide (web/src/stickers/) without a page: the cost and the cooldown a drag says,
// and where the tray goes. The drag itself: tests/harness/render-test-fx.html. Run: node tests/web/test-stickers-logic.ts
import assert from 'node:assert';
import { test } from 'node:test';
import { coolLeft, ownDrops } from '../../web/src/stickers/cooldown.ts';
import { costText, over } from '../../web/src/stickers/cost.ts';
import { placeBeside } from '../../web/src/stickers/place-tray.ts';

test('the cost: its size, what the board would hold, and that the oldest goes', () => {
  assert.strictEqual(costText(1, 0, 0), '1× · 1/5');
  assert.strictEqual(costText(1, 4, 0), '1× · 5/5');
  assert.strictEqual(costText(1, 4.5, 0), '1× · 5.5/5 · bumps oldest');
  assert.ok(!over(5 + 1e-12)); // (what thirds add up to)
  assert.strictEqual(costText(1, 4, 1), 'wait 1 s');
  assert.strictEqual(costText(1, 4, 4001), 'wait 5 s');
});

test('three drops in ten seconds, then none until the first is ten seconds old', () => {
  assert.strictEqual(coolLeft([1000, 2000], 0, 3000), 0);
  assert.strictEqual(coolLeft([1000, 2000, 3000], 0, 3000), 8000);
  assert.strictEqual(coolLeft([1000, 2000, 3000], 0, 11000), 0);
  assert.deepStrictEqual(ownDrops([1000, 2000, 3000], 11500), [2000, 3000]);
  assert.strictEqual(coolLeft([1000, 2000, 3000], 15000, 3000), 12000); // the server's word, when it is later
  assert.strictEqual(coolLeft([], 5000, 3000), 2000);
});

const WINDOW = { width: 1000, height: 700 },
  TRAY = { width: 300, height: 280 },
  at = (left: number, top: number, width = 260, height = 40) =>
    placeBeside({ left, top, width, height }, TRAY, WINDOW, 8);
test('the tray: above the dock or below it, their right edges in line, and always on the window', () => {
  assert.deepStrictEqual(at(400, 650), { left: 360, top: 362 });
  assert.deepStrictEqual(at(400, 10), { left: 360, top: 58 });
  assert.deepStrictEqual(at(0, 650), { left: 8, top: 362 });
  assert.deepStrictEqual(at(780, 650), { left: 692, top: 362 });
  // room at both: the side with more of it
  assert.strictEqual(at(400, 360).top, 72);
  assert.strictEqual(at(400, 310).top, 358);
  assert.strictEqual(at(400, 310, 260, 120).top, 22); // a tall one, with none below
});
test('a dock that has room at neither: beside it, on the side with more', () => {
  const tall = (left: number, top: number) => at(left, top, 40, 300);
  assert.deepStrictEqual(tall(950, 200), { left: 642, top: 220 });
  assert.deepStrictEqual(tall(10, 200), { left: 58, top: 220 });
  assert.strictEqual(
    placeBeside({ left: 10, top: 0, width: 40, height: 200 }, TRAY, { width: 1000, height: 300 }, 8).top,
    8
  );
});
