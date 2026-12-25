// A download that ends before its time: Stop (or a pause) at every step of its planning, and a storage that is full.
// The real local-copy.js, as built, on a page of our own (copies-page.js). Run: node tests/web/test-localcopy-stop.js
//
// Until 2026-12-24 nothing looked at Stop between the click and the first byte: the whole file came and was saved.
'use strict';
const { DIR, ID, MB, SLOT, page, turns } = require('./copies-page.js');

let failures = 0;
function eq(name, got, want) {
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
let unhandled = [];
process.on('unhandledRejection', e => unhandled.push(String(e && e.message)));

const NOTHING = { asked: 0, records: 0, folders: [], slots: [] };
const STEPS = ['root', 'item', 'plan', 'free', 'persist', 'slot', 'dir', 'save'];
const stepsOf = kind => STEPS.filter(s => s !== 'slot' || kind !== 'original');

(async () => {
  for (const kind of ['original', ...Object.keys(SLOT)]) {
    const p = await page({ kind });
    eq(`${kind}: with no Stop it is saved`, (await p.lc.downloadNow()) ?? 'saved', 'saved');
    eq('...whole', [(await p.index()).copies[ID].complete, await p.file(DIR, 'part-000.bin')], [true, 8]);
    eq('...and its slot is free', [...p.leases], []);
  }
  for (const kind of ['original', ...Object.keys(SLOT)])
    for (const step of stepsOf(kind)) {
      const p = await page({ kind });
      p.hold = step;
      const ends = p.lc.downloadNow();
      await p.reached(step);
      p.T.stop('hand');
      p.go();
      eq(`${kind}: Stop at "${step}"`, [await ends, p.st.note, await p.left()], ['stopped', 'Stopped.', NOTHING]);
      if (STEPS.indexOf(step) < STEPS.indexOf('slot')) eq('...and no slot was asked for', p.takes, 0);
    }
  // all of it is here, and its record is being saved: not checked yet, so not a copy yet
  for (const kind of ['original', ...Object.keys(SLOT)])
    for (const how of ['Stop', 'Delete']) {
      const p = await page({ kind });
      p.holdAfter = 'save';
      const ends = p.lc.downloadNow();
      await p.reached('save');
      const gone = how === 'Stop' ? p.T.stop('hand') : p.T.remove(ID);
      await turns();
      p.go();
      const said = [await ends, p.st.note];
      await gone;
      // (a conversion straight from Jellyfin can't go on later: nothing of it is kept)
      const kept = how === 'Stop' && kind !== 'direct' ? { records: 1, folders: [DIR] } : {};
      eq(
        `${kind}: ${how} right after the last byte`,
        [...said, await p.left()],
        ['stopped', 'Stopped.', { ...NOTHING, asked: 1, ...kept }]
      );
      eq('...it is no whole copy', !!p.st.idx.copies[ID]?.complete, false);
      if (how === 'Delete') eq('...and marked as deleted here', p.st.idx.done[ID] > 0, true);
    }
  // downloading ahead, paused by a stream
  for (const step of ['plan', 'slot', 'dir']) {
    const p = await page({ kind: 'fetching' });
    p.hold = step;
    await p.quiet();
    await p.reached(step);
    p.play();
    p.go();
    eq(`ahead: a stream begins at "${step}"`, await p.left(), NOTHING);
    const row = p.posts.find(x => x.type === 'copy');
    eq('...and its row says why', [row?.action, row?.stopBy], ['stopped', 'stream']);
  }

  // an earlier copy that got half-way
  const begun = {
    itemId: ID,
    msId: 'm',
    name: 'New',
    container: 'mp4',
    bytes: 4,
    parts: [4],
    complete: false,
    dir: DIR,
    added: 1
  };
  const half = {
    original: { ...begun, kind: 'original', expected: 8 },
    fetching: { ...begun, kind: 'convert', ver: 'v1' }
  };
  for (const [kind, rec] of Object.entries(half))
    for (const step of stepsOf(kind).filter(s => s !== 'dir')) {
      const p = await page({
        kind,
        index: { v: 1, copies: { [ID]: rec }, done: {}, rolls: {} },
        files: [[DIR, 'part-000.bin', 'half']]
      });
      p.hold = step;
      const ends = p.lc.downloadNow();
      await p.reached(step);
      p.T.stop('hand');
      p.go();
      eq(
        `${kind}, half of it here: Stop at "${step}"`,
        [await ends, await p.left()],
        ['stopped', { ...NOTHING, records: 1, folders: [DIR] }]
      );
      const now = (await p.index()).copies[ID];
      eq(
        '...what is here stays',
        [now.bytes, now.parts, now.lease, await p.file(DIR, 'part-000.bin')],
        [4, [4], undefined, 4]
      );
    }
  {
    // the conversion is another one by now, so what is here can't go on: it goes only once the new one begins
    const p = await page({
      kind: 'fetching',
      index: { v: 1, copies: { [ID]: { ...half.fetching, ver: 'v0' } }, done: {}, rolls: {} },
      files: [[DIR, 'part-000.bin', 'half']]
    });
    p.hold = 'slot';
    const ends = p.lc.downloadNow();
    await p.reached('slot');
    p.T.stop('hand');
    p.go();
    eq(
      'half of another conversion here: Stop at "slot"',
      [await ends, await p.left()],
      ['stopped', { ...NOTHING, records: 1, folders: [DIR] }]
    );
    eq('...stays too', await p.file(DIR, 'part-000.bin'), 4);
  }
  {
    const p = await page({ kind: 'direct' });
    p.slot = { ok: false, busy: { user: 'bob', name: 'B' } };
    p.hold = 'slot';
    const ends = p.lc.downloadNow();
    await p.reached('slot');
    p.T.stop('hand');
    p.go();
    eq("the slot is somebody else's, said after Stop: stopped", await ends, 'stopped');
    eq("...and Download now doesn't wait for it", p.lc.nowState().why, '');
  }
  {
    // the store switched: the index is the new one's, with a whole copy of the same item
    const p = await page({ kind: 'original' });
    p.hold = 'dir';
    const ends = p.lc.downloadNow();
    await p.reached('dir');
    p.T.stop('store');
    p.st.idx.copies = { [ID]: { ...begun, complete: true } };
    p.go();
    await ends;
    eq("a stop that switched the store: the other one's copy stays", p.st.idx.copies[ID]?.complete, true);
  }
  {
    const p = await page({ kind: 'original' });
    p.hold = 'retry';
    p.cut = true;
    const ends = p.lc.downloadNow();
    await p.reached('retry');
    p.cut = false;
    p.T.stop('hand');
    eq(
      'Stop while a cut download waits to go on',
      [await ends, await p.left()],
      ['stopped', { asked: 1, records: 1, folders: [DIR], slots: [] }]
    );
    eq('...what came stays', await p.file(DIR, 'part-000.bin'), 4);
  }

  for (const when of ['write', 'close']) {
    const p = await page({ kind: 'original' });
    p.full = 'part-000.bin ' + when;
    await p.quiet();
    await p.left();
    const row = p.posts.find(x => x.type === 'copy');
    eq(`ahead: the storage is full at a ${when}`, [row?.action, row?.reason], ['failed', 'space']);
    eq('...said once', p.toasts.slice(1), ['Not downloaded ahead — Download failed: out of storage space.']);
  }

  // a movie in pieces (three of 1 MB), the storage full after the first
  for (const when of ['write', 'close']) {
    const p = await page({ kind: 'cached', type: 'Movie' });
    p.full = 'p1 ' + when;
    const roll = await p.lc.roll(ID, { pos: 0 });
    for (let i = 0; i < 3; i++) await p.tick(); // (the init, then the parts)
    p.media.length = 0;
    for (let i = 0; i < 12; i++) {
      p.skew += 130000;
      await p.tick();
    }
    const dirs = await p.left();
    const at = dirs.folders[0];
    eq(`pieces: the storage is full at a ${when}: no part is asked for again`, p.media.length, 0);
    eq('...said once', p.toasts, ["This browser's storage is full: the rest of the movie streams."]);
    eq('...and reported', p.posts.filter(x => x.type === 'storage' && x.reason === 'full').length, 1);
    eq(
      '...the part that is here is kept',
      [(await p.index()).rolls[ID].parts, await p.file(at, 'p0')],
      [{ 0: MB }, MB]
    );
    eq('...and nothing of the one that is not', await p.file(at, 'p1'), undefined);
    const Loader = roll.loaders().fLoader;
    const got = await new Promise((onSuccess, onError) =>
      new Loader().load({ url: '', rangeStart: 9, rangeEnd: 99, frag: { sn: 'initSegment' } }, null, {
        onSuccess,
        onError
      })
    );
    eq('...it plays from the disk', [got.data.byteLength, p.media.length], [90, 0]);
    roll.close();
  }

  {
    const p = await page({ kind: 'cached', type: 'Movie' });
    p.full = 'init close';
    const roll = await p.lc.roll(ID, { pos: 0 });
    for (let i = 0; i < 12; i++) {
      p.skew += 130000;
      await p.tick();
    }
    eq('pieces: no room for the init: asked for once, and said', [p.media, p.toasts.length], [[0], 1]);
    roll.close();
  }

  {
    const p = await page({ kind: 'original' });
    unhandled = [];
    p.offline = true;
    await p.lc.downloadNow();
    await turns();
    eq('a telemetry row the network loses is no error of the page', unhandled, []);
  }
  {
    const p = await page({ kind: 'original' }),
      calls = [];
    const offs = ['a', 'b', 'c'].map(name =>
      p.lc.onChange(() => {
        calls.push(name);
        if (name === 'a') offs[0]();
      })
    );
    p.T.emit();
    eq('onChange: each hears a change, also after one that stops as it hears it', calls.splice(0), ['a', 'b', 'c']);
    offs[1]();
    p.T.emit();
    eq('...and none once it has stopped', calls, ['c']);
  }
  {
    // (a conversion can't resume: one taken for failed is deleted)
    const p = await page({ kind: 'cached' }),
      said = [];
    const hear = e => said.push(e.message);
    process.on('uncaughtException', hear);
    const off = p.lc.onChange(() => {
      throw new Error('drawing');
    });
    eq('a listener that throws: the download is saved all the same', (await p.lc.downloadNow()) ?? 'saved', 'saved');
    eq('...whole', (await p.index()).copies[ID]?.complete, true);
    off();
    // (the page throws it from a timer: one set after its last comes after that)
    await new Promise(done => setTimeout(done));
    process.off('uncaughtException', hear);
    eq("...and the error is the page's", [...new Set(said)], ['drawing']);
  }
  eq('no promise failed unheard', unhandled, []);
  reachedEnd = true;
  if (failures) {
    console.error(failures + ' FAILED');
    process.exit(1);
  }
  console.log('all tests of downloads that end early passed');
})().catch(e => {
  console.error(e);
  process.exit(1);
});
