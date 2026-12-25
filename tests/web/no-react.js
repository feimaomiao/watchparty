// window.__wpUiBase for a script that runs in Node: whatever is taken from it, called or made is this again, so React is
// there and draws nothing.
'use strict';
const nothing = new Proxy(function () {}, {
  get: (f, key) => (key === 'prototype' ? f.prototype : nothing),
  apply: () => nothing,
  construct: () => ({})
});
module.exports = { nothing };
