// What the call's view keeps (V), for as long as the page is there.
import { dict } from '../shared/dict.ts';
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
  camPlace: '',
  tileBad: dict(),
  tileHealAt: dict(),
  pureSeen: undefined,
  roster: null,
  soundFallback: '',
  micGone: false,
  shotUrls: [],
  setPart: undefined,
  devices: null,
  meter: null,
  micTestGen: 0
};
