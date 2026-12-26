// Where /admin is: under a proxy's sub-path too (/watch/admin). A link can have written it with two slashes at its
// start, and '//admin/session' is another server's address.

export const here = (): string => location.pathname.replace(/^\/+/, '/');

export const adminPath = (): string => location.pathname.replace(/^\/+/, '/').replace(/\/$/, '');
