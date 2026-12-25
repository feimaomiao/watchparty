// -- script errors, as telemetry (jserror rows; 2026-11-11) --
const whole = (base: string): string => base.replace(/\/+$/, '');

// Whose a page error is, by the file it came from: this server's script ('room.js', ...), '' for
// one the browser hid ("Script error." with no file: a script from another origin loaded without
// CORS), or null (another script's: hls.js's, an extension's, or the browser's own with no file,
// such as ResizeObserver's loop warning).
export function errSource(filename: string | undefined, base: string, msg?: string): string | null {
  if (!filename) return /^(Uncaught )?Script error\.?$/.test(msg ?? '') ? '' : null;
  const f = filename.replace(/[?#].*$/s, ''),
    b = whole(base);
  if (b && f.indexOf(b + '/') === 0) return f.slice(b.length + 1).slice(0, 40);
  return null;
}
// a message or stack with no URL query strings (stream URLs carry api_key, copies ?t= tickets), blob: URLs
// shortened, and of another site's URL only which site (KLIPY's have the host's key in the path); at most
// max chars. base: this server, whose own keep their path
export function cleanErrText(text: string, max?: number, base = ''): string {
  const b = whole(base);
  return text
    .replace(/(blob:[^\s)'"]*)/g, 'blob:')
    .replace(/([a-z][a-z0-9+.-]*:\/\/)([^\s\/?#)'"]*)[^\s"]*/gi, (url: string, scheme: string, site: string) => {
      if (b && url.indexOf(b + '/') === 0) return url;
      const end = /[)'\].,;:]*$/.exec(url.slice(scheme.length + site.length));
      return scheme + site.replace(/^.*@/, '') + (end?.[0] ?? '');
    })
    .replace(/\?[^\s)'"#]*/g, '')
    .replace(/[\u0000-\u001f]+/g, ' ')
    .slice(0, max || 200);
}
// the first stack lines that are this server's (a frame "at f (https://wp/x.js:1:2)" -> "at f (x.js:1:2)")
export function errStack(stack: string, base: string, lines = 6): string {
  const at = whole(base) + '/',
    ours = stack
      .split('\n')
      .slice(1, 1 + lines)
      .map(l => l.trim().replaceAll(at, ''));
  return cleanErrText(ours.join(' | '), 600, base);
}
