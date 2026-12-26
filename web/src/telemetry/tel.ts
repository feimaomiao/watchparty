import type { Reader } from '../shared/shape.ts';

const TEL_OPS = ['bind', 'trace', 'ready', 'held', 'needclick'] as const;
export type TelOp = (typeof TEL_OPS)[number];
export const telOp: Reader<TelOp> = x => TEL_OPS.find(op => op === x);
