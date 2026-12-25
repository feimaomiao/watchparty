// A party room's window.__wpHost for the harness pages. chat-overlay.js runs only under one (room.js
// sets the real one before it loads chat-overlay.js: see web/src/room/page/page-host.ts), so a
// page loads this first. Each module reads the host at call time, so a page changes what its test
// needs on window.__wpHost afterwards: token(), nowItem(), pause(), admin()... Not a harness itself
// (run-tests.sh runs render-*.html).
// No server here: the socket is a dead one (fakeSocket() makes a scriptable one), fetch answers {} and
// beacons go nowhere; a page replaces any of these after loading this. Also for the pages, as globals:
// fakeSocket(), callStub(snap, methods) + emit(patch), fakeStream(), tileSigns(tile), uncaught (errors thrown in a
// handler, which never reach a page's checks), drawn() and typeIn().
// The views have drawn what they were told. (On a page they do a moment later, before anybody sees it.)
function drawn() {
  window.__wpUiBase['react-dom'].flushSync();
}
// Text into a field, as a person types it: React hears no plain `field.value = ...`.
function typeIn(field, text) {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value').set.call(field, text);
  field.dispatchEvent(new Event('input', { bubbles: true }));
  drawn();
}
var uncaught = [];
window.addEventListener('error', function (e) {
  uncaught.push(e.message);
});
// A page's timers wait for the whole overlay. chat-overlay.js loads its parts (overlay-*.js) itself, and time goes
// on meanwhile: on a busy machine a page that looked after 300 ms found nothing drawn yet.
(function () {
  var start = window.setTimeout,
    waiting = [];
  function parts() {
    return [].slice.call(document.querySelectorAll('script[src*="/overlay-"]'));
  }
  window.setTimeout = function () {
    if (!document.querySelector('script[src$="/chat-overlay.js"]')) return start.apply(window, arguments);
    waiting.push(arguments);
  };
  document.addEventListener(
    'load',
    function (e) {
      if (parts().indexOf(e.target) < 0) return;
      e.target.isIn = true;
      if (
        !parts().every(function (s) {
          return s.isIn;
        })
      )
        return;
      window.setTimeout = start;
      waiting.splice(0).forEach(function (args) {
        start.apply(window, args);
      });
    },
    true
  );
})();
function DeadSocket() {
  this.readyState = 0;
}
DeadSocket.prototype.send = DeadSocket.prototype.close = function () {};
window.WebSocket = DeadSocket;
window.fetch = function () {
  return Promise.resolve({
    ok: true,
    json: function () {
      return Promise.resolve({});
    }
  });
};
navigator.sendBeacon = function () {
  return true;
};
// A scriptable chat socket (window.__wpSocket): open on the next tick, every send() kept in .sent; a
// page delivers frames through its onmessage.
function fakeSocket() {
  window.__wpSocket = null;
  function FakeWebSocket(url) {
    var self = this;
    this.url = url;
    this.readyState = 0;
    this.sent = [];
    window.__wpSocket = this;
    setTimeout(function () {
      self.readyState = 1;
      if (self.onopen) self.onopen({});
    }, 0);
  }
  FakeWebSocket.prototype.send = function (d) {
    this.sent.push(d);
  };
  FakeWebSocket.prototype.close = function () {
    this.readyState = 3;
    if (this.onclose) this.onclose({});
  };
  window.WebSocket = FakeWebSocket;
}
// A scriptable window.__wpCall (the real call.js, if loaded, sees __wpCallStarted and stays inert): its
// snapshot is the defaults with `snap` over them, every method a no-op unless `methods` has it; emit(patch)
// changes the snapshot and tells the listeners. Returns the snapshot.
var emit;
function callStub(snap, methods) {
  var S = {
      inCall: false,
      id: null,
      members: [],
      audioBlocked: false,
      pressure: 0,
      local: { stream: null, mic: true, cam: false },
      caps: { up: { v: 'high', a: 64000 }, down: { v: 'high', a: 64000 } },
      peers: {}
    },
    listeners = [],
    k;
  for (k in snap || {}) S[k] = snap[k];
  emit = function (patch) {
    for (var k in patch) S[k] = patch[k];
    listeners.forEach(function (f) {
      f(S);
    });
  };
  function none() {}
  var C = {
    snapshot: function () {
      return S;
    },
    on: function (fn) {
      listeners.push(fn);
      fn(S);
      return none;
    },
    join: function () {
      return Promise.resolve();
    },
    setCam: function () {
      return Promise.resolve();
    },
    takePhoto: function () {
      return null;
    },
    onPhoto: function () {
      return none;
    }
  };
  'attach onFrame leave setMic setCaps resumeAudio setDisplayHeights reportEvent setPure setRoomPure setPhotos'
    .split(' ')
    .forEach(function (m) {
      C[m] = none;
    });
  for (k in methods || {}) C[k] = methods[k];
  window.__wpCallStarted = true;
  window.__wpCall = C;
  return S;
}
// a camera: a canvas's stream
function fakeStream() {
  var c = document.createElement('canvas');
  c.width = 320;
  c.height = 180;
  var g = c.getContext('2d');
  g.fillStyle = '#48c';
  g.fillRect(0, 0, 320, 180);
  return c.captureStream(5);
}
// What a camera's tile says over its picture. The ring counts only where it is really seen: made
// clickable for a moment, a point on the tile's top edge must hit the ring (the tile itself), not the
// video under it. '' = no ring, else its width; and the icon before the name ('' = none).
function tileSigns(tile) {
  var doc = tile.ownerDocument,
    css = doc.createElement('style'),
    ring = getComputedStyle(tile, '::before'),
    name = tile.querySelector('.wp-tile-name');
  css.textContent = '.wp-tile::before { pointer-events: auto !important; }';
  doc.head.appendChild(css);
  tile.scrollIntoView({ block: 'nearest' });
  var r = tile.getBoundingClientRect(),
    onTop = doc.elementFromPoint(r.left + r.width * 0.3, r.top + 1) === tile;
  css.remove();
  var w = /rgb\(110, 231, 168\) 0px 0px 0px (\d+px) inset/.exec(ring.boxShadow);
  return { ring: onTop && w ? w[1] : '', icon: name.getAttribute('data-wp-icon') || '' };
}
(function () {
  // the modules load their siblings from beside themselves: ../../web/dist, as room.html's base is its own
  if (window.__WATCHPARTY_BASE == null) window.__WATCHPARTY_BASE = new URL('../../web/dist', location.href).href;
  // The room's Settings sheet (web/src/home/side.tsx), as much of it as the overlay sees: the slot its parts go in,
  // opened at a part (the last one asked for: window.__wpSettingsPart) with its wp-settings event, and
  // closeSettings() for a page to close it (the real one closes by its own ✕, Escape or Back).
  var sheet = null;
  function slot() {
    if (!sheet) {
      sheet = document.createElement('aside');
      sheet.id = 'wp-settings';
      sheet.hidden = true;
      sheet.style.cssText =
        'position:fixed;left:0;top:0;bottom:0;width:420px;overflow:auto;padding:0 16px;z-index:2147483062;background:#16161c';
      document.body.appendChild(sheet);
    }
    return sheet;
  }
  function showSettings(up, part) {
    slot().hidden = !up;
    document.body.classList.toggle('wp-settings-open', up);
    if (up) window.__wpSettingsPart = part;
    window.dispatchEvent(new CustomEvent('wp-settings', { detail: { open: up } }));
  }
  window.__wpHost = {
    settingsSlot: slot,
    openSettings: function (part) {
      showSettings(true, part);
    },
    settingsChanged: function () {},
    closeSettings: function () {
      showSettings(false);
    },
    group: function () {
      return 'room:harness1';
    },
    user: function () {
      return 'Alice';
    },
    token: function () {
      return 'harness-token';
    },
    // the page's own window.WebSocket, which each page stubs (a dead one, or one it scripts): no server here
    socket: function () {
      return new window.WebSocket('ws://harness.invalid/ws');
    },
    nowItem: function () {
      return null;
    },
    // (asked at call time: a page can answer it with a fetch of its own)
    config: function () {
      return window.fetch('/config.json').then(function (r) {
        return r.json();
      });
    },
    deviceId: function () {
      return 'harness-dev';
    },
    jellyfinUrl: function (path) {
      return 'http://harness-jf.invalid/' + path;
    },
    source: function () {
      return null;
    },
    streamOnly: function () {
      return false;
    },
    callSlot: function () {
      return null;
    },
    infoUp: function () {
      return false;
    },
    picture: function () {
      return null;
    }
  };
})();
