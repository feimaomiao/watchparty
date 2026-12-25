// What the call's view keeps (V), for as long as the page is there. The tests read it at state.call.
import { dict } from '../shared/dict.ts';
import { O } from './from-overlay.ts';
import type { CallView } from './types.ts';

export const V: CallView = {
  callTiles: dict(),
  stage: null,
  stageKey: '',
  stageRelayout: null,
  slotStage: null,
  slotRelayout: null,
  pop: null,
  popStage: null,
  popZ: 0,
  camRot: null,
  camExtra: [],
  camMoreOpen: false,
  camPlace: '',
  tileBad: dict(),
  tileHealAt: dict(),
  pureSeen: undefined,
  roster: null,
  soundFallback: '',
  micGone: false,
  shotUrls: [],
  shotBox: null,
  setPart: undefined,
  devices: null,
  meter: null,
  micTestGen: 0,
  menuOutside: false
};
O.state.call = V;
