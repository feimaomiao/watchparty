import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { map } from '../map.ts';

// (a commit hook's GIT_DIR is this repository's)
for (const name of Object.keys(process.env)) if (name.startsWith('GIT_')) delete process.env[name];
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wp-e2e-'));
const write = (file: string, ...lines: string[]) => {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), lines.join('\n') + '\n');
};
execFileSync('git', ['init', '-q', root]);

write(
  'web/src/chat/words.ts',
  'const HIDDEN = 1;',
  'export function excerpt(text: string): string {',
  '  return text.slice(HIDDEN);',
  '}',
  'export const short = (text: string) => text.length < 9;',
  'export interface Line { id: string; text: string }'
);
write(
  'web/src/chat.ts',
  "import { excerpt as cut } from './chat/words.ts';",
  "import type { Line } from './chat/words.ts';"
);
write('tests/web/test-words.ts', "import * as words from '../../web/src/chat/words.ts';");
write(
  'watchparty/wire.py',
  'LIMIT: int = 5',
  '',
  '',
  'class Frame:',
  '    async def read(self) -> int:',
  '        x = 1'
);
write('watchparty/app.py', 'from watchparty import wire', 'from watchparty.wire import (', '    Frame,', ')');

assert.deepStrictEqual(map(root, undefined), [
  'watchparty/  app.py wire.py',
  'web/src/  chat.ts',
  'web/src/chat/  words.ts'
]);
assert.deepStrictEqual(map(root, 'web/src/chat/'), [
  'web/src/chat/words.ts (6)  excerpt short Line <- tests/web/test-words.ts chat.ts'
]);
assert.deepStrictEqual(map(root, 'web/src'), ['web/src/chat.ts (2)  ', 'web/src/chat/  words.ts']);
assert.deepStrictEqual(map(root, 'web/src/chat/words.ts'), [
  'web/src/chat/words.ts (6) <- tests/web/test-words.ts chat.ts',
  '1: const HIDDEN',
  '2: function excerpt(text: string): string <- tests/web/test-words.ts chat.ts',
  '5: const short = (text: string) <- tests/web/test-words.ts',
  '6: interface Line { id, text } <- tests/web/test-words.ts chat.ts'
]);
assert.deepStrictEqual(map(root, 'watchparty/wire.py'), [
  'watchparty/wire.py (6) <- ./app.py',
  '1: LIMIT: int = 5',
  '4: class Frame',
  '5:   async def read(self) -> int'
]);
assert.deepStrictEqual(map(root, 'Frame'), ['watchparty/wire.py:4  class Frame <- ./app.py']);
assert.deepStrictEqual(map(root, 'cut'), []);

fs.rmSync(root, { recursive: true });
