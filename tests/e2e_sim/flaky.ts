// A bad link in front of a server: an HTTP reverse proxy that slows the copy downloads to a
// viewer's speed and drops them the ways a network does. Everything else passes untouched unless
// scope is 'all' (then the WebSocket and every request go down with the link too).
//   cut    the link goes down for a while: downloads in flight are reset, new ones can't connect
//   hang   the download in flight goes silent for good (a half-open connection); the link is fine
//   stall  nothing flows for a while, then the same connections carry on
import http from 'node:http';
import net from 'node:net';
import type { Duplex } from 'node:stream';

/** A download on its way through. dead: cut, or silent for good. */
interface Conn {
  res: http.ServerResponse;
  ur: http.IncomingMessage;
  dead: boolean;
  range: string;
}
/** A WebSocket's two ends. */
interface Tunnel {
  sock: Duplex;
  us: net.Socket;
  held: [to: Duplex, data: Buffer][]; // while the link is down
  zombie: boolean;
  closeLater: boolean; // the server hung up meanwhile
  dead: boolean; // and the browser learns of it when it next sends
}
export interface FlakyOptions {
  rate?: number; // of the downloads, bytes/s; 0: as fast as it goes
  scope?: 'dl' | 'all'; // what goes down with the link
  lateClose?: boolean;
  isDl?: (url: string) => boolean;
}
export async function flaky(target: string, opt: FlakyOptions = {}) {
  const T = new URL(target),
    isDl = opt.isDl || ((u: string) => /\/Items\/[0-9a-f]+\/Download|\/copies\/file/.test(u)),
    lateClose = !!opt.lateClose,
    rate = opt.rate || 0,
    scope = opt.scope || 'dl',
    active = new Set<Conn>(),
    tunnels = new Set<Tunnel>(),
    link = { dlBytes: 0, dlRequests: new Array<Conn>() };
  let up = true;
  const server = http.createServer((req, res) => {
    const dl = isDl(req.url ?? '');
    if (!up && (dl || scope === 'all')) {
      req.socket.destroy();
      return;
    }
    const ask = http.request(
      { host: T.hostname, port: T.port, path: req.url, method: req.method, headers: req.headers },
      ur => {
        res.writeHead(ur.statusCode ?? 502, ur.rawHeaders);
        if (!dl) {
          ur.pipe(res);
          return;
        }
        const conn: Conn = { res, ur, dead: false, range: req.headers.range || '' };
        active.add(conn);
        link.dlRequests.push(conn);
        ur.on('data', (chunk: Buffer) => {
          ur.pause();
          const send = () => {
            if (conn.dead || res.destroyed) return;
            if (!up) {
              setTimeout(send, 100);
              return;
            }
            res.write(chunk);
            link.dlBytes += chunk.length;
            setTimeout(
              () => {
                if (!conn.dead) ur.resume();
              },
              rate ? (chunk.length / rate) * 1000 : 0
            );
          };
          send();
        });
        ur.on('end', () => {
          if (!conn.dead) res.end();
          active.delete(conn);
        });
        ur.on('error', () => {
          active.delete(conn);
          res.destroy();
        });
      }
    );
    ask.on('error', () => res.destroy());
    res.on('close', () => {
      ask.destroy();
    });
    req.pipe(ask);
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
    const tun: Tunnel = { sock, us, held: [], zombie: false, closeLater: false, dead: false };
    tunnels.add(tun);
    // while the link is down (scope all) frames wait in both directions, as packets lost and resent would;
    // a zombie carries nothing any more, in either direction, and neither end is told (half-open)
    const relay = (from: Duplex, to: Duplex) =>
      from.on('data', (d: Buffer) => {
        if (tun.dead) {
          if (from === sock) end();
          return;
        }
        if (tun.zombie) return;
        if (!up && scope === 'all') tun.held.push([to, d]);
        else to.write(d);
      });
    relay(sock, us);
    relay(us, sock);
    const end = () => {
      tunnels.delete(tun);
      sock.destroy();
      us.destroy();
    };
    // the server hanging up on a link that is down (or dead) doesn't reach the browser until it is back (or ever)
    us.on('close', () => {
      if (tun.zombie) return;
      if (!up && scope === 'all') tun.closeLater = true;
      else end();
    });
    sock.on('close', end);
    sock.on('error', end);
    us.on('error', () => {});
  });
  const cutNow = () => {
    active.forEach(c => {
      c.dead = true;
      c.ur.destroy();
      c.res.socket?.destroy();
    });
    active.clear();
  };
  await new Promise<void>(res => server.listen(0, '127.0.0.1', res));
  const at = server.address();
  if (!at || typeof at === 'string') throw new Error('the bad link listens on no port');
  return {
    url: 'http://127.0.0.1:' + at.port,
    link,
    hang() {
      active.forEach(c => {
        c.dead = true;
        c.ur.destroy();
      });
      active.clear();
    },
    // down for ms: 'cut' resets what is in flight, 'stall' holds it and carries on after
    down(ms: number, how: 'cut' | 'stall'): Promise<void> {
      up = false;
      if (how === 'cut') cutNow();
      return new Promise(r =>
        setTimeout(() => {
          up = true;
          tunnels.forEach(t => {
            if (t.closeLater) {
              if (lateClose) {
                t.dead = true;
                return;
              }
              tunnels.delete(t);
              t.sock.destroy();
              t.us.destroy();
              return;
            }
            t.held.splice(0).forEach(([to, d]) => {
              try {
                to.write(d);
              } catch {}
            });
          });
          r();
        }, ms)
      );
    },
    zombie() {
      tunnels.forEach(t => {
        t.zombie = true;
      });
    },
    close() {
      server.close();
      tunnels.forEach(t => {
        t.sock.destroy();
        t.us.destroy();
      });
      cutNow();
    }
  };
}
