// The Dashboard's calls (/admin/calls.json, watchparty/call/calltel.py) as tables: what each cell says, and which
// numbers stand out.
import { flag, listOf, number, shape, text, type Reader, type Shaped } from '../shared/shape.ts';

/** An object somebody else chose the names in, as a list of its pairs. */
const pairsOf =
  <T>(one: Reader<T>): Reader<(readonly [string, T])[]> =>
  x => {
    if (typeof x !== 'object' || x === null) return undefined;
    const found: (readonly [string, T])[] = [];
    for (const [name, value] of Object.entries(x)) {
      const read = one(value);
      if (read !== undefined) found.push([name, read]);
    }
    return found;
  };

const readPerson = shape({}, { cam: flag, reconnects: number, drops: number });
const call = { durationS: number, peak: number, joins: number, reconnects: number, drops: number };
const readRecent = shape({ ...call, start: number, people: pairsOf(readPerson) }, { afterRestart: flag, cut: flag });
const readMember = shape({ user: text }, { nick: text, cam: flag, mic: flag, grace: flag });
const readPair = shape(
  { user: text, peer: text, t: number },
  {
    rttMs: number,
    chatRttMs: number,
    relayP50: number,
    relayP99: number,
    relayGapMs: number,
    inKbps: number,
    outKbps: number,
    lossPct: number,
    jitterMs: number,
    avSkewMs: number,
    inH: number,
    inFps: number,
    outH: number,
    outFps: number,
    cand: text,
    candRemote: text,
    chat: text,
    video: text,
    voiceIso: text
  }
);
const readLive = shape({ ...call, roster: listOf(readMember), pairs: listOf(readPair) }, { afterRestart: flag });
const readEvent = shape({ t: number, user: text, ev: text }, { method: text, detail: text, err: text });
export const readCalls = shape(
  {
    now: number,
    live: listOf(readLive),
    recent: listOf(readRecent),
    events: listOf(readEvent),
    layoutUsage: pairsOf(number)
  },
  { writeFailing: flag }
);
export type Calls = Shaped<typeof readCalls>;
type Pair = Shaped<typeof readPair>;
type Live = Shaped<typeof readLive>;

export type Tone = 'ok' | 'warn' | 'bad';
/** null: nothing is known, a dash. */
export type Cell = string | number | null | { readonly t: string; readonly tone?: Tone | undefined };
export interface Table {
  readonly head: readonly string[];
  readonly rows: readonly (readonly Cell[])[];
}

function ago(t: number, now: number): string {
  const s = Math.max(0, Math.round(now - t));
  return s < 90 ? s + ' s ago' : s < 5400 ? Math.round(s / 60) + ' min ago' : Math.round(s / 3600) + ' h ago';
}
function lasted(seconds: number): string {
  const s = Math.round(seconds);
  if (s < 60) return s + ' s';
  if (s < 3600) return Math.floor(s / 60) + ' min';
  return `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`;
}
const when = (t: number): string =>
  new Date(t * 1000).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

const above = (v: number, warn: number, bad: number): Tone | undefined =>
  v >= bad ? 'bad' : v >= warn ? 'warn' : undefined;
const ms = (v: number | undefined): Cell => (v === undefined ? null : { t: v + ' ms', tone: above(v, 150, 400) });
const kbps = (v: number | undefined): Cell => (v === undefined ? null : v + ' kbps');

/** The relay probe (relayprobe.py): this viewer's round trip through the server, typical / worst 1%, and the longest silence. */
function relay(r: Pair): Cell {
  if (r.relayP50 === undefined) return null;
  const gap = r.relayGapMs ?? 0,
    worst = r.relayP99 ?? 0;
  return {
    t: `${r.relayP50} / ${worst} ms` + (gap >= 300 ? ` · gap ${gap} ms` : ''),
    tone: gap >= 1000 || worst >= 400 ? 'bad' : gap >= 300 || worst >= 150 ? 'warn' : undefined
  };
}
function lipSync(v: number | undefined): Cell {
  if (v === undefined) return null;
  const a = Math.abs(v);
  return { t: a < 20 ? 'in sync' : `voice ${a} ms ${v > 0 ? 'ahead' : 'behind'}`, tone: above(a, 150, 400) };
}
const picture = (height: number | undefined, fps: number | undefined): Cell =>
  height ? height + 'p' + (fps ? ' @' + Math.round(fps) : '') : null;
