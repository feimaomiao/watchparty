// A search field and what it finds, as one: the focus stays in the field, ↓ and ↑ mark one of them, Enter picks it, and a
// screen reader says which is marked and how many there are.
import { Autocomplete } from '@base-ui/react/autocomplete';
import type { ReactElement, ReactNode } from 'react';
import { isIme } from './keys.ts';

export function Found<T>({
  field,
  term,
  onType,
  items,
  keyOf,
  onPick,
  label,
  itemTitle,
  itemText,
  className,
  children
}: {
  /** An Input. */
  field: ReactElement;
  term: string;
  onType: (term: string) => void;
  items: readonly T[];
  keyOf: (item: T) => string;
  /** It was clicked, or marked and Enter pressed. The field and its text are as they were. */
  onPick: (item: T) => void;
  /** What the list is. */
  label: string;
  itemTitle?: (item: T) => string;
  itemText: (item: T) => string;
  /** The box they are in: on the page while there are any, or `children`. */
  className?: string;
  /** Said under them. */
  children?: ReactNode;
}) {
  const up = items.length > 0;
  return (
    // (inline: the list lies where it is written, and what is in it is ours to say, not the text's to filter)
    <Autocomplete.Root
      inline
      open={up}
      mode="none"
      items={items}
      itemToStringValue={itemText}
      value={term}
      onValueChange={onType}
    >
      <Autocomplete.Input
        render={field}
        onKeyDownCapture={e => {
          if (isIme(e)) e.stopPropagation(); // (an input method has the arrows and Enter to itself)
        }}
      />
      <div data-slot="found" hidden={!up && !children} className={className}>
        <Autocomplete.List aria-label={label} data-slot="found-list">
          {items.map((item, i) => (
            <Autocomplete.Item
              key={keyOf(item)}
              index={i}
              value={item}
              data-slot="found-item"
              title={itemTitle?.(item)}
              className="cursor-pointer px-2.5 py-2 text-base select-none data-highlighted:bg-elev-2"
              onClick={e => {
                e.preventBaseUIHandler(); // (it would put its text in the field)
                onPick(item);
              }}
            >
              {itemText(item)}
            </Autocomplete.Item>
          ))}
        </Autocomplete.List>
        {children}
      </div>
    </Autocomplete.Root>
  );
}
