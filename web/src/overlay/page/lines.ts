// What stands in the chat beside its messages: lines of its own, "New messages", who is typing, who is here.
import type { Waiting } from '../../shared/protocol.gen.ts';
import type { SystemRow } from '../rows.ts';
import { withLine, withoutDivider } from '../rows.ts';
import { typingLabel } from '../words.ts';
import { chat, show } from './chat.ts';
import { state } from './core.ts';
import { staleReport } from './telemetry.ts';

export function say(text: string, more?: SystemRow['more']): void {
  show({ rows: withLine(chat.get().rows, text, more) });
}
/** For the overlay's other scripts, which have the panel at hand. */
export function addSystemLine(panel: HTMLElement | null, text: string): void {
  if (panel) say(text);
}
// The server's build (a hash of the files it serves): the first one seen is the code this tab
// runs. A room tab stays open across a deploy, so the reconnect's joined then says another --
// and a line in the chat offers the reload (after the history: joined clears it).
export function noteBuild(b: string | undefined): void {
  if (!b) return;
  if (!state.build) {
    state.build = b;
    return;
  }
  if (b === state.build) return;
  staleReport();
  if (chat.get().rows.some(r => r.kind === 'system' && r.more === 'reload')) return; // (joined + config.json: one line)
  say('Watch party was updated — reload this page for the new version.', 'reload');
}
/** The viewer is back in the conversation: what comes next while they are away gets a rule of its own. */
export const clearDivider = (): void => show({ rows: withoutDivider(chat.get().rows) });
export const clearNewbar = (): void => show({ fresh: 0 });

export const renderTyping = (users: Waiting[]): void =>
  show({ typing: typingLabel(users.filter(u => u.user !== state.user).map(u => u.name)) });

// live=false dims the status dot, so "reconnecting…" doesn't sit behind a green light.
export const setStatus = (text: string, live: boolean): void => show({ status: { text, tip: '', live } });
export const setPresence = (users: string[]): void =>
  show({ status: { text: users.length + ' here', tip: users.join('\n'), live: true } });
