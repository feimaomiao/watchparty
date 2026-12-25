import { useRef } from 'react';
import { Button } from '../ui/button.tsx';
import { Icon } from '../ui/icon.tsx';
import { useStore } from '../ui/use-store.ts';
import { shownTheme, type Block, type Key } from './block.ts';
import { ACCENTS, accentOf } from './math.ts';
import { AnyColor, Swatch } from './swatch.tsx';

/** The room's accent and background. */
export function Colors({ block }: { block: Block }) {
  const now = useStore(block.store, s => s),
    theme = shownTheme(now),
    accent = accentOf(theme),
    bg = useRef<HTMLLabelElement>(null);
  const field = (key: Key) => ({
    value: now.picking?.key === key ? now.picking.hex : now.given[key],
    onStep: (hex: string) => block.drag(key, hex),
    onPick: (hex: string) => block.close(key, hex),
    onEnter: () => block.enter(key),
    onLeave: () => block.leave(key)
  });
  const listed = ACCENTS.some(([, hex]) => hex === accent);
  return (
    <div className="wp-ed-set wp-colors">
      <b>Colors</b>
      <div className="wp-set-item">
        <span className="wp-set-name">Accent</span>
        <div className="wp-set-swatches" role="group" aria-label="The room’s accent color">
          {ACCENTS.map(([name, hex]) => (
            <Swatch key={hex} name={name} hex={hex} on={hex === accent} onPick={() => block.pick('accent', hex)} />
          ))}
          <AnyColor
            {...field('accent')}
            className="wp-swatch-own"
            title="Any color"
            label="Any accent color"
            on={!listed}
            hex={listed ? undefined : accent}
          />
        </div>
      </div>
      <div className="wp-set-item">
        <span className="wp-set-name">
          Background
          <small>The background follows the accent until you pick one.</small>
        </span>
        <AnyColor
          {...field('bg')}
          ref={bg}
          className="wp-swatch-bg"
          title="Pick a background"
          label="Background color"
          on={!!theme?.bg}
        >
          <Icon name="colorize" />
        </AnyColor>
        <Button
          className="wp-set-btn"
          title="Let the background follow the accent"
          disabled={!theme?.bg}
          focusableWhenDisabled={false}
          onClick={() => {
            block.pick('bg', '');
            if (!block.store.get().theme?.bg) bg.current?.querySelector('input')?.focus(); // (not lost with the button)
          }}
        >
          Auto
        </Button>
      </div>
    </div>
  );
}
