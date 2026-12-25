// Where servers.py listens for this run, on ports nothing else has: another worktree's run has its own.
//   BASE    the watchparty app
//   SHELLS  what sends a browser on to its stand-in room page (?u=<user>)
const { freePort } = require('../toolchain.ts');
const [app, shells] = [freePort(), freePort()];
Object.assign(process.env, { WP_E2E_PORT: app, WP_E2E_SHELLS_PORT: shells }); // servers.py reads them
module.exports = { BASE: 'http://127.0.0.1:' + app, SHELLS: 'http://127.0.0.1:' + shells };
