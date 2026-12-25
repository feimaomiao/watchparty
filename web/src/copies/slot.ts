import { host } from '../room/host.ts';
import { CodedError } from '../shared/errors.ts';
import { flag, shape, text } from '../shared/shape.ts';
import type { Shaped } from '../shared/shape.ts';
import { readIndexAnswer } from './index-file.ts';
import type { CopyRecord } from './index-file.ts';
import type { Booking } from './job.ts';
import { freshSession, slotSrc } from './plan.ts';
import type { Conversion } from './plan.ts';
import type { Asked } from './plans.ts';
import { itemName } from './record.ts';
import { BASE, err, jfAuth, st, token } from './state.ts';
import { saveIndex } from './store.ts';
import { readBusy } from './words.ts';
import type { Busy } from './words.ts';

// -- the server's one conversion slot (watchparty /copies/slot; see the server for why) --
const readSlot = shape({}, { ok: flag, lease: text, file: text, ver: text, source: text, error: text, busy: readBusy });
type SlotAnswer = Shaped<typeof readSlot> & { status: number };
/** What the server's notices say of a booking's end. */
type Outcome = 'done' | 'stopped' | 'failed';
type SlotAsk =
  | { op: 'take'; token: string; item: string; [more: string]: unknown }
  | { op: 'renew'; lease: string }
  | { op: 'free'; lease: string; outcome: Outcome; why: string; bytes?: number | null };

/** The slot is somebody else's: explain() says whose. */
class SlotTaken extends CodedError {
  readonly busy: Busy;
  constructor(busy: Busy) {
    super('slot');
    this.busy = busy;
  }
}

// text/plain bodies: a simple cross-origin request, no preflight (like /telemetry)
export function slotCall(body: SlotAsk): Promise<SlotAnswer> {
  return fetch(BASE + '/copies/slot', { method: 'POST', body: JSON.stringify(body), cache: 'no-store' }).then(r =>
    r
      .json()
      .catch(() => ({}))
      .then((j: unknown) => ({ ...readSlot(j), status: r.status }))
  );
}
export function bookSlot(job: Booking, plan: Conversion & Pick<Asked, 'item'>): Promise<void> {
  freshSession(plan);
  const take: SlotAsk = {
    op: 'take',
    token: token(),
    item: job.itemId,
    name: itemName(plan.item),
    size: plan.estimate,
    dl: plan.dl,
    auto: !!job.auto,
    src: slotSrc(plan.url),
    sourceSize: plan.sourceSize,
    runTicks: plan.item.RunTimeTicks || 0
  };
  return slotCall(take).then(
    j => {
      if (j.ok && j.file) {
        job.file = j.file;
        job.ver = j.ver ?? null;
        job.source = j.source || 'jellyfin';
      }
      if (j.ok && !j.lease && j.file) return;
      if (j.ok && j.lease) {
        job.lease = j.lease;
        job.renewT = setInterval(() => {
          // a closed tab stops this: the booking lapses
          renew(0);
        }, 30000);
        return;
      }
      if (j.status === 409 && j.busy) {
        st.slot = j.busy;
        throw new SlotTaken(j.busy);
      }
      throw err('slotdown', j.error);
    },
    () => {
      throw err('slotdown');
    }
  );
  // one renewal lost to a network drop is tried again soon: a background tab's timers may wait a
  // minute, and two missed renewals would let the booking lapse (90 s)
  function renew(n: number): void {
    if (!job.lease) return;
    slotCall({ op: 'renew', lease: job.lease }).then(
      k => {
        // lapsed meanwhile (a sleeping laptop): book again if it's free; keep downloading either way
        if (!k.ok && job.lease)
          slotCall(take).then(
            m => {
              if (!(m.ok && m.lease)) return;
              job.lease = m.lease;
              if (job.rec) {
                job.rec.lease = m.lease;
                void saveIndex();
              }
            },
            () => {}
          );
      },
      () => {
        if (n < 3) setTimeout(() => renew(n + 1), 5000);
      }
    );
  }
}
// outcome (+ why, of a failure) is for the server's notices only
export function releaseSlot(job: Booking, outcome: Outcome, why?: string): void {
  clearInterval(job.renewT);
  const lease = job.lease;
  job.lease = null;
  if (job.rec?.lease) {
    delete job.rec.lease;
    void saveIndex();
  }
  if (lease)
    slotCall({
      op: 'free',
      lease: lease,
      outcome: outcome,
      why: why || '',
      bytes: job.rec ? job.rec.bytes : null
    }).then(null, () => {});
}
/** Where each moment of the conversion is (fmp4.py), from fragment `from` on. file: the booking's ticket for it. */
export function askIndex(file: string, from: number, signal?: AbortSignal): Promise<Response> {
  return fetch(BASE + '/copies/index?t=' + encodeURIComponent(file) + '&from=' + from, { cache: 'no-store', signal });
}
const NO_FRAGMENTS = 999999999; // (from past the last one)
/** Whether the server has all of it, and what it says of the whole. */
export const askDone = (file: string) =>
  askIndex(file, NO_FRAGMENTS)
    .then((r): Promise<unknown> => r.json())
    .then(readIndexAnswer);
// A conversion is written whole into Jellyfin's transcode cache (ffmpeg runs ahead at ~80x) and
// stays there after the download until the daily cleanup — measured 2026-10-13, 13 finished
// copies still cached. Stopping the encoding by the download's own device + play session deletes
// it (204, file gone). Best effort; a record keeps the ids until it worked.
export function freeServerCopy(rec: Pick<CopyRecord, 'dl'>): void {
  const dl = rec.dl;
  if (!dl) return;
  fetch(
    host().jellyfinUrl(
      'Videos/ActiveEncodings?deviceId=' +
        encodeURIComponent(dl.device) +
        '&playSessionId=' +
        encodeURIComponent(dl.session)
    ),
    { method: 'DELETE', headers: { Authorization: jfAuth() } }
  ).then(
    r => {
      if (r.ok && rec.dl === dl) {
        delete rec.dl;
        void saveIndex();
      }
    },
    () => {}
  );
}
