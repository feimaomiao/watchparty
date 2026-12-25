// The room's colors from the first paint on, as this browser had them last (room/parts/colors.tsx keeps them with its
// settings for the room, and puts them right once the room answers). Not without a sign-in: the page then asks for one,
// in the default colors.
import { roomSettingGet } from '../room/kept.ts';
import { parseJson } from '../shared/json.ts';
import { recordOf, shape, text } from '../shared/shape.ts';

const readSignIn = shape({ token: text }, {}),
  readColors = recordOf(text);

export function showKeptColors(room: string | null): void {
  try {
    if (!readSignIn(parseJson(localStorage.getItem('wp_room_auth')))?.token) return;
    const colors = readColors(parseJson(roomSettingGet(localStorage, room, 'wp_room_theme', null)));
    for (const [name, value] of Object.entries(colors ?? [])) document.documentElement.style.setProperty(name, value);
  } catch {} // (a browser that lets no page keep anything)
}
