/**
 * The path this server is served under, '' at the root: a page is at <base>/ (the homepage), <base>/room or
 * <base>/room/<id>, and everything else sits beside it. One leading slash: a link to //other.host/… that a proxy tidied
 * on its way here must not make the scripts load from that host.
 */
export const baseOf = (pathname: string): string =>
  pathname
    .replace(/^\/+/, '/')
    .replace(/\/room(\/[^/]*)?\/?$/, '')
    .replace(/\/+$/, '');
