// room.html's, at the end of its body.
import { serverPath } from '../shared/page.ts';

const base = serverPath();
// the help links: help.html sits at <base>/, which a relative link from /room/<id> would miss
for (const link of document.querySelectorAll('[data-wp-help]')) link.setAttribute('href', base + '/help.html');
// the npm packages (React) and the page itself, run in this order (async = false)
for (const name of ['ui-base.js', 'room.js']) {
  const script = document.createElement('script');
  script.src = `${base}/${name}`;
  script.async = false;
  document.body.appendChild(script);
}
