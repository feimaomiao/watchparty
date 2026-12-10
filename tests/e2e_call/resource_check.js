// Memory + network over a live 2-person call (real server/overlay/call.js, fake devices): every 30 s
// for MINUTES (default 4), Alice's JS heap, DOM nodes, event listeners and AudioContexts; chat-socket
// frames/bytes each way; the call's media bitrate; HTTP requests the overlay makes. Growth over time
// is the leak signal; the rates are the network cost of an idle-ish call.
// Manual. Usage (repo root): node tests/e2e_call/resource_check.js [minutes]
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs'),
  path = require('path');
const ROOT = path.join(__dirname, '..', '..');
const PY = fs.existsSync(path.join(ROOT, '.venv/bin/python')) ? path.join(ROOT, '.venv/bin/python') : 'python3';
const SRV = path.join(__dirname, 'servers.py');
const MIN = +(process.argv[2] || 4);
const sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  const srv = spawn(PY, [SRV], { stdio: 'ignore' }),
    sh = spawn(PY, [SRV, 'shells'], { stdio: 'ignore' });
  await sleep(3500);
  const cr = await chromium.launch({
    channel: 'chrome',
    args: [
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      '--mute-audio',
      '--autoplay-policy=no-user-gesture-required',
      '--enable-precise-memory-info',
      '--js-flags=--expose-gc'
    ]
  });
  async function open(user) {
    const ctx = await cr.newContext({ viewport: { width: 1440, height: 900 } });
    await ctx.grantPermissions(['camera', 'microphone']);
    // count AudioContexts ever created / still open
    await ctx.addInitScript(() => {
      const AC = window.AudioContext;
      window.__acOpen = 0;
      window.__acMade = 0;
      window.AudioContext = function (o) {
        const a = new AC(o);
        window.__acMade++;
        window.__acOpen++;
        const close = a.close.bind(a);
        a.close = function () {
          window.__acOpen--;
          return close();
        };
        return a;
      };
      window.AudioContext.prototype = AC.prototype;
    });
    const p = await ctx.newPage();
    await p.goto('http://127.0.0.1:8810/?u=' + user);
    await p.waitForSelector('.wp-dock [data-wp="callbtn"]:not([hidden])', { timeout: 15000 });
    return p;
  }
  const A = await open('Alice'),
    B = await open('Bob');
  const cdp = await A.context().newCDPSession(A);
  await cdp.send('Performance.enable');
  await cdp.send('Network.enable');
  const ws = { sent: 0, sentB: 0, recv: 0, recvB: 0, types: {} };
  cdp.on('Network.webSocketFrameSent', e => {
    ws.sent++;
    ws.sentB += e.response.payloadData.length;
    try {
      const t = JSON.parse(e.response.payloadData).type;
      ws.types['>' + t] = (ws.types['>' + t] || 0) + 1;
    } catch (x) {}
  });
  cdp.on('Network.webSocketFrameReceived', e => {
    ws.recv++;
    ws.recvB += e.response.payloadData.length;
    try {
      const t = JSON.parse(e.response.payloadData).type;
      ws.types['<' + t] = (ws.types['<' + t] || 0) + 1;
    } catch (x) {}
  });
  const http = {};
  A.on('request', r => {
    const u = new URL(r.url());
    if (u.protocol.startsWith('http')) {
      const k = r.method() + ' ' + u.port + u.pathname;
      http[k] = (http[k] || 0) + 1;
    }
  });

  await A.click('.wp-dock [data-wp="callbtn"]');
  await A.click('.wp-dock [data-wp="callbtncam"]');
  await sleep(800);
  await B.click('.wp-dock [data-wp="callbtn"]');
  await B.click('.wp-dock [data-wp="callbtncam"]');
  await A.waitForFunction(
    () => {
      const v = document.querySelector('.wp-tile:not(.wp-tile--self) video');
      return v && v.videoWidth > 0;
    },
    null,
    { timeout: 20000 }
  );
  await A.click('.wp-btn'); // chat open, like a real party
  const sample = async () => {
    await A.evaluate(() => window.gc && window.gc());
    const m = {};
    (await cdp.send('Performance.getMetrics')).metrics.forEach(x => {
      m[x.name] = x.value;
    });
    const pg = await A.evaluate(async () => {
      const pr = Object.values(__wpCall._debug.peers())[0];
      let inB = 0,
        outB = 0;
      (await pr.pc.getStats()).forEach(s => {
        if (s.type === 'inbound-rtp') inB += s.bytesReceived || 0;
        if (s.type === 'outbound-rtp') outB += s.bytesSent || 0;
      });
      return {
        inB,
        outB,
        acOpen: window.__acOpen,
        acMade: window.__acMade,
        rows: document.querySelectorAll('.wp-msg').length
      };
    });
    return {
      heapMB: +(m.JSHeapUsedSize / 1048576).toFixed(2),
      nodes: m.Nodes,
      listeners: m.JSEventListeners,
      docs: m.Documents,
      ...pg
    };
  };
  const t0 = Date.now(),
    first = await sample();
  let prev = first,
    ws0 = { ...ws };
  console.log('t=0s', JSON.stringify(first));
  for (let i = 1; i <= MIN * 2; i++) {
    // some chat traffic, like a party
    await B.evaluate(n => {
      const x = document.querySelector('[data-wp="input"]');
      x.value = 'msg ' + n;
      x.form.requestSubmit();
    }, i);
    await sleep(30000);
    const s = await sample(),
      dt = (Date.now() - t0) / 1000;
    console.log(
      't=' +
        Math.round(dt) +
        's heap ' +
        s.heapMB +
        'MB nodes ' +
        s.nodes +
        ' listeners ' +
        s.listeners +
        ' audioCtx open ' +
        s.acOpen +
        '/' +
        s.acMade +
        ' | media in ' +
        Math.round(((s.inB - prev.inB) * 8) / 30000) +
        ' kbps out ' +
        Math.round(((s.outB - prev.outB) * 8) / 30000) +
        ' kbps'
    );
    prev = s;
  }
  const secs = (Date.now() - t0) / 1000;
  console.log(
    'WS over ' +
      Math.round(secs) +
      ' s: sent ' +
      ws.sent +
      ' frames / ' +
      ws.sentB +
      ' B (' +
      (ws.sentB / secs).toFixed(1) +
      ' B/s), recv ' +
      ws.recv +
      ' / ' +
      ws.recvB +
      ' B (' +
      (ws.recvB / secs).toFixed(1) +
      ' B/s)'
  );
  console.log('WS by type', JSON.stringify(ws.types));
  console.log('HTTP by path (whole run)', JSON.stringify(http));
  await cr.close();
  srv.kill();
  sh.kill();
})().catch(e => {
  console.error('ERR', e.message);
  process.exit(1);
});
