const whole = (base: string): string => base.replace(/\/+$/, '');

// A browser hides another origin's script error as "Script error." with no file, and its own warnings (ResizeObserver's
// loop) have no file either.
export function errSource(filename: string | undefined, base: string, msg?: string): string | null {
  if (!filename) return /^(Uncaught )?Script error\.?$/.test(msg ?? '') ? '' : null;
  const f = filename.replace(/[?#].*$/s, ''),
    b = whole(base);
  if (b && f.indexOf(b + '/') === 0) return f.slice(b.length + 1).slice(0, 40);
  return null;
}
// (KLIPY's URLs have the host's key in the path, Jellyfin's stream URLs an api_key in the query)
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
export function errStack(stack: string, base: string, lines = 6): string {
  const at = whole(base) + '/',
    ours = stack
      .split('\n')
      .slice(1, 1 + lines)
      .map(l => l.trim().replaceAll(at, ''));
  return cleanErrText(ours.join(' | '), 600, base);
}
