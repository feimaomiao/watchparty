export const nothing: object = new Proxy(function () {}, {
  get: (f, key): unknown => (key === 'prototype' ? f.prototype : nothing),
  apply: () => nothing,
  construct: () => ({})
});
