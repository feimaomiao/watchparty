import { neverHeard } from '../shared/message.ts';
import type { Waiting } from '../shared/protocol.gen.ts';
import type { Timeline } from './app.ts';
import type { TheirHealth } from './player-health.ts';
import { FAILED_SAID_MS, LATE_MS, LOW_SAID_S } from './player-health.ts';
import { aboutS, fmtTime } from './words.ts';

type On = Timeline | null | undefined;
export interface Wait {
  states: Map<string, TheirHealth | null>;
  sinceMs: number;
}

export function waitingWords(list: Waiting[] | null | undefined, me: string): string {
  const all = list ?? [],
    names = all.filter(w => w.user !== me).map(w => w.name || w.user);
  if (names.length < all.length) names.unshift('you');
  const last = names.pop() ?? '';
  return names.length ? names.join(', ') + ' and ' + last : last;
}
function waitTail(tl: Timeline, w: Wait | null | undefined): string {
  if (!w) return '';
  const users = tl.phase === 'waiting' ? (tl.why === 'dropped' ? [] : [tl.by]) : (tl.waitingFor ?? []).map(x => x.user);
  let eta: number | null = 0;
  for (const user of users) {
    const theirs = w.states.get(user)?.eta ?? null;
    eta = eta === null || theirs === null ? null : Math.max(eta, theirs);
  }
  if (eta) return ' ' + aboutS(eta);
  return w.sinceMs >= LATE_MS ? ' ' + Math.floor(w.sinceMs / 1000) + ' s so far' : '';
}
export function troubleLine(states: Wait['states'], me: string, sinceMs: Map<string, number>): string {
  const mine = states.get(me);
  if (mine?.state === 'low')
    return (
      'This video comes in slower than it plays. It may stop to load' +
      (mine.eta ? ' in ' + aboutS(mine.eta) : '') +
      '.'
    );
  for (const [u, s] of states) {
    const since = sinceMs.get(u) ?? 0;
    if (u === me || !s || since < 1500) continue;
    if (s.state === 'failed' && since > FAILED_SAID_MS) continue;
    if (s.state === 'failed') return s.name + "'s video stopped working. The room goes on without it.";
    if (s.state === 'away') return s.name + ' lost the connection. Reconnecting… ' + Math.floor(since / 1000) + ' s';
    if (s.state === 'click') return s.name + ' has to click on their page before it can play.';
    if (s.state === 'loading' || s.state === 'stalled')
      return s.name + "'s video is loading…" + (s.eta ? ' ' + aboutS(s.eta) : '');
    if (s.state === 'low' && s.eta && s.eta <= LOW_SAID_S)
      return s.name + "'s video is running low. It may stop to load in " + aboutS(s.eta) + '.';
  }
  return '';
}
export function statusLine(tl: On, me: string, w?: Wait | null): string {
  const s = statusWords(tl, me, w);
  return /…$/.test(s) && tl && tl.item ? s + waitTail(tl, w) : s;
}
function statusWords(tl: On, me: string, w: Wait | null | undefined): string {
  if (!tl || !tl.item) return 'Nothing playing. Search above to start something.';
  const who = tl.by === me ? 'You' : tl.byNick || tl.by || 'Someone';
  const held = waitingWords(tl.waitingFor, me),
    many = held.includes(' and ');
  switch (tl.phase) {
    case 'idle':
      return '';
    case 'loading':
      return held ? 'Loading… waiting for ' + held + '.' : 'Loading…';
    case 'starting': {
      if (held === 'you') return 'Starting when your player is ready…';
      const [first, ...others] = tl.waitingFor ?? [];
      if (first && !others.length && w?.states.get(first.user)?.state === 'click')
        return 'Starting when ' + held + ' has clicked on their page…';
      return held ? 'Starting when ' + held + (many ? ' are' : ' is') + ' ready…' : 'Starting when everyone is ready…';
    }
    case 'waiting':
      if (tl.why === 'dropped') return 'Waiting for ' + (tl.byNick || tl.by || 'someone') + ' to come back…';
      return tl.by === me ? 'Waiting for your player to catch up…' : 'Waiting for ' + who + ' (buffering)…';
    case 'paused':
      if (tl.why === 'ended') return 'Finished.';
      if (tl.why === 'pause') return who + ' paused at ' + fmtTime(tl.pos);
      if (tl.why === 'seek') return who + ' moved to ' + fmtTime(tl.pos);
      return 'Paused at ' + fmtTime(tl.pos);
    case 'playing':
      if (tl.stay) return 'Stopping after this one (' + tl.stay + ' cancelled).';
      return '';
    default:
      neverHeard(tl.phase);
      return '';
  }
}

export interface Note {
  key: string;
  text: string | null;
  icon: string;
  needsTitle?: boolean;
}
export function timelineNote(tl: On, me: string, title: string | null | undefined): Note {
  if (!tl || !tl.item) return { key: '', text: null, icon: '' };
  const key = [tl.item, tl.why, tl.by, tl.pos].join('|'),
    mine = tl.by === me;
  const who = mine ? 'You' : tl.byNick || tl.by || 'Someone';
  let text: string | null = null,
    icon = '',
    needsTitle = false;
  switch (tl.why) {
    case 'load':
      needsTitle = true;
      icon = 'movie';
      text = title ? who + ' put on ' + title : null;
      break;
    case 'next':
      needsTitle = true;
      icon = 'movie';
      text = title ? 'Next up: ' + title : null;
      break;
    case 'play':
      icon = 'play_arrow';
      text = who + (tl.pos > 1 ? ' resumed at ' + fmtTime(tl.pos) : ' started it');
      break;
    case 'pause':
      icon = 'pause';
      text = who + ' paused at ' + fmtTime(tl.pos);
      break;
    case 'seek':
      icon = 'fast_forward';
      text = who + ' jumped to ' + fmtTime(tl.pos);
      break;
    case 'buffering':
      icon = 'hourglass_empty';
      text = 'Waiting for ' + (mine ? 'you' : who) + ' (buffering)';
      break;
    case 'dropped':
      icon = 'wifi_off';
      text = who + ' dropped';
      break;
    case 'recon':
      icon = 'wifi';
      text = who + ' came back behind: lining up at ' + fmtTime(tl.pos);
      break;
    case 'ended':
      icon = 'stop';
      text = 'Finished';
      break;
  }
  return { key, text, icon, needsTitle };
}
