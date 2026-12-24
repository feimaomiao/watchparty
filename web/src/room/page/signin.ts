// Signing in to Jellyfin: Quick Connect, once per browser.
import { codeOf } from '../../shared/errors.ts';
import { parseJson } from '../../shared/json.ts';
import { flag, number, shape, text } from '../../shared/shape.ts';
import type { SignIn } from '../app.ts';
import { BASE, R } from './core.ts';
import { el } from '../dom.ts';
import { tooOld } from '../jellyfin-address.ts';
import { HttpError, err, jf } from './jellyfin.ts';
import { pref, setPref } from './prefs.ts';

const readSignIn = shape({ token: text }, { server: text, user: text, name: text });
/** What a sign-in before this one left here. */
export function loadAuth(): SignIn | null {
  const kept = readSignIn(parseJson(pref('wp_room_auth', null)));
  R.A = kept?.token ? kept : null;
  return R.A;
}
/** Jellyfin has dropped it, or never took it. */
export function forgetAuth(): void {
  setPref('wp_room_auth', null);
  R.A = null;
}
export function signOut(): void {
  const done = (): void => location.reload();
  // Forgotten here first: an open /admin page renews its session with this sign-in, and must not
  // while the rest is under way (the calls below use the copy in memory). Then an administrator's
  // session at /admin, which was opened with it, ends with it (keepalive: the page is leaving).
  setPref('wp_room_auth', null);
  try {
    const adminAt = new URL(BASE + '/admin', location.href);
    fetch(adminAt.pathname + '/session', {
      method: 'DELETE',
      keepalive: true,
      headers: { 'Content-Type': 'application/json', 'X-Jellyfin-Token': R.A?.token ?? '' },
      body: JSON.stringify({ path: adminAt.pathname })
    }).catch(() => {});
  } catch {}
  jf('/Sessions/Logout', { method: 'POST' }).then(done, done); // the token dies in Jellyfin too
}

// /admin's sign-in page sends a browser here for Quick Connect (its "Use Quick Connect": admin-signin.js)
// and leaves a mark in the tab; signed in, the tab goes back there, where that sign-in opens the
// page. The mark is a time and the page of /admin that was asked for, and is good for a while only.
const ADMIN_QC_MS = 15 * 60 * 1000,
  ADMIN_MARK = 'wp_admin_qc';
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
const CODE_MS = 9 * 60 * 1000; // codes expire: a fresh one after this long

/** The sign-in screen, until somebody has: `then` goes on from there. */
export function signIn(then: () => void): void {
  R.resetTheme(); // (no room's colors here)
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
        setPref('wp_room_auth', JSON.stringify(R.A));
        if (backToAdmin()) return;
        el('wp-signin').hidden = true;
        then();
      })
      .catch((e: unknown) => {
        // Jellyfin turned the secret down (unknown, expired): a fresh code. A blip on the network
        // (a timeout, a 5xx, offline) keeps the code the viewer may be typing in, and asks again.
        const rejected = codeOf(e) === 'auth' || (e instanceof HttpError && [400, 401, 403, 404].includes(e.status));
        setTimeout(rejected || expired() ? again : poll, 3000);
      });
  };
  poll();
}
