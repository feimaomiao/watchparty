// /admin's page for a harness, without a server: the settings the server puts in it, and answers to what it asks. The
// harness loads its stylesheets, this, ui-base.js and admin.js, in that order. As globals: posts (what Save sent),
// answers.save(body) (what it is told, or a promise of it), ok(name, fine, info), wait(ms), until(what),
// put(id, value) (types into a field) and done(TITLE). Not a harness itself (run-tests.sh runs render-*.html).
var posts = [],
  bad = [],
  thrown = [], // what nobody caught, taken off Chrome's log: a harness looks whether it was to be expected
  answers = {
    save: function () {
      return { status: 200, body: { ok: true, secrets: {} } };
    }
  };
window.addEventListener('error', function (e) {
  thrown.push(e.message);
  e.preventDefault();
});
// Chrome draws next to no frames under run-tests.sh's virtual time, and Base UI waits for one to take a popup away
window.requestAnimationFrame = function (f) {
  return setTimeout(function () {
    f(performance.now());
  }, 16);
};
window.cancelAnimationFrame = clearTimeout;
// its window is narrow, and the drawer there only while it is open
window.matchMedia = function () {
  return Object.assign(new EventTarget(), { matches: true });
};
document.body.insertAdjacentHTML('beforeend', '<div id="app">Loading…</div>');
(function () {
  var s = document.createElement('script');
  s.type = 'application/json';
  s.id = 'adminData';
  s.textContent = JSON.stringify({
    settings: {
      ...{ instanceName: 'Film club', reactionSet: ['👍', '😂'], sevenTv: { enabled: true, setIds: ['global'] } },
      ...{ historySize: 50, callStun: [], relayProbe: false, partyCopies: true, roomGraceMin: 240, copyCacheGb: 40 },
      ...{ copyCacheDays: 30, jellyfinPublicUrl: '', jellyfinServerUrl: '', jellyfinAuth: true, emotePollMin: 20 },
      ...{ turnKeyId: '', turnUrls: [], turnTtlS: 86400, turnForce: false, ntfyUrl: '', ntfyTopic: 'films' },
      ...{ clientIpHeader: 'X-Forwarded-For', ffmpeg: 'ffmpeg' }
    },
    kept: { adminPassword: false, klipyKey: true, turnKeyToken: false, turnSecret: false, ntfyToken: false },
    status: { emotes: '2 emotes', calls: 'No relay', jellyfin: 'Not asked' }
  });
  document.body.append(s);
})();
window.fetch = function (url, opts) {
  var a = { status: 404, body: {} };
  if (/\/calls\.json$/.test(url)) {
    var call = { start: 1, durationS: 60, people: { al: { cam: true } }, peak: 1, joins: 1, reconnects: 0, drops: 0 };
    a = { status: 200, body: { now: 2, live: [], recent: [call], events: [], layoutUsage: {} } };
  } else if (opts && opts.method === 'POST') {
    posts.push(JSON.parse(opts.body));
    a = answers.save(posts[posts.length - 1]);
  }
  return Promise.all([a, wait(20)]).then(function (got) {
    return new Response(JSON.stringify(got[0].body), { status: got[0].status });
  });
};
function ok(name, fine, info) {
  if (!fine) bad.push(name + (info === undefined ? '' : ' ' + JSON.stringify(info)));
}
function wait(ms) {
  return new Promise(function (r) {
    setTimeout(r, ms);
  });
}
async function until(what) {
  for (var i = 0; i < 100; i++) {
    if (what()) return;
    await wait(20);
  }
  bad.push('waited in vain for ' + what);
}
function el(id) {
  return document.getElementById(id);
}
// as a keyboard does: React hears the event, and looks whether the value is another one
function put(id, value) {
  var f = el(id),
    own = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(f), 'value');
  own.set.call(f, value);
  f.dispatchEvent(new Event('input', { bubbles: true }));
}
function done(name) {
  document.title = bad.length ? name + '_FAIL: ' + bad.join('; ') : name + '_OK';
}
