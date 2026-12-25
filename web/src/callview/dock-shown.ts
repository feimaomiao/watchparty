// What the dock shows, as plain data. Pure: dock.ts asks for it, dock-view.tsx draws it.
import type { Snapshot } from '../call/view.ts';
import type { CallButton } from '../overlay/app.ts';
import type { MoreChip } from './chips.ts';
import { callTitle, isSpeaking, nameOf } from './words.ts';

/** Somebody in the call with no camera on. key: their call id (an account can be in it twice). */
export interface Voice {
  readonly key: string;
  readonly name: string;
  readonly speaking: boolean;
  readonly waiting: boolean; // not connected (yet, or any more)
  readonly muted: boolean;
}
export interface DockShown {
  chat: boolean; // on screen
  unread: string; // '' for none
  call: CallButton['state'];
  callText: string;
  callTitle: string;
  callOff: boolean;
  inCall: boolean;
  mic: boolean;
  cam: boolean;
  pure: boolean;
  tab: boolean; // the video is in a tab of its own
  voices: readonly Voice[];
  more: readonly MoreChip[]; // cameras this viewer doesn't see, "+N" first
  moreOpen: boolean;
  blocked: boolean; // the browser wants a click before the call can be heard
  saving: boolean;
  settings: boolean; // the page's Settings are up
  menu: boolean; // voice or video
  menuUp: boolean; // it opens upwards
  tray: boolean; // the stickers' is open
  cool: number; // s until the next sticker may be dropped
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

/** What of it the call says. */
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
