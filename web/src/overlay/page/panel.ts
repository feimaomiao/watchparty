import type { PickGif } from '../app.ts';
import { filterEmotes } from '../emotes.ts';
import { emoticonList } from '../emoticons.ts';
import { gifPath } from '../gifs.ts';
import { chatPointerDown, wakeChat } from './chat-box.ts';
import { sendCurrent } from './compose.ts';
import { O, state } from './core.ts';
import { contain } from './float.ts';
import { SEARCH_DEBOUNCE_MS, debounced, pickedName } from './grids.ts';
import { autoGrow, insertAtCursor } from './input.ts';
import { clearNewbar, jumpToLatest, nearBottom } from './lines.ts';
import { closePicker, insertEmote, renderEmoteGrid, sendGif, togglePicker } from './picker.ts';
import { cancelReply } from './reply.ts';
import { acOpen, acceptAc, hideAc, moveAc, updateAc } from './suggest.ts';
import { sendTyping, stopTypingTimer } from './wire.ts';
import { get, input, isElement, typed } from './find.ts';

export function buildPanel(): void {
  const p = document.createElement('div');
  p.className = 'wp-panel';
  p.innerHTML =
    '<div class="wp-head">' +
    '<span class="wp-title">Watch Party</span>' +
    '<span class="wp-status" data-wp="status"></span>' +
    '<button class="wp-close" data-wp="close" aria-label="Close chat" title="Close chat" data-wp-icon="close"></button></div>' +
    // Sidebar video: one section per camera. The call controls and settings live in the dock.
    '<div class="wp-call wp-dark" data-wp="call"><div class="wp-call-grid" data-wp="callgrid"></div></div>' +
    '<div class="wp-msgs" data-wp="msgs" role="log" aria-live="polite"></div>' +
    '<button class="wp-newbar" data-wp="newbar" style="display:none"></button>' +
    '<form class="wp-form" data-wp="form">' +
    '<div class="wp-emote-picker" data-wp="emotepicker" style="display:none">' +
    '<div class="wp-emote-bar"><input class="wp-emote-search" data-wp="emotesearch" autocomplete="off" aria-label="Search GIFs and emotes" placeholder="Search GIFs and emotes…"/></div>' +
    '<div class="wp-emote-scroll" data-wp="emotescroll"></div><div data-wp="gifform"></div></div>' +
    '<div class="wp-ac" data-wp="ac" id="wp-ac-list" role="listbox" aria-label="Emote suggestions" style="display:none"></div>' +
    '<div class="wp-replychip" data-wp="replychip" style="display:none"></div>' +
    '<div class="wp-typing" data-wp="typing"></div>' +
    '<div class="wp-input-row">' +
    '<textarea class="wp-input" data-wp="input" autocomplete="off" rows="1" ' +
    'placeholder="Message…" maxlength="2000" aria-label="Message" aria-autocomplete="list" ' +
    'aria-controls="wp-ac-list" aria-expanded="false"></textarea>' +
    '<button type="button" class="wp-emote-btn" data-wp="emotebtn" title="Emotes" aria-label="Emotes" data-wp-icon="mood"></button>' +
    '</div></form>';
  document.body.appendChild(p);
  get(p, 'close').addEventListener('click', () => O.toggle());
  state.callRoot = get(p, 'call'); // (it can move out of the panel, to the camera column)
  // Floating chat: drag by the header, resize from the corner grip (inert when docked).
  p.querySelector<HTMLElement>('.wp-head')?.addEventListener('pointerdown', e => chatPointerDown(e, false));
  const chatGrip = document.createElement('div');
  chatGrip.className = 'wp-chat-size';
  chatGrip.title = 'Drag to resize';
  p.appendChild(chatGrip);
  chatGrip.addEventListener('pointerdown', e => chatPointerDown(e, true));
  // Floating chat goes see-through when idle; hover, focus and new messages make it solid.
  p.addEventListener('mouseenter', function () {
    state.chatHover = true;
    wakeChat();
  });
  p.addEventListener('mouseleave', function () {
    state.chatHover = false;
    wakeChat();
  });
  p.addEventListener('focusin', () => wakeChat());
  p.addEventListener('focusout', () => wakeChat());
  wireInput(p);
  wirePicker(p);
  // Swallow key events inside the panel so the room's player shortcuts
  // (m=mute, f=fullscreen, space=play/pause, arrows=seek) don't fire while typing.
  // Bubble-phase stopPropagation: the input still receives the key (target phase),
  // but it never reaches the room's document-level keydown handler.
  // Contain the mouse wheel inside the chat: it scrolls the chat's own scrollable lists
  // (messages, autocomplete, emote grid) but never reaches the room's player handlers and
  // never scrolls the page/video behind the panel.
  contain(p, '[data-wp="msgs"],[data-wp="ac"],.wp-emote-scroll');
  const msgsBox = get(p, 'msgs');
  get(p, 'newbar').addEventListener('click', () => jumpToLatest(p));
  msgsBox.addEventListener('scroll', function () {
    if (nearBottom(msgsBox)) clearNewbar(p);
  });
  state.panel = p;
  if (state.instanceName) {
    const title = p.querySelector('.wp-title');
    if (title) title.textContent = state.instanceName;
  }
}
// Enter (and the arrows) while an IME is composing belong to the IME: that Enter accepts a
// Japanese/Chinese/Korean conversion, and sending there sent the half-typed text
const imeHas = (e: KeyboardEvent): boolean => e.isComposing || e.keyCode === 229;

