import { state } from './core.ts';
import { typed } from './find.ts';
import { held } from './follow.ts';

export function autoGrow(ta: HTMLTextAreaElement): void {
  held(() => {
    ta.style.height = 'auto';
    ta.style.height = Math.min(ta.scrollHeight, 120) + 'px';
  });
}
export function focusBox(): void {
  if (state.panel) typed(state.panel).focus();
}
export function insertText(text: string): void {
  if (!state.panel) return;
  const ta = typed(state.panel);
  const start = ta.selectionStart,
    end = ta.selectionEnd;
  ta.value = ta.value.slice(0, start) + text + ta.value.slice(end);
  ta.selectionStart = ta.selectionEnd = start + text.length;
  ta.focus();
  autoGrow(ta);
}
