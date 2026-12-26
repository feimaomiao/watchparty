// One leading slash: //other.host/… (a link a proxy tidied) would load the scripts from that host.
export const baseOf = (pathname: string): string =>
  pathname
    .replace(/^\/+/, '/')
    .replace(/\/room(\/[^/]*)?\/?$/, '')
    .replace(/\/+$/, '');
