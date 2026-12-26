import type { Waiting } from '../../shared/protocol.gen.ts';
import { withLine, withoutDivider } from '../rows.ts';
import type { SystemRow } from '../rows.ts';
import { typingLabel } from '../words.ts';
import { chat, show } from './chat.ts';
import { state } from './core.ts';
import { staleReport } from './telemetry.ts';

export function say(text: string, more?: SystemRow['more']): void {
  show({ rows: withLine(chat.get().rows, text, more) });
}
export function noteBuild(b: string | undefined): void {
  if (!b) return;
  if (!state.build) {
    state.build = b;
    return;
  }
  if (b === state.build) return;
  staleReport();
  if (chat.get().rows.some(r => r.kind === 'system' && r.more === 'reload')) return;
  say('Watch party was updated — reload this page for the new version.', 'reload');
}
export const clearDivider = (): void => show({ rows: withoutDivider(chat.get().rows) });
export const clearNewbar = (): void => show({ fresh: 0 });

export const renderTyping = (users: Waiting[]): void =>
  show({ typing: typingLabel(users.filter(u => u.user !== state.user).map(u => u.name)) });

export const setStatus = (text: string, live: boolean): void => show({ status: { text, tip: '', live } });
export const setPresence = (users: string[]): void =>
  show({ status: { text: users.length + ' here', tip: users.join('\n'), live: true } });