/** The box messages are typed in: Enter sends, and the suggestions over it have the keys while they show. */
function wireInput(p: HTMLElement): void {
  const input = typed(p);
  get(p, 'form').addEventListener('submit', function (e) {
    e.preventDefault();
    sendCurrent(p);
  });
  input.addEventListener('input', function () {
    autoGrow(input);
    updateAc(p);
    if (input.value.trim()) {
      sendTyping(true);
      stopTypingTimer();
      state.typingTimer = setTimeout(() => sendTyping(false), 3000);
    } else {
      stopTypingTimer();
      sendTyping(false);
    }
  });
  input.addEventListener('blur', function () {
    hideAc(p);
    stopTypingTimer();
    sendTyping(false);
  });
  input.addEventListener('keydown', function (e) {
    if (imeHas(e)) return;
    if (acOpen(p)) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        moveAc(p, 1);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        moveAc(p, -1);
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        acceptAc(p);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        hideAc(p);
        return;
      }
    }
    if (e.key === 'Escape' && state.replyTo) {
      e.preventDefault();
      cancelReply();
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendCurrent(p);
    }
  });
}

/** The emote picker, its button and its search. */
function wirePicker(p: HTMLElement): void {
  const emotebtn = get(p, 'emotebtn');
  emotebtn.addEventListener('click', function (e) {
    e.stopPropagation();
    togglePicker(p);
  });
  const emotesearch = input(p, 'emotesearch');
  emotesearch.addEventListener(
    'input',
    debounced(() => renderEmoteGrid(p, emotesearch.value), SEARCH_DEBOUNCE_MS)
  );
  emotesearch.addEventListener('keydown', function (e) {
    if (imeHas(e)) return; // the IME's Enter (see the input's)
    if (e.key === 'Enter') {
      e.preventDefault();
      // Follows the grid's own order (GIFs, then Emoticons, then All emotes), so Enter always
      // takes the item the user can see first. Nothing typed: no GIF, which would be sent at once.
      const ta2 = typed(p);
      const lq = emotesearch.value.toLowerCase();
      const gifs: PickGif[] = lq ? [...state.gifs, ...state.myGifs] : [];
      const gif = gifs.find(g => gifPath(g) && g.name.toLowerCase().includes(lq));
      if (gif) return sendGif(p, gif);
      const tic = emoticonList(emotesearch.value, 1)[0];
      const first = tic || filterEmotes(state.emoteMap, emotesearch.value)[0];
      if (first) {
        if (tic) {
          insertAtCursor(ta2, tic.name + ' ');
          ta2.focus();
          autoGrow(ta2);
        } else insertEmote(ta2, first.name);
        togglePicker(p);
      }
      return;
    }
    if (e.key === 'Escape') {
      togglePicker(p);
      typed(p).focus();
    }
  });
  state.gifView = O.gifSearchInto(get(p, 'emotepicker'), function (grid) {
    grid.addEventListener('click', function (e) {
      const hit = pickedName(e, grid);
      if (hit?.el._wpGif) sendGif(p, hit.el._wpGif);
    });
  });
  document.addEventListener('mousedown', function (e) {
    const picker = get(p, 'emotepicker'),
      at = isElement(e.target) ? e.target : null;
    if (picker.style.display !== 'none' && !picker.contains(at) && !emotebtn.contains(at)) closePicker(p);
  });
}
