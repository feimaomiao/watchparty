// The room page for a harness: loaded before room.js, which is then the real one, whole. R is on window.__wpRoomApp,
// for the harness to write functions of its own over. The page doesn't start by itself (no sign-in, no socket):
// startRoom() does that.
var startRoom;
document.addEventListener = function (type, does) {
  if (type !== 'DOMContentLoaded') return EventTarget.prototype.addEventListener.apply(this, arguments);
  startRoom = does;
  delete document.addEventListener;
};
// room.js draws the bar, the homepage and the info view as it loads, whichever a harness is about: the places
// (room.html) that its page doesn't have are out of sight.
(function () {
  var rest = document.createElement('div');
  rest.hidden = true;
  rest.innerHTML = [
    'wp-home',
    'wp-side',
    'wp-homelink',
    'wp-homelink-t',
    'wp-find',
    'wp-stage',
    'wp-video',
    'wp-mini',
    'wp-info',
    'wp-info-body',
    'wp-over',
    'wp-bar'
  ]
    .filter(function (id) {
      return !document.getElementById(id);
    })
    .map(function (id) {
      return '<div id="' + id + '"></div>';
    })
    .join('');
  document.body.appendChild(rest);
})();
