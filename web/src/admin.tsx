import { mount } from './ui/page.tsx';
import { App } from './admin/app.tsx';
import { createAdmin, unsaved } from './admin/model.ts';
import { adminPath } from './admin/path.ts';
import { createSession, type Session } from './admin/session.ts';
import { pageData } from './admin/settings.ts';
import { watchCalls } from './admin/watch-calls.ts';
import { ADMIN_SESSION_S } from './shared/limits.gen.ts';

declare global {
  interface Window {
    __wpAdminFetch?: Session['fetch'];
  }
}

try {
  const at = sessionStorage.getItem('wp_admin_at');
  sessionStorage.removeItem('wp_admin_at');
  sessionStorage.removeItem('wp_admin_in');
  if (at && /^#[a-z]+$/.test(at) && !location.hash) history.replaceState(null, '', at);
} catch {}

const session = createSession(adminPath());
window.__wpAdminFetch = session.fetch;
const RENEW_MS = (ADMIN_SESSION_S * 1000) / 3;
setInterval(() => void session.renew(), RENEW_MS);

function Unreadable(): never {
  throw new Error('/admin came without its settings');
}

const page = pageData(document),
  node = document.getElementById('app');
if (!node) throw new Error('no #app on this page');
if (!page) mount(node, <Unreadable />);
else {
  const admin = createAdmin(page, session, shown => {
    location.hash = '#' + shown;
  });
  addEventListener('beforeunload', e => {
    if (!unsaved(admin.store.get()).size) return;
    e.preventDefault();
    e.returnValue = ''; // (Chrome before 119 asks for this one)
  });
  mount(node, <App admin={admin} calls={watchCalls(session).store} />);
}