function path(r: Pair): Cell {
  if (!r.cand) return null;
  if (r.cand === 'relay' || r.candRemote === 'relay') return { t: 'relayed', tone: 'warn' };
  return `direct (${r.cand}/${r.candRemote || '?'})`;
}
const times = (n: number | undefined, one: string): string => (n ? ` · ${n} ${one}${n === 1 ? '' : 's'}` : '');

export const running = (s: Live): string =>
  `Call running ${lasted(s.durationS)} · peak ${s.peak} · joins ${s.joins} · reconnects ${s.reconnects} · drops ${s.drops}` +
  (s.afterRestart ? ' · started right after a server restart' : '');

export const rosterTable = (s: Live): Table => ({
  head: ['Person', 'Camera', 'Mic', 'State'],
  rows: s.roster.map(m => [
    m.nick ? `${m.nick} (${m.user})` : m.user,
    m.cam ? 'on' : 'off',
    m.mic ? 'on' : { t: 'muted', tone: 'warn' },
    m.grace ? { t: 'reconnecting', tone: 'warn' } : { t: 'connected', tone: 'ok' }
  ])
});

export const pairsTable = (s: Live, now: number): Table => ({
  head: [
    ...['From → to', 'Call RTT', 'Chat RTT', 'Relay probe', 'In', 'Out', 'Loss', 'Jitter', 'Lip sync'],
    ...['Receiving', 'Sending', 'Path', 'Layout', 'Voice iso', 'Updated']
  ],
  rows: s.pairs.map(r => [
    `${r.user} → ${r.peer}`,
    ms(r.rttMs),
    ms(r.chatRttMs),
    relay(r),
    kbps(r.inKbps),
    kbps(r.outKbps),
    r.lossPct === undefined ? null : { t: r.lossPct + '%', tone: above(r.lossPct, 1, 5) },
    r.jitterMs === undefined ? null : r.jitterMs + ' ms',
    lipSync(r.avSkewMs),
    picture(r.inH, r.inFps),
    picture(r.outH, r.outFps),
    path(r),
    `${r.chat || '?'} chat · ${r.video || '?'} video`,
    r.voiceIso || 'off',
    ago(r.t, now)
  ])
});

export const recentTable = (j: Calls): Table => ({
  head: ['Started', 'Length', 'People', 'Peak', 'Joins', 'Reconnects', 'Drops', 'Note'],
  rows: j.recent.map(s => [
    when(s.start),
    lasted(s.durationS),
    s.people
      .map(([user, p]) => user + (p.cam ? ' (camera)' : '') + times(p.reconnects, 'reconnect') + times(p.drops, 'drop'))
      .join(', '),
    s.peak,
    s.joins,
    s.reconnects,
    s.drops ? { t: String(s.drops), tone: 'warn' } : 0,
    s.cut
      ? { t: 'cut by a server restart', tone: 'warn' }
      : s.afterRestart
        ? 'started just after a restart (may continue an earlier call)'
        : ''
  ])
});

export const layoutsTable = (j: Calls): Table => ({ head: ['Chat · video', 'People'], rows: j.layoutUsage });

export const eventsTable = (j: Calls): Table => ({
  head: ['When', 'Person', 'Event', 'How', 'Error'],
  rows: j.events.map(e => [
    ago(e.t, j.now),
    e.user,
    /fail|error/.test(e.ev) ? { t: e.ev, tone: 'bad' } : e.ev === 'join-fallback' ? { t: e.ev, tone: 'warn' } : e.ev,
    e.method ?? null,
    (e.detail || e.err) ?? null
  ])
});
