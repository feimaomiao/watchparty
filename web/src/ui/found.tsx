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
  field: ReactElement;
  term: string;
  onType: (term: string) => void;
  items: readonly T[];
  keyOf: (item: T) => string;
  onPick: (item: T) => void;
  label: string;
  itemTitle?: (item: T) => string;
  itemText: (item: T) => string;
  className?: string;
  children?: ReactNode;
}) {
  const up = items.length > 0;
  return (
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
          if (isIme(e)) e.stopPropagation();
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
