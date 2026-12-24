import { flag, shape, text } from './shape.ts';
import type { Shaped } from './shape.ts';

/** /config.json (watchparty/config.py PublicConfig), asked for once: host().config() hands on what came. */
export const readConfig = shape(
  { jellyfinPublicUrl: text, instanceName: text, partyCopies: flag },
  { subsync: flag, jellyfinMin: text, build: text }
);
export type Config = Shaped<typeof readConfig>;
