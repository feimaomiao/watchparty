// A party room's window.__wpHost for the harness pages. chat-overlay.js runs only under one (room.js
// sets the real one before it loads chat-overlay.js: see `window.__wpHost = {` in web/room.js), so a
// page loads this first. Each module reads the host at call time, so a page changes what its test
// needs on window.__wpHost afterwards: token(), nowItem(), pause(), admin()... Not a harness itself
// (run-tests.sh runs render-*.html).
(function () {
  // the modules load their siblings from beside themselves: ../../web, as room.html's base is its own
  if (window.__WATCHPARTY_BASE == null) window.__WATCHPARTY_BASE = new URL('../../web', location.href).href;
  // The room's Settings sheet (room-home.js), as much of it as the overlay sees: the slot its parts go in,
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
    apiClient: function () {
      return {
        deviceId: function () {
          return 'harness-dev';
        }
      };
    }
  };
})();
