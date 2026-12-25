// Where the focus goes as the window closes.

export interface Opener {
  /** What the window was opened from: the body when nothing had the focus. */
  readonly from: { readonly current: HTMLElement };
  /** Asked as it closes: null leaves the focus alone. */
  readonly back: () => HTMLElement | null;
  /** The window opens now. */
  readonly opens: () => void;
  /** It closes for something that takes the focus itself. */
  readonly leaves: () => void;
}

const canHaveIt = (e: HTMLElement | null): e is HTMLElement =>
  !!e && e !== e.ownerDocument.body && e.getClientRects().length > 0 && !e.closest('[inert]');

export function createOpener(): Opener {
  let from = document.body,
    leaving = false;
  return {
    from: {
      get current() {
        return from;
      }
    },
    back() {
      if (leaving) return null;
      // (it has gone, with the part of the page it was in: the button that part is behind)
      return [from, document.getElementById('wp-showsbtn')].find(canHaveIt) ?? null;
    },
    opens() {
      const now = document.activeElement;
      from = now instanceof HTMLElement ? now : document.body;
      leaving = false;
    },
    leaves() {
      leaving = true;
    }
  };
}
