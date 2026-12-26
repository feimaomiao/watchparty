import { codeOf } from '../../shared/errors.ts';
import { parseJson } from '../../shared/json.ts';
import { flag, number, shape, text } from '../../shared/shape.ts';
import { ADMIN_MARK, keepSignIn, keptSignIn, type SignIn } from '../../shared/sign-in.ts';
import { BASE, R } from './core.ts';
import { el } from '../dom.ts';
import { tooOld } from '../jellyfin-address.ts';
import { HttpError, err, jf } from './jellyfin.ts';

export function loadAuth(): SignIn | null {
  return (R.A = keptSignIn());
}
export function forgetAuth(): void {
  keepSignIn(null);
  R.A = null;
}
export function signOut(): void {
  const done = (): void => location.reload();
  keepSignIn(null);
  try {
    const adminAt = new URL(BASE + '/admin', location.href);
    fetch(adminAt.pathname + '/session', {
      method: 'DELETE',
      keepalive: true,
      headers: { 'Content-Type': 'application/json', 'X-Jellyfin-Token': R.A?.token ?? '' },
      body: JSON.stringify({ path: adminAt.pathname })
    }).catch(() => {});
  } catch {}
  jf('/Sessions/Logout', { method: 'POST' }).then(done, done);
}

const ADMIN_QC_MS = 15 * 60 * 1000;
const readMark = shape({ t: number }, { at: text });
export function dropAdminMark(): string | null {
  try {
    const mark = sessionStorage.getItem(ADMIN_MARK);
    sessionStorage.removeItem(ADMIN_MARK);
    return mark;
  } catch {
    return null;
  }
}
function backToAdmin(): boolean {
  const m = readMark(parseJson(dropAdminMark()));
  if (!m || !(Date.now() - m.t < ADMIN_QC_MS)) return false;
  location.replace(BASE + '/admin' + (m.at && /^#[a-z]+$/.test(m.at) ? m.at : ''));
  return true;
}

const readCode = shape({ Code: text, Secret: text }, {}),
  readState = shape({}, { Authenticated: flag }),
  readSession = shape({ AccessToken: text }, { ServerId: text, User: shape({}, { Id: text, Name: text }) });
const CODE_MS = 9 * 60 * 1000;

export function signIn(then: () => void): void {
  R.resetTheme();
  el('wp-signin').hidden = false;
  const note = el('wp-signin-note'),
    again = (): void => signIn(then);
  note.textContent = '';
  jf('/QuickConnect/Enabled')
    .then(on => {
      if (on === false) throw err('qc-off');
      return jf('/QuickConnect/Initiate', { method: 'POST' });
    })
    .then(x => {
      const qc = readCode(x);
      if (!qc) throw err('qc');
      el('wp-code').textContent = qc.Code;
      note.innerHTML = '';
      note.append(
        openJellyfin(),
        'This page carries on by itself once you enter the code. This browser gets its own sign-in (Jellyfin → Devices lists it).'
      );
      waitForCode(qc.Secret, then, again);
    })
    .catch((e: unknown) => {
      if (codeOf(e) === 'qc-off') {
        note.textContent = 'Quick Connect is off in this Jellyfin (Dashboard → General). Ask its admin to turn it on.';
        return;
      }
      note.textContent = "Can't reach Jellyfin at " + R.JF + '. Retrying…';
      const retry = (): void => void setTimeout(again, 5000);
      jf('/System/Info/Public').then(x => {
        const version = readInfo(x)?.Version;
        if (!tooOld(version, R.jfMin)) return retry();
        note.textContent =
          'This Jellyfin is too old (' +
          version +
          '): party rooms need ' +
          R.jfMin +
          ' or newer. Ask its admin to update it.';
      }, retry);
    });
}
const readInfo = shape({}, { Version: text });

function openJellyfin(): HTMLElement {
  const a = document.createElement('a');
  a.href = R.JF + '/web/#/quickconnect';
  a.target = '_blank';
  a.rel = 'noopener';
  a.className = 'wp-primary wp-signin-go';
  a.textContent = 'Open Quick Connect in Jellyfin';
  return a;
}
function waitForCode(secret: string, then: () => void, again: () => void): void {
  const t0 = Date.now(),
    expired = (): boolean => Date.now() - t0 > CODE_MS;
  const poll = (): void => {
    jf('/QuickConnect/Connect?secret=' + encodeURIComponent(secret))
      .then(async st => {
        if (!readState(st)?.Authenticated) {
          if (expired()) again();
          else setTimeout(poll, 1500);
          return;
        }
        const r = readSession(
          await jf('/Users/AuthenticateWithQuickConnect', { method: 'POST', body: { Secret: secret } })
        );
        if (!r) throw err('session');
        R.A = { server: r.ServerId, user: r.User?.Id, name: r.User?.Name, token: r.AccessToken };
        keepSignIn(R.A);
        if (backToAdmin()) return;
        el('wp-signin').hidden = true;
        then();
      })
      .catch((e: unknown) => {
        const rejected = codeOf(e) === 'auth' || (e instanceof HttpError && [400, 401, 403, 404].includes(e.status));
        setTimeout(rejected || expired() ? again : poll, 3000);
      });
  };
  poll();
}
