import { ID, indexOf, page, turns } from './copies-page.ts';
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

const watched = {
  itemId: ID,
  msId: 'm',
  name: 'Seen',
  type: 'Episode',
  kind: 'original',
  container: 'mp4',
  bytes: 4,
  parts: [4],
  complete: true,
  dir: 'Seen [eeeeeeee]',
  added: 1,
  watched: 1,
  seen: 1
};
{
  const p = await page({ savedIndex: indexOf([watched]), savedFiles: [[watched.dir, 'part-000.bin', 'here']] });
  p.clockAheadMs += 2000;
  await p.tick();
  eq("a watched copy stays while the rooms haven't answered", p.folders(), [watched.dir]);
  p.clockAheadMs += 30000;
  await p.tick();
  eq('...and goes once they have been waited for', p.folders(), []);
}
{
  const p = await page({ kind: 'cached', type: 'Movie', savedIndex: indexOf([]) });
  p.serverIndex = { ...p.serverIndex, done: false };
  let asks = 0;
  p.asks = () => asks++;
  const roll = there(await p.T.openPieces(ID, { pos: 0 }));
  await turns();
  p.longTimers.length = 0;
  p.quietIndex = true;
  const before = asks;
  await p.tick();
  await p.tick();
  eq('one index ask at a time', asks - before, 1);
  p.quietIndex = false;
  there(p.longTimers.find(([, ms]) => ms === 15000))[0]();
  await turns();
  await p.tick();
  eq('...and one that went quiet is given up, so the next goes out', asks - before, 2);
  roll.close();
}

reachedEnd = true;
console.log(failures ? `${failures} FAILED` : 'ALL OK');
process.exitCode = failures ? 1 : 0;
