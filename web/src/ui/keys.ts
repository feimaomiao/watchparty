// What a key press is for, when it is not for us.

/** The input method's own Enter or Escape (Japanese, Chinese). */
export const isIme = (e: { readonly nativeEvent: KeyboardEvent; readonly keyCode: number }): boolean =>
  e.nativeEvent.isComposing || e.keyCode === 229;

/** Escape there empties a search with text in it: the browser's own. */
export const emptiesSearch = (at: EventTarget | null): boolean =>
  at instanceof HTMLInputElement && at.type === 'search' && at.value !== '';
