// The dialog of "Are you sure?" (ask.ts). A click beside it answers nothing, Escape says no, and so does an Enter
// pressed too soon: Cancel has the focus.
import { AlertDialog } from '@base-ui/react/alert-dialog';
import { useRef } from 'react';
import type { Ask } from './ask.ts';
import { Button } from './button.tsx';
import { arrived } from './dialog.tsx';
import { KEEP_KEYS } from './popup-keys.ts';
import { usePopupPlace } from './use-container.ts';
import { useStore } from './use-store.ts';

export function AskDialog({ ask }: { ask: Ask }) {
  const { open, question } = useStore(ask.store, s => s),
    here = useRef<HTMLSpanElement>(null),
    no = useRef<HTMLButtonElement>(null);
  return (
    <>
      <span ref={here} hidden />
      <AlertDialog.Root
        open={open}
        onOpenChange={now => {
          if (!now) ask.answer(false);
        }}
      >
        <AlertDialog.Portal {...usePopupPlace(here)}>
          <AlertDialog.Backdrop
            data-slot="dialog-backdrop"
            className="fixed inset-0 z-(--wp-z-ui) bg-scrim"
            onMouseDown={e => e.preventDefault()}
          />
          <AlertDialog.Popup
            ref={arrived}
            id="wp-ask"
            data-slot="dialog"
            initialFocus={no}
            {...KEEP_KEYS}
            className="fixed inset-0 z-(--wp-z-ui) m-auto h-fit max-h-[calc(100dvh-32px)] w-[min(420px,calc(100%-32px))] overflow-y-auto rounded-xl border border-solid border-line bg-page p-5 text-text shadow-pop outline-0"
          >
            <AlertDialog.Title data-slot="dialog-title" className="m-0 font-serif text-lg font-semibold wrap-anywhere">
              {question?.title}
            </AlertDialog.Title>
            {question?.text && (
              <AlertDialog.Description
                data-slot="dialog-text"
                className="mt-2 mb-0 text-base leading-normal text-dim wrap-anywhere"
              >
                {question.text}
              </AlertDialog.Description>
            )}
            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <Button ref={no} data-wp="askno" className="min-h-9 px-3.5" onClick={() => ask.answer(false)}>
                Cancel
              </Button>
              <Button variant="danger" data-wp="askyes" className="min-h-9 px-3.5" onClick={() => ask.answer(true)}>
                {question?.yes}
              </Button>
            </div>
          </AlertDialog.Popup>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </>
  );
}
