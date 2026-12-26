function drawn() {
  window.__wpUiBase['react-dom'].flushSync();
}
// Text into a field, as a person types it: React hears no plain `field.value = ...`.
function typeIn(field, text) {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value').set.call(field, text);
  field.dispatchEvent(new Event('input', { bubbles: true }));
  drawn();
}
// What a browser tells the document when the element that has the pointer is taken away. (It captures none for an event a
// script made: run-chat.ts has the real one.)
function lostPointer() {
  document.dispatchEvent(new PointerEvent('lostpointercapture', { bubbles: true, pointerId: 1 }));
}
function whenReadyOrLate(ready, then, tries = 200) {
  if (ready() || !tries) then();
  else setTimeout(() => whenReadyOrLate(ready, then, tries - 1), 10);
}
var uncaught = [];
window.addEventListener('error', function (e) {
  uncaught.push(e.message);
});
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
  if (window.__WATCHPARTY_BASE == null) window.__WATCHPARTY_BASE = new URL('../../web/dist', location.href).href;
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
    socket: function () {
      return new window.WebSocket('ws://harness.invalid/ws');
    },
    nowItem: function () {
      return null;
    },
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
