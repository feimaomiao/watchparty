// "Are you sure?", asked by a module and answered in a dialog (ask-dialog.tsx): what the browser's own confirm() did, but it
// stops nothing else on the page meanwhile.
import { createStore, type Readable } from './store.ts';

export interface Question {
  readonly title: string;
  /** What comes of it. */
  readonly text?: string;
  /** The button that does it: a verb, "Delete room". */
  readonly yes: string;
}
export interface Ask {
  readonly store: Readable<{ readonly open: boolean; readonly question: Question | null }>;
  /** Whether it is to be done. One at a time: another, while one is up, isn't. */
  readonly sure: (question: Question) => Promise<boolean>;
  /** Nothing, while none is up. */
  readonly answer: (yes: boolean) => void;
}

export function createAsk(): Ask {
  // (the question stays once it is answered: the dialog is on the page for a moment more)
  const store = createStore<{ open: boolean; question: Question | null }>({ open: false, question: null });
  let told: ((yes: boolean) => void) | null = null;
  return {
    store,
    sure(question) {
      if (told) return Promise.resolve(false);
      return new Promise(done => {
        told = done;
        store.set({ open: true, question });
      });
    },
    answer(yes) {
      const done = told;
      told = null;
      if (!done) return;
      store.set({ open: false });
      done(yes);
    }
  };
}
