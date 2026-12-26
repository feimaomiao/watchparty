var startRoom;
document.addEventListener = function (type, does) {
  if (type !== 'DOMContentLoaded') return EventTarget.prototype.addEventListener.apply(this, arguments);
  startRoom = does;
  delete document.addEventListener;
};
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
