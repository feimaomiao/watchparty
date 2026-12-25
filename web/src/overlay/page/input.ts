export function autoGrow(ta: HTMLTextAreaElement): void {
  ta.style.height = 'auto';
  ta.style.height = Math.min(ta.scrollHeight, 120) + 'px'; // cap ~5 lines, then scroll
}
export function insertAtCursor(ta: HTMLTextAreaElement, text: string): void {
  const start = ta.selectionStart,
    end = ta.selectionEnd;
  ta.value = ta.value.slice(0, start) + text + ta.value.slice(end);
  ta.selectionStart = ta.selectionEnd = start + text.length;
}
