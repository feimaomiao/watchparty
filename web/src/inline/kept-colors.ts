import { roomSettingGet } from '../room/kept.ts';
import { parseJson } from '../shared/json.ts';
import { recordOf, text } from '../shared/shape.ts';
import { keptSignIn } from '../shared/sign-in.ts';

const readColors = recordOf(text);

export function showKeptColors(room: string | null): void {
  try {
    if (!keptSignIn()) return;
    const colors = readColors(parseJson(roomSettingGet(localStorage, room, 'wp_room_theme', null)));
    for (const [name, value] of Object.entries(colors ?? [])) document.documentElement.style.setProperty(name, value);
  } catch {}
}
