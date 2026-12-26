import { createStore, type Readable } from './store.ts';

export interface Question {
  readonly title: string;
  readonly text?: string;
  readonly yes: string;
}
export interface Ask {
  readonly store: Readable<{ readonly open: boolean; readonly question: Question | null }>;
  readonly sure: (question: Question) => Promise<boolean>;
  readonly answer: (yes: boolean) => void;
}

export function createAsk(): Ask {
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
