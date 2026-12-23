// The sign-in page: what /admin answers a browser that isn't signed in. In order: a session the
// browser already holds (a link on another site arrives without its cookie); the Jellyfin sign-in it
// has on this site, so an administrator signed in on the home page is in at once; then the form, laid
// out as Jellyfin's own sign-in is: User, Password, Sign in, and under it Use Quick Connect. That one
// is the home page's sign-in (room.js signIn: the code, the wait, the browser's own token), which
// brings the tab back here once it is done (the wp_admin_qc mark; room.js backToAdmin). It is offered
// where party rooms have their Jellyfin address, and not to a browser already signed in as someone
// who is no administrator (the home page would not ask again).
(function () {
  var $ = function (id) {
    return document.getElementById(id);
  };
  var JELLYFIN = document.body.getAttribute('data-mode') === 'jellyfin';
  var path = location.pathname.replace(/^\/+/, '/').replace(/\/$/, ''),
    S = path + '/session',
    form = $('signin');
  function say(text, bad) {
    var n = $('note');
    n.textContent = text || '';
    n.className = 'note' + (bad ? ' bad' : '');
  }
  var QC = JELLYFIN && document.body.getAttribute('data-qc') === '1';
  function ask(text, bad, signedIn) {
    say(text, bad);
    $('lede').hidden = false;
    form.hidden = false;
    $('qc').hidden = !QC || !!signedIn;
    $(JELLYFIN ? 'name' : 'password').focus();
  }
  $('qc').addEventListener('click', function () {
    try {
      sessionStorage.setItem('wp_admin_qc', JSON.stringify({ t: Date.now(), at: location.hash }));
    } catch (e) {}
    location.href = path.replace(/\/admin$/, '') + '/';
  });
  function post(headers, body) {
    headers['Content-Type'] = 'application/json';
    body.path = path;
    return fetch(S, { method: 'POST', cache: 'no-store', headers: headers, body: JSON.stringify(body) });
  }
  // In: this address again, now with the session. A navigation of this page's own, so the cookie goes
  // with it even when the way here was a link on another site; and without the #page, which is kept
  // aside for the admin page to put back (to the same address WITH one, a browser only scrolls: it
  // loads nothing). Back on this page straight after, the browser did not keep the session: say so,
  // instead of going round.
  function enter() {
    try {
      sessionStorage.setItem('wp_admin_in', String(Date.now()));
      if (location.hash) sessionStorage.setItem('wp_admin_at', location.hash);
    } catch (e) {}
    location.replace(location.pathname.replace(/^\/+/, '/') + location.search);
  }
  var last = 0;
  try {
    last = +sessionStorage.getItem('wp_admin_in') || 0;
    sessionStorage.removeItem('wp_admin_in');
  } catch (e) {}
  form.addEventListener('submit', function (e) {
    e.preventDefault();
    var b = $('go'),
      name = JELLYFIN ? $('name').value.trim() : '',
      word = $('password').value;
    if (JELLYFIN && !name) {
      say('Enter your Jellyfin user name.', true);
      $('name').focus();
      return;
    }
    if (!word) {
      say('Enter your password.', true);
      $('password').focus();
      return;
    }
    b.disabled = true;
    say('Signing in…');
    post({}, { name: name, password: word }).then(
      function (r) {
        if (r.ok) return enter();
        b.disabled = false;
        if (r.status === 429)
          return say(
            'Too many wrong sign-ins: try again in ' + (r.headers.get('Retry-After') || 'a few') + ' s.',
            true
          );
        if (r.status === 503)
          return say("Jellyfin can't be reached to check this sign-in. Try again in a moment.", true);
        say(JELLYFIN ? "That isn't a Jellyfin administrator's name and password." : 'Wrong password.', true);
        $('password').select();
      },
      function () {
        b.disabled = false;
        say("The server can't be reached.", true);
      }
    );
  });
  if (Date.now() - last < 15000) {
    ask("Signed in, but this browser didn't keep it. Are cookies blocked for this site?", true);
    return;
  }
  var token = '';
  try {
    token = (JSON.parse(localStorage.getItem('wp_room_auth') || 'null') || {}).token || '';
  } catch (e) {}
  say('Signing in…');
  fetch(S, { cache: 'no-store' })
    .then(
      function (r) {
        return r.ok;
      },
      function () {
        return false;
      }
    )
    .then(function (live) {
      if (live) return enter();
      if (!token || !JELLYFIN) return ask('');
      return post({ 'X-Jellyfin-Token': token }, {}).then(
        function (r) {
          if (r.ok) return enter();
          if (r.status === 403)
            return ask(
              "The Jellyfin account signed in on this site isn't an administrator. Sign in as one:",
              false,
              true
            );
          if (r.status === 503)
            return ask("Jellyfin can't be reached to check your sign-in. Try again in a moment.", true, true);
          // (401: that sign-in has ended. Forgotten here as the home page would, so Quick Connect asks afresh)
          if (r.status === 401) {
            try {
              localStorage.removeItem('wp_room_auth');
            } catch (e) {}
          }
          ask('');
        },
        function () {
          ask('');
        }
      );
    });
})();
