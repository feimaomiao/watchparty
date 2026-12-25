import { useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';

/**
 * A list, whose rows are the children that have a button. A row can go with the focus in it, or the button alone that
 * had it: then the row that comes to be in its place has it, the row itself and none of its buttons, which an Enter
 * still on its way would press. With no row left it is `none`'s. The list stays on the page while it is empty: one that
 * goes with its last row passes nothing on.
 */
export function RowList({
  id,
  none,
  className,
  children
}: {
  id?: string;
  none: RefObject<HTMLElement | null>;
  className?: string;
  children: ReactNode;
}) {
  const list = useRef<HTMLDivElement>(null),
    had = useRef<{ what: Element; row: Element; at: number } | null>(null);
  const rowsOf = (e: Element) => [...e.children].filter(row => row.querySelector('button'));
  useLayoutEffect(() => {
    if (!list.current || !had.current || had.current.what.isConnected) return;
    const { row, at } = had.current,
      rows = rowsOf(list.current),
      next = rows.includes(row) ? row : rows[Math.min(at, rows.length - 1)];
    had.current = null;
    if (next instanceof HTMLElement) {
      next.tabIndex = -1;
      next.focus({ preventScroll: true });
    } else none.current?.focus({ preventScroll: true });
  });
  return (
    <div
      ref={list}
      id={id}
      className={className}
      onFocus={e => {
        const rows = rowsOf(e.currentTarget),
          at = rows.findIndex(row => row.contains(e.target)),
          row = rows[at];
        had.current = row ? { what: e.target, row: row, at: at } : null;
      }}
      onBlur={() => {
        had.current = null; // (React says nothing of one that goes as it draws)
      }}
    >
      {children}
    </div>
  );
}
