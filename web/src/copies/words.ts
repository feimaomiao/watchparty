import { codeOf, thrown } from '../shared/errors.ts';
import { flag, number, shape, text } from '../shared/shape.ts';
import type { Shaped } from '../shared/shape.ts';
import type { Job } from './job.ts';

export function fmtBytes(n: number | null | undefined): string {
  if (n == null || isNaN(n)) return '?';
  if (n >= 1e9) return (n / 1e9).toFixed(n >= 1e11 ? 0 : 1) + ' GB';
  if (n >= 1e6) return Math.round(n / 1e6) + ' MB';
  return Math.max(0, Math.round(n / 1e3)) + ' KB';
}
export function fmtRate(bps: number): string {
  return bps >= 1e6 ? +(bps / 1e6).toFixed(1) + ' Mbps' : Math.round(bps / 1e3) + ' kbps';
}
export function fmtEta(s: number): string {
  if (!(s > 0) || !isFinite(s)) return '';
  if (s < 90) return Math.round(s) + ' s';
  if (s < 5400) return Math.round(s / 60) + ' min';
  return (s / 3600).toFixed(1) + ' h';
}
/** Who holds the server's one conversion slot (watchparty /copies/slot). */
export const readBusy = shape({}, { busy: flag, user: text, name: text, item: text, secs: number });
export type Busy = Shaped<typeof readBusy>;

// Someone else holds it.
export function slotText(busy: Busy | null | undefined): string {
  const mins = busy?.secs && busy.secs >= 60 ? Math.round(busy.secs / 60) : 0;
  return (
    (busy?.user || 'Someone') +
    ' is converting ' +
    (busy?.name || 'a movie') +
    ' right now' +
    (mins ? ' (for ' + mins + ' min)' : '') +
    '. The server converts one movie at a time, so this one can start when theirs is done.'
  );
}
export function kbps(bps: number | null | undefined): number | null {
  return bps && bps > 0 ? Math.round(bps / 1000) : null;
}
/** What went wrong, for the viewer. e: an error, or as much of one as a `code` (the dialog's). */
export function explain(e: unknown): string {
  const c = codeOf(e),
    message = thrown(e).message;
  if (c === 'forbidden')
    return 'your Jellyfin account isn\'t allowed to download (ask the server owner to turn on "Allow media downloading").';
  if (c === 'space') return message + '.';
  if (c === 'refuse') return 'Jellyfin has no single-file version of this for this browser.';
  if (c === 'slot') return slotText(typeof e === 'object' && e && 'busy' in e ? readBusy(e.busy) : null);
  if (c === 'slotdown')
    return message === 'auth'
      ? "the watch party server couldn't confirm your Jellyfin sign-in — reload the page and try again."
      : "couldn't book the conversion with the watch party server — try again.";
  if (c === 'permission') return 'no permission for the copies folder.';
  if (c === 'nofolder') return 'pick a folder first.';
  if (c === 'badrecord')
    return "the list of them has an entry this version of the page can't read. Nothing was deleted, and nothing downloads for now.";
  if (c === 'badindex' || c === 'error') return "the list of them can't be read. Nothing was deleted.";
  if (c === 'noindex') return 'the copies went to another place meanwhile.';
  if (c === 'badanswer') return "Jellyfin's answer can't be read.";
  if (c === 'unsupported') return "this browser can't store copies there.";
  if (c === 'short') return 'the copy came out incomplete (' + (message || 'size mismatch') + ').';
  if (c === 'probe')
    return "couldn't check the saved copy plays (" + ((message !== 'probe' && message) || 'no answer') + ').';
  if (thrown(e).name === 'QuotaExceededError') return 'out of storage space.';
  return message || String(c) || 'unknown error';
}
// what the progress card says: {pct (0-99, or null when the size isn't known), text}
export function jobProgress(job: Pick<Job, 'rec' | 'sink' | 'speed' | 'state' | 'waitShown'>) {
  const target = job.rec ? job.rec.expected || job.rec.estimate : 0,
    got = job.sink ? job.sink.bytes() : job.rec ? job.rec.bytes : 0;
  const pct = target ? Math.min(99, Math.floor((got / target) * 100)) : null;
  const eta = job.speed > 0 && target ? fmtEta((target - got) / job.speed) : '';
  return {
    pct: pct,
    text:
      job.state === 'planning'
        ? 'Asking Jellyfin…'
        : job.state === 'verifying'
          ? job.waitShown
            ? 'Downloaded. Checking the copy when this tab is in front…'
            : 'Checking the copy…'
          : job.state === 'retrying'
            ? 'Connection lost — retrying from ' + fmtBytes(job.rec?.bytes) + '…'
            : (pct != null ? pct + '% · ' : '') +
              fmtBytes(got) +
              (target ? ' of ' + (job.rec?.expected ? '' : '~') + fmtBytes(target) : '') +
              (job.speed > 0 ? ' · ' + fmtBytes(job.speed) + '/s' : '') +
              (eta ? ' · ' + eta + ' left' : '')
  };
}
