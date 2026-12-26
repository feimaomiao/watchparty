import type { Snapshot } from '../call/view.ts';
import type { CallButton } from '../overlay/app.ts';
import type { MoreChip } from './chips.ts';
import { callTitle, isSpeaking, nameOf } from './words.ts';

export interface Voice {
  readonly key: string;
  readonly name: string;
  readonly speaking: boolean;
  readonly waiting: boolean;
  readonly muted: boolean;
}
export interface DockShown {
  chat: boolean;
  unread: string;
  call: CallButton['state'];
  callText: string;
  callTitle: string;
  callOff: boolean;
  inCall: boolean;
  mic: boolean;
  cam: boolean;
  pure: boolean;
  tab: boolean;
  voices: readonly Voice[];
  more: readonly MoreChip[];
  moreOpen: boolean;
  blocked: boolean;
  saving: boolean;
  settings: boolean;
  menu: boolean;
  menuUp: boolean;
  tray: boolean;
  cool: number;
}
export const NOTHING: DockShown = {
  chat: false,
  unread: '',
  call: 'hidden',
  callText: '',
  callTitle: '',
  callOff: true,
  inCall: false,
  mic: true,
  cam: false,
  pure: false,
  tab: false,
  voices: [],
  more: [],
  moreOpen: false,
  blocked: false,
  saving: false,
  settings: false,
  menu: false,
  menuUp: false,
  tray: false,
  cool: 0
};

export function callShown(snap: Snapshot | null, button: CallButton, pure: boolean, tab: boolean) {
  const inCall = !!snap?.inCall;
  return {
    call: button.state,
    callText: button.text,
    callTitle: callTitle(button) || 'Call',
    callOff: button.disabled,
    inCall,
    mic: !inCall || snap.local.mic,
    cam: inCall && snap.local.cam,
    pure: inCall && pure,
    tab,
    voices: inCall ? voicesOf(snap.peers) : [],
    blocked: !!snap?.audioBlocked,
    saving: !!snap && snap.pressure >= 2
  } satisfies Partial<DockShown>;
}
function voicesOf(peers: Snapshot['peers']): Voice[] {
  return Object.entries(peers)
    .filter(([, pr]) => !pr.remoteCam)
    .map(([key, pr]) => ({
      key,
      name: nameOf(pr),
      speaking: isSpeaking(pr),
      waiting: pr.state !== 'connected',
      muted: !pr.remoteMic
    }));
}
