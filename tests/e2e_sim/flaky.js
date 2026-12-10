// A bad link in front of a server: an HTTP reverse proxy that slows the copy downloads to a
// viewer's speed and drops them the ways a network does. Everything else passes untouched unless
// scope is 'all' (then the WebSocket and every request go down with the link too).
//   cut    the link goes down for a while: downloads in flight are reset, new ones can't connect
//   hang   the download in flight goes silent for good (a half-open connection); the link is fine
//   stall  nothing flows for a while, then the same connections carry on
const http = require('http'),
  net = require('net');
function flaky(target, opt) {
  opt = opt || {};
  const T = new URL(target),
    isDl = opt.isDl || (u => /\/Items\/[0-9a-f]+\/Download|\/copies\/file/.test(u));
  const link = {
    lateClose: !!opt.lateClose,
    up: true,
    rate: opt.rate || 0,
    scope: opt.scope || 'dl',
    dlBytes: 0,
    dlRequests: [],
    active: new Set(),
    tunnels: new Set(),
    events: []
  };
  const server = http.createServer((req, res) => {
    const dl = isDl(req.url);
    if (!link.up && (dl || link.scope === 'all')) {
      req.socket.destroy();
      return;
    }
    const up = http.request(
      { host: T.hostname, port: T.port, path: req.url, method: req.method, headers: req.headers },
      ur => {
        res.writeHead(ur.statusCode, ur.rawHeaders);
        if (!dl) {
          ur.pipe(res);
          return;
        }
        const conn = { res, ur, dead: false, bytes: 0, range: req.headers.range || '', status: ur.statusCode };
        link.active.add(conn);
        link.dlRequests.push(conn);
        ur.on('data', chunk => {
          ur.pause();
          const send = () => {
            if (conn.dead || res.destroyed) return;
            if (!link.up) return setTimeout(send, 100);
            res.write(chunk);
            conn.bytes += chunk.length;
            link.dlBytes += chunk.length;
            setTimeout(
              () => {
                if (!conn.dead) ur.resume();
              },
              link.rate ? (chunk.length / link.rate) * 1000 : 0
            );
          };
          send();
        });
        ur.on('end', () => {
          if (!conn.dead) res.end();
          link.active.delete(conn);
        });
        ur.on('error', () => {
          link.active.delete(conn);
          res.destroy();
        });
      }
    );
    up.on('error', () => res.destroy());
    res.on('close', () => {
      up.destroy();
    });
    req.pipe(up);
  });
  server.on('upgrade', (req, sock, head) => {
    const us = net.connect(+T.port, T.hostname, () => {
      us.write(
        req.method +
          ' ' +
          req.url +
          ' HTTP/1.1\r\n' +
          req.rawHeaders.reduce((s, h, i) => s + (i % 2 ? h + '\r\n' : h + ': '), '') +
          '\r\n'
      );
      if (head && head.length) us.write(head);
    });
    const tun = { sock, us, held: [], zombie: false, closeLater: false };
    link.tunnels.add(tun);
    // while the link is down (scope all) frames wait in both directions, as packets lost and resent would;
    // a zombie carries nothing any more, in either direction, and neither end is told (half-open)
    const relay = (from, to) =>
      from.on('data', d => {
        if (tun.dead) {
          if (from === sock) end();
          return;
        }
        if (tun.zombie) return;
        if (!link.up && link.scope === 'all') tun.held.push([to, d]);
        else to.write(d);
      });
    relay(sock, us);
    relay(us, sock);
    const end = () => {
      link.tunnels.delete(tun);
      sock.destroy();
      us.destroy();
    };
    // the server hanging up on a link that is down (or dead) doesn't reach the browser until it is back (or ever)
    us.on('close', () => {
      if (tun.zombie) return;
      if (!link.up && link.scope === 'all') tun.closeLater = true;
      else end();
    });
    sock.on('close', end);
    sock.on('error', end);
    us.on('error', () => {});
  });
  const api = {
    link,
    cutNow() {
      link.active.forEach(c => {
        c.dead = true;
        c.ur.destroy();
        c.res.socket && c.res.socket.destroy();
      });
      link.active.clear();
    },
    hang() {
      link.events.push('hang');
      link.active.forEach(c => {
        c.dead = true;
        c.ur.destroy();
      });
      link.active.clear();
    },
    // down for ms; how: 'cut' resets what is in flight, 'stall' holds it and carries on after
    down(ms, how) {
      link.events.push((how || 'cut') + ' ' + ms);
      link.up = false;
      if (how !== 'stall') {
        api.cutNow();
        if (link.scope === 'all' && how === 'cutws')
          link.tunnels.forEach(t => {
            t.sock.destroy();
            t.us.destroy();
          });
      }
      return new Promise(r =>
        setTimeout(() => {
          link.up = true;
          link.tunnels.forEach(t => {
            if (t.closeLater) {
              if (link.lateClose) {
                t.dead = true;
                return;
              }
              link.tunnels.delete(t);
              t.sock.destroy();
              t.us.destroy();
              return;
            }
            t.held.splice(0).forEach(([to, d]) => {
              try {
                to.write(d);
              } catch (e) {}
            });
          });
          r();
        }, ms)
      );
    },
    zombie() {
      link.events.push('zombie');
      link.tunnels.forEach(t => {
        t.zombie = true;
      });
    },
    close() {
      server.close();
      link.tunnels.forEach(t => {
        t.sock.destroy();
        t.us.destroy();
      });
      api.cutNow();
    }
  };
  return new Promise(res =>
    server.listen(0, '127.0.0.1', () => {
      api.url = 'http://127.0.0.1:' + server.address().port;
      res(api);
    })
  );
}
module.exports = { flaky };
