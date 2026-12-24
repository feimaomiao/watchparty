// JSON from outside this page's code: what the browser kept, what another browser or a server sent.

/** What the text says, or null when it isn't JSON. Unknown until somebody looks. */
export function parseJson(text: unknown): unknown {
  if (typeof text !== 'string') return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
