import { host } from '../room/host.ts';
import { CodedError } from '../shared/errors.ts';
import { COPY_SLOT_TTL_S } from '../shared/limits.gen.ts';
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

const RENEW_MS = (COPY_SLOT_TTL_S * 1000) / 3;
const readSlot = shape({}, { ok: flag, lease: text, file: text, ver: text, source: text, error: text, busy: readBusy });
type SlotAnswer = Shaped<typeof readSlot> & { status: number };
type Outcome = 'done' | 'stopped' | 'failed';
type SlotAsk =
  | { op: 'take'; token: string; item: string; [more: string]: unknown }
  | { op: 'renew'; lease: string }
  | { op: 'free'; lease: string; outcome: Outcome; why: string; bytes?: number | null };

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
        job.fileFrom = j.source || 'jellyfin';
      }
      if (j.ok && !j.lease && j.file) return;
      if (j.ok && j.lease) {
        job.lease = j.lease;
        job.renewT = setInterval(() => {
          renew(0);
        }, RENEW_MS);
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
export function forgetSlot(job: Booking): string | null | undefined {
  clearInterval(job.renewT);
  const lease = job.lease;
  job.lease = null;
  return lease;
}
export function releaseSlot(job: Booking, outcome: Outcome, why?: string): void {
  const lease = forgetSlot(job);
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
export function askIndex(file: string, from: number, signal?: AbortSignal): Promise<Response> {
  return fetch(BASE + '/copies/index?t=' + encodeURIComponent(file) + '&from=' + from, { cache: 'no-store', signal });
}
const NO_FRAGMENTS = 999999999;
export const askDone = (file: string) =>
  askIndex(file, NO_FRAGMENTS)
    .then((r): Promise<unknown> => r.json())
    .then(readIndexAnswer);
// A conversion stays in Jellyfin's transcode cache until the daily cleanup; stopping the encoding by the download's
// own device + play session deletes it.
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
