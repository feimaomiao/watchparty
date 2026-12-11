// A party room's window.__wpHost for the harness pages. chat-overlay.js runs only under one (room.js
// sets the real one before it loads chat-overlay.js: see `window.__wpHost = {` in web/room.js), so a
// page loads this first. Each module reads the host at call time, so a page changes what its test
// needs on window.__wpHost afterwards: token(), nowItem(), pause(), admin()... Not a harness itself
// (run-tests.sh runs render-*.html).
(function () {
  // the modules load their siblings from beside themselves: ../../web, as room.html's base is its own
  if (window.__WATCHPARTY_BASE == null) window.__WATCHPARTY_BASE = new URL('../../web', location.href).href;
  window.__wpHost = {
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
    apiClient: function () {
      return {
        deviceId: function () {
          return 'harness-dev';
        }
      };
    }
  };
})();
