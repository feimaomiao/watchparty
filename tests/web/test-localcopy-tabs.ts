import { dict } from '../../web/src/shared/dict.ts';
import { DIR, ID, MB, TabLocks, indexOf, page, turns, until } from './copies-page.ts';
import { there } from './typed.ts';

let failures = 0;
function eq(name: string, got: unknown, want: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) {
    failures++;
    console.error(`FAIL ${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
  } else console.log(`ok  ${name}`);
}
let reachedEnd = false;
process.on('exit', () => {
  if (reachedEnd) return;
  console.error('ended before the last test');
  process.exitCode = 1;
});

const OTHER = 'b'.repeat(32),
  whole = {
    itemId: OTHER,
    msId: 'm',
    name: 'Other',
    kind: 'original',
    container: 'mp4',
    bytes: 4,
    parts: [4],
    complete: true,
    dir: 'Other [bbbbbbbb]',
    added: 1
  };

{
  const locks = new TabLocks();
  const p = await page({
    locks,
    savedIndex: indexOf([]),
    savedFiles: [['Orphan [cccccccc]', 'part-000.bin', 'left']],
    async afterFirstLook(disk) {
      void locks.request('wp-lc-job:' + ID, () => new Promise(() => {}));
      await disk.getDirectoryHandle(DIR, { create: true });
    }
  });
  await until('the clean-up', () => !p.folders().includes('Orphan [cccccccc]'));
  await turns();
  eq('start-up: the folder of a download that begins in another tab meanwhile stays', p.folders(), [DIR]);
}
{
  const p = await page({
    kind: 'original',
    savedIndex: indexOf([whole]),
    savedFiles: [[whole.dir, 'part-000.bin', 'here']]
  });
  p.hold = 'retry';
  p.cut = true;
  const ends = p.lc.downloadNow();
  await p.reached('retry');
  await p.otherTabSaves(saved => (there(saved.copies[ID]).seenElsewhere = true));
  p.T.markWatched(OTHER, true);
  await until('the save', async () => 'watched' in there((await p.index()).copies[OTHER]));
  await turns();
  p.cut = false;
  p.go();
  await ends;
  const now = there((await p.index()).copies[ID]);
  eq(
    'a download goes on in the record the index has, after another tab changed that one',
    [now.complete, now.bytes, now.parts],
    [true, 8, [4, 4]]
  );
}
{
  const p = await page({ kind: 'cached', type: 'Movie', savedIndex: indexOf([whole]) });
  p.serverIndex = { ...p.serverIndex, frags: [], done: false };
  const roll = there(await p.T.openPieces(ID, { pos: 0 }));
  await until('its record', async () => ID in (await p.index()).rolls);
  await turns();
  await p.otherTabSaves(saved => (there(saved.rolls[ID]).seenElsewhere = true));
  p.T.markWatched(OTHER, true);
  await until('the save', async () => 'watched' in there((await p.index()).copies[OTHER]));
  await turns();
  p.serverIndex = { ...p.serverIndex, frags: [[9, 3 * MB - 9, 0, 9]], done: true };
  for (let i = 0; i < 8; i++) {
    p.clockAheadMs += 6000;
    await p.tick();
  }
  roll.close();
  await turns();
  eq(
    'a movie in pieces goes on in the record the index has, after another tab changed that one',
    Object.keys(there(there((await p.index()).rolls[ID]).parts)).length > 0,
    true
  );
}
{
  const p = await page({ kind: 'cached', type: 'Movie', savedIndex: indexOf([]) });
  p.hold = 'dir';
  const opening = p.T.openPieces(ID, { pos: 0 });
  await p.reached('dir');
  const { rolls } = await p.index(),
    made = p.folders();
  p.go();
  await opening;
  eq("a movie's folder is in the saved index by the time it is made", [there(rolls[ID]).dir], made);
}
{
  const p = await page({ kind: 'cached', type: 'Movie', savedIndex: indexOf([whole]) });
  p.hold = 'save';
  p.T.markWatched(OTHER, true);
  await p.reached('save');
  const opening = p.T.openPieces(ID, { pos: 0 });
  await turns();
  const early = p.folders();
  p.go();
  await opening;
  eq('...also when another save is still under way', [early, p.folders().length], [[], 1]);
}
{
  const p = await page({ kind: 'cached' });
  p.hold = 'slot';
  const ends = p.lc.downloadNow();
  await p.reached('slot');
  p.st.idx = { v: 1, copies: dict(), done: dict(), rolls: dict() };
  p.go();
  await ends;
  eq('an index read anew while the slot was asked for gets the copy', p.idx().copies[ID]?.complete, true);
}

reachedEnd = true;
console.log(failures ? `${failures} FAILED` : 'ALL OK');
process.exitCode = failures ? 1 : 0;
