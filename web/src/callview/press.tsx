import type { ComponentProps } from 'react';

/**
 * A button with the dock's own look (chat-overlay.css .wp-cb and what else is on it). Enter held down presses it once: a
 * browser clicks at every repeat, and the microphone would go on and off.
 */
export function Press(props: ComponentProps<'button'>) {
  return (
    <button
      type="button"
      onKeyDown={e => {
        if (e.repeat && e.key === 'Enter') e.preventDefault();
      }}
      {...props}
    />
  );
}
