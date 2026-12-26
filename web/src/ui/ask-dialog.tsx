// The dialog of "Are you sure?" (ask.ts). A click beside it answers nothing, Escape says no, and so does an Enter
// pressed too soon: Cancel has the focus.
import { AlertDialog } from '@base-ui/react/alert-dialog';
import { useRef } from 'react';
import type { Ask } from './ask.ts';
import { Button } from './button.tsx';
import { DialogBox } from './dialog.tsx';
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
        <DialogBox
          from={here}
          id="wp-ask"
          initialFocus={no}
          className="inset-0 m-auto h-fit max-h-[calc(100dvh-32px)] w-[min(420px,calc(100%-32px))] rounded-xl border border-solid border-line p-5"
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
        </DialogBox>
      </AlertDialog.Root>
    </>
  );
}
