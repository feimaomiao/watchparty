// /admin: the settings and the calls going on. The server puts what it shows into the page (render_admin); without a
// session it answers with admin-signin.tsx's page instead.
import { mount } from './ui/page.tsx';
import { App } from './admin/app.tsx';
import { createAdmin, unsaved } from './admin/model.ts';
import { adminPath } from './admin/path.ts';
import { createSession, type Session } from './admin/session.ts';
import { pageData } from './admin/settings.ts';
import { watchCalls } from './admin/watch-calls.ts';

declare global {
  interface Window {
    /** fetch() for /admin's own addresses, signed in again when the session has run out. */
    __wpAdminFetch?: Session['fetch'];
  }
}

// the sign-in page's marks: it got in, and the page (#calls) the address named when it did
try {
  const at = sessionStorage.getItem('wp_admin_at');
  sessionStorage.removeItem('wp_admin_at');
  sessionStorage.removeItem('wp_admin_in');
  if (at && /^#[a-z]+$/.test(at) && !location.hash) history.replaceState(null, '', at);
} catch {}

const session = createSession(adminPath());
window.__wpAdminFetch = session.fetch;
setInterval(() => void session.renew(), 300000); // a session is short on purpose (admin.py ADMIN_SESSION_S)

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
