// Where /admin is: under a proxy's sub-path too (/watch/admin). A link can have written it with two slashes at its
// start, and '//admin/session' is another server's address.

/** This page's own address, without its #page. */
export const here = (): string => location.pathname.replace(/^\/+/, '/');

/** What the addresses below it start with. */
export const adminPath = (): string => location.pathname.replace(/^\/+/, '/').replace(/\/$/, '');
