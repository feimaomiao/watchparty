export interface Opener {
  readonly from: { readonly current: HTMLElement };
  readonly back: () => HTMLElement | null;
  readonly opens: () => void;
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
