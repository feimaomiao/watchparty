// window.__wpUiBase for a script that runs in Node: whatever is taken from it, called or made is this again, so React is
// there and draws nothing.
export const nothing: object = new Proxy(function () {}, {
  get: (f, key): unknown => (key === 'prototype' ? f.prototype : nothing),
  apply: () => nothing,
  construct: () => ({})
});
