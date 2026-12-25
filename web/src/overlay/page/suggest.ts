import { currentWord, emoteSuggestions } from '../emotes.ts';
import { emoticonAcItems } from '../emoticons.ts';
import { state } from './core.ts';
import { find, typed } from './find.ts';
import { autoGrow } from './input.ts';
import { noteRecent } from './recent.ts';

const acEl = (p: HTMLElement): HTMLElement | null => find(p, 'ac');
export function acOpen(p: HTMLElement): boolean {
  const el = acEl(p);
  return !!el && el.style.display !== 'none' && state.acItems.length > 0;
}
// The textarea is a combobox over the .wp-ac listbox: aria-expanded says whether the list shows,
// aria-activedescendant names the highlighted option (focus never leaves the textarea).
function acAria(p: HTMLElement): void {
  const ta = typed(p);
  const open = acOpen(p);
  ta.setAttribute('aria-expanded', open ? 'true' : 'false');
  if (open && state.acIndex >= 0) ta.setAttribute('aria-activedescendant', 'wp-ac-opt-' + state.acIndex);
  else ta.removeAttribute('aria-activedescendant');
}
export function hideAc(p: HTMLElement): void {
  const el = acEl(p);
  if (el) el.style.display = 'none';
  state.acItems = [];
  state.acIndex = -1;
  acAria(p);
}
function renderAc(p: HTMLElement): void {
  const el = acEl(p);
  if (!el) return;
  el.innerHTML = '';
  state.acItems.forEach(function (it, i) {
    const row = document.createElement('div');
    row.className = 'wp-ac-item' + (i === state.acIndex ? ' wp-ac-item--active' : '');
    row.id = 'wp-ac-opt-' + i;
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', i === state.acIndex ? 'true' : 'false');
    if ('char' in it) {
      // emoticon: a glyph, not an image
      const sp = document.createElement('span');
      sp.className = 'wp-emoji';
      sp.textContent = it.char; // textContent — XSS-safe
      row.appendChild(sp);
    } else {
      const img = document.createElement('img');
      img.className = 'wp-emote';
      img.src = it.url;
      img.alt = it.name;
      if (it.srcset) img.srcset = it.srcset;
      row.appendChild(img);
    }
    const nm = document.createElement('span');
    nm.textContent = it.name;
    row.appendChild(nm);
    row.addEventListener('mousedown', function (e) {
      e.preventDefault();
      state.acIndex = i;
      acceptAc(p);
    });
    el.appendChild(row);
  });
  el.style.display = '';
  acAria(p);
}
export function updateAc(p: HTMLElement): void {
  const ta = typed(p);
  const cw = currentWord(ta.value, ta.selectionStart);
  // Emoticons complete from ONE character (`:` offers `:)`, `:D`, …) — emoticonAcItems
  // only accepts a punctuation-led word, so this can't fire on ordinary prose.
  const faces = emoticonAcItems(cw.word, 8);
  const items = [...faces, ...emoteSuggestions(state.emoteMap, cw.word, 8 - faces.length)];
  if (!items.length) {
    hideAc(p);
    return;
  }
  const pk = find(p, 'emotepicker');
  if (pk) pk.style.display = 'none';
  state.acItems = items;
  state.acIndex = 0;
  renderAc(p);
}
export function moveAc(p: HTMLElement, d: 1 | -1): void {
  if (!state.acItems.length) return;
  state.acIndex = (state.acIndex + d + state.acItems.length) % state.acItems.length;
  // Move the highlight on the rows already there; rebuilding would refetch every <img>.
  const rows = [...(acEl(p)?.children ?? [])];
  if (rows.length !== state.acItems.length) {
    renderAc(p);
    return;
  }
  rows.forEach(function (row, i) {
    const on = i === state.acIndex;
    row.classList.toggle('wp-ac-item--active', on);
    row.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  acAria(p);
}
export function acceptAc(p: HTMLElement): void {
  const ta = typed(p);
  const it = state.acItems[state.acIndex];
  if (!it) {
    hideAc(p);
    return;
  }
  const cw = currentWord(ta.value, ta.selectionStart);
  const insert = it.name + ' ';
  ta.value = ta.value.slice(0, cw.start) + insert + ta.value.slice(cw.end);
  const pos = cw.start + insert.length;
  ta.selectionStart = ta.selectionEnd = pos;
  if (!('char' in it)) noteRecent(it.name); // "Recent" resolves names against the emote map
  hideAc(p);
  ta.focus();
  autoGrow(ta);
}
