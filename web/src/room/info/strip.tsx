// The room's shows, each a picture to look at instead of the one that is there.
import { cn } from 'cn';
import { memo, useEffect, useRef, useState } from 'react';
import { Button } from '../../ui/button.tsx';
import { Icon } from '../../ui/icon.tsx';
import { turn, watchReel, type More } from './reel.ts';
import type { Strip, Tile } from './words.ts';

const Show = memo(function Show(p: { tile: Tile; i: number; on: boolean; lookAt: (id: string) => void }) {
  const { tile, i, on, lookAt } = p;
  return (
    <Button
      variant="ghost"
      data-k={'tile-' + i}
      title={tile.title}
      aria-pressed={on}
      onClick={() => lookAt(tile.id)}
      className={cn(
        'wp-info-tile grid w-(--tile) flex-none justify-stretch gap-0.75 rounded-none border-0 p-0 text-left',
        'not-data-disabled:hover:bg-transparent focus-visible:outline-0'
      )}
    >
      <span
        style={{ backgroundImage: tile.pic ? `url("${tile.pic}")` : undefined }}
        className={cn(
          'mb-1 block aspect-video rounded-md bg-raised bg-cover bg-center transition-opacity duration-200 motion-reduce:duration-0',
          'in-[button:focus-visible]:ring-2 in-[button:focus-visible]:ring-accent/60 in-[button:focus-visible]:inset-ring-0',
          on
            ? 'ring-2 ring-accent'
            : 'opacity-62 inset-ring inset-ring-line in-[button:hover]:opacity-90 in-[button:focus-visible]:opacity-90'
        )}
      />
      <span className="wp-info-tname truncate font-serif text-[13.5px] leading-[1.3] font-semibold">{tile.name}</span>
      <span className="wp-info-tnext truncate text-xs text-dim">{tile.next}</span>
    </Button>
  );
});

/** Only for a mouse: the keyboard goes from show to show, and each comes into sight. */
function Arrow(p: { k: string; icon: string; label: string; hidden: boolean; className: string; onClick: () => void }) {
  return (
    <Button
      data-k={p.k}
      title={p.label}
      aria-label={p.label}
      tabIndex={-1}
      hidden={p.hidden}
      onClick={p.onClick}
      className={cn(
        'absolute top-0 z-1 size-8.5 translate-y-[calc(var(--tile)*9/32-50%)] rounded-full border-ink/18 bg-page/86 p-0',
        'shadow-over hover:bg-page/96',
        p.className
      )}
    >
      <Icon name={p.icon} />
    </Button>
  );
}

export function ShowStrip({ strip: { tiles, at }, lookAt }: { strip: Strip; lookAt: (id: string) => void }) {
  const reel = useRef<HTMLDivElement>(null),
    [more, setMore] = useState<More>({ before: false, after: false });
  useEffect(() => {
    if (!reel.current) return;
    return watchReel(reel.current, now =>
      setMore(was => (was.before === now.before && was.after === now.after ? was : now))
    );
  }, [tiles.length, at]);
  return (
    <div
      role="group"
      aria-label="The room's shows"
      className={cn(
        'wp-info-strip relative mt-7.5 [--tile:168px] max-[641px]:[--tile:132px] low:hidden',
        'incall:mt-5.5 incall:[--tile:136px] incall:low:block incall:upright:mt-3.5 incall:upright:[--tile:112px]'
      )}
    >
      <div ref={reel} className="flex gap-3 overflow-x-auto pb-1 [scrollbar-width:none]">
        {tiles.map((tile, i) => (
          <Show key={tile.id} tile={tile} i={i} on={tile.id === at} lookAt={lookAt} />
        ))}
      </div>
      <Arrow
        k="strip-prev"
        icon="chevron_left"
        label="Earlier shows"
        hidden={!more.before}
        className="-left-2.5"
        onClick={() => turn(reel.current, -1)}
      />
      <Arrow
        k="strip-next"
        icon="chevron_right"
        label="More shows"
        hidden={!more.after}
        className="-right-2.5"
        onClick={() => turn(reel.current, 1)}
      />
    </div>
  );
}
