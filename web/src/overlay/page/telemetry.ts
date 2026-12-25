import { host } from '../../room/host.ts';
import type { Config } from '../../shared/config.ts';
import { thrown } from '../../shared/errors.ts';
import { lsGet } from '../../shared/storage.ts';
import { cleanErrText, errSource, errStack } from '../errors.ts';
import { BASE, state } from './core.ts';
import { isElement } from './find.ts';

// ---- a page started, and errors in this server's scripts (telemetry; 2026-11-11: a viewer's room
// in a second browser profile had no copies, and nothing said it was another browser) ----
function telPost(row: object): void {
  const body = JSON.stringify(row);
  try {
    if (navigator.sendBeacon(BASE + '/telemetry', body)) return;
  } catch {} // (a browser without it, too)
  try {
    fetch(BASE + '/telemetry', { method: 'POST', body, keepalive: true }).catch(function () {});
  } catch {}
}
let pageSent = false,
  staleSent = false;
function pageRow(reason: 'start' | 'stale', cfg?: Config): object {
  const so = host().streamOnly();
  return {
    type: 'page',
    ts: new Date().toISOString(),
    user: host().user() || '',
    deviceId: host().deviceId(),
    build: state.build || cfg?.build || '',
    store: lsGet('wp_lc_store') === 'folder' ? 'folder' : 'browser',
    copiesOn: cfg?.partyCopies,
    streamOnly: so ?? undefined,
    hidden: document.hidden,
    reason
  };
}
// this tab runs an older build than the server's now (open across a deploy): a page row, once, that
// says so (the server's log marks it STALE)
export function staleReport(): void {
  if (staleSent) return;
  staleSent = true;
  telPost(pageRow('stale'));
}
export function pageReport(cfg: Config): void {
  if (pageSent) return;
  pageSent = true;
  telPost(pageRow('start', cfg));
}
// one row per error (its first time), again at its 10th and 100th; at most ERR_MAX rows a page
const ERR_MAX = 12,
  seen = new Map<string, number>();
let sent = 0;
function onPageError(msg: string, file: string | undefined, line: number, col: number, stack: string): void {
  const src = errSource(file, BASE, msg);
  if (src === null) return; // not ours
  const key = msg + '|' + src + '|' + line,
    n = (seen.get(key) ?? 0) + 1;
  seen.set(key, n);
  if ((n !== 1 && n !== 10 && n !== 100) || sent >= ERR_MAX) return;
  sent++;
  telPost({
    type: 'jserror',
    ts: new Date().toISOString(),
    user: host().user() || '',
    file: src || '(hidden)',
    line: line || 0,
    col: col || 0,
    count: n,
    msg: cleanErrText(msg, 200, BASE),
    stack: errStack(stack, BASE)
  });
}
const stackOf = (e: unknown): string =>
  typeof e === 'object' && e !== null && 'stack' in e && typeof e.stack === 'string' ? e.stack : '';
export function watchErrors(): void {
  window.addEventListener('error', function (e) {
    if (isElement(e.target)) return; // (a failed <img>/<script> load: not a script error)
    onPageError(e.message || 'error', e.filename, e.lineno, e.colno, stackOf(e.error));
  });
  window.addEventListener('unhandledrejection', function (e) {
    const why: unknown = e.reason,
      stack = stackOf(why),
      { name, message } = thrown(why);
    // whose: the first stack frame naming a file
    const m = /(https?:\/\/[^\s)]+?):(\d+):(\d+)/.exec(stack);
    if (!m) return; // (a rejection with no stack: can't tell whose)
    onPageError('unhandled rejection: ' + (message || name || String(why)), m[1], Number(m[2]), Number(m[3]), stack);
  });
}
