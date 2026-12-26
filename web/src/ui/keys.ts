export const isIme = (e: { readonly nativeEvent: KeyboardEvent; readonly keyCode: number }): boolean =>
  e.nativeEvent.isComposing || e.keyCode === 229;
