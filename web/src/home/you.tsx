// Settings, You: the viewer's name, color and account picture.
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { AnyColor, Swatch } from '../colors/swatch.tsx';
import { colorSwatches } from '../room/home.ts';
import { colorForUser, displayName, validColor } from '../shared/person.ts';
import { isIme } from '../ui/keys.ts';
import { PickInput } from '../ui/pick-input.tsx';
import { useHeld } from '../ui/use-held.ts';
import { useStore } from '../ui/use-store.ts';
import { Face } from './face.tsx';
import { drawSquare, jpegOf } from './picture-file.ts';
import { PIC_PX, PIC_ZOOM, type PicturePlacer } from './picture.ts';
import { FIRST_COLOR, type Profile } from './profile.ts';
import { TextSetting } from './text-setting.tsx';

export type Placer = PicturePlacer<HTMLCanvasElement>;
const SWATCHES = colorSwatches();

/** The name everyone sees, and its color. */
export function useMe(profile: Profile) {
  const { user, nick, color, pic } = useStore(profile.store, s => s),
    name = displayName(nick, user);
  return { user, name, hue: color || colorForUser(user), person: { user, name: name || '?', pic } };
}

/** The picture being placed: what the circle shows is what is kept. */
function Placing({
  placer,
  onDrop,
  onPress
}: {
  placer: Placer;
  onDrop: () => void;
  /** The button that saves it, which is off until that is done. */
  onPress: (button: HTMLButtonElement) => void;
}) {
  const { placing, busy } = useStore(placer.store, s => s),
    src = placing?.src;
  const canvas = useRef<HTMLCanvasElement>(null),
    drag = useRef<{ x: number; y: number } | null>(null);

  useLayoutEffect(() => {
    if (canvas.current && placing) drawSquare(canvas.current, placing);
  }, [placing]);
  useLayoutEffect(() => {
    if (src) canvas.current?.focus();
  }, [src]);
  useLayoutEffect(() => {
    const on = canvas.current;
    function wheel(e: WheelEvent) {
      const now = placer.store.get().placing;
      if (!now) return;
      e.preventDefault(); // (not the sheet's scroll: React's own listener can't say so)
      placer.zoom(now.zoom * Math.exp(-e.deltaY / 400));
    }
    on?.addEventListener('wheel', wheel, { passive: false });
    return () => on?.removeEventListener('wheel', wheel);
  }, [placer]);

  function drop() {
    placer.drop();
    onDrop();
  }
  async function save() {
    const jpeg = canvas.current && (await jpegOf(canvas.current));
    if (jpeg) await placer.save(jpeg);
  }
  function step(e: KeyboardEvent) {
    const [dx, dy] =
      new Map([
        ['ArrowLeft', [-1, 0] as const],
        ['ArrowRight', [1, 0] as const],
        ['ArrowUp', [0, -1] as const],
        ['ArrowDown', [0, 1] as const]
      ]).get(e.key) ?? [];
    if (dx === undefined || dy === undefined) return;
    e.preventDefault();
    placer.move(dx / 25, dy / 25);
  }
  function move({ clientX: x, clientY: y, currentTarget: on }: PointerEvent) {
    if (!drag.current) return;
    placer.move((x - drag.current.x) / on.clientWidth, (y - drag.current.y) / on.clientHeight);
    drag.current = { x, y };
  }
  const letGo = () => {
    drag.current = null;
  };
  return (
    <div
      className="wp-pic-box"
      data-wp="setpicbox"
      role="group"
      aria-label="Place your picture"
      hidden={!placing}
      onKeyDown={e => {
        if (e.key !== 'Escape' || isIme(e)) return;
        e.preventDefault(); // (Settings stays up until the next Escape)
        drop();
      }}
    >
      <canvas
        ref={canvas}
        className="wp-pic-canvas"
        data-wp="setpiccanvas"
        width={PIC_PX}
        height={PIC_PX}
        tabIndex={0}
        role="img"
        aria-label="Your picture: the arrow keys move it"
        onKeyDown={step}
        onPointerDown={e => {
          if (e.button) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { x: e.clientX, y: e.clientY };
        }}
        onPointerMove={move}
        onPointerUp={letGo}
        onPointerCancel={letGo}
      />
      <div className="wp-pic-side">
        <span className="wp-pic-hint">Drag to move it.</span>
        <label className="wp-pic-line">
          <span>Zoom</span>
          <PickInput
            type="range"
            min={1}
            max={PIC_ZOOM}
            step={0.01}
            data-wp="setpiczoom"
            value={placing?.zoom ?? 1}
            onStep={v => placer.zoom(+v)}
            onPick={v => placer.zoom(+v)}
          />
        </label>
        <div className="wp-pic-line">
          <button
            type="button"
            className="wp-set-btn wp-primary"
            data-wp="setpicsave"
            disabled={busy}
            onClick={e => {
              onPress(e.currentTarget);
              void save();
            }}
          >
            Use this picture
          </button>
          <button type="button" className="wp-set-btn" data-wp="setpiccancel" onClick={drop}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}

export function You({ profile, placer, base }: { profile: Profile; placer: Placer; base: string }) {
  const { user, nick, asked, color, pic, note } = useStore(profile.store, s => s),
    busy = useStore(placer.store, s => s.busy),
    { name, hue, person } = useMe(profile);
  const file = useRef<HTMLInputElement>(null),
    pick = useRef<HTMLButtonElement>(null),
    pressed = useRef<HTMLButtonElement>(null),
    colors = useRef<HTMLDivElement>(null);

  // The button pressed was off while it worked, and lost the keyboard; it may be gone now.
  useLayoutEffect(() => {
    const was = pressed.current;
    if (busy || !was) return;
    pressed.current = null;
    (was.getClientRects().length ? was : pick.current)?.focus();
  }, [busy]);

  const mine = !!color && !SWATCHES.some(s => s.hex === color),
    own = useHeld(color || FIRST_COLOR),
    [dragged, drag] = useState<string | null>(null), // (without the focus nothing is held, and Safari may give it none)
    ownColor = () => colors.current?.querySelector('input');
  return (
    <div id="wp-you">
      <div className="wp-set-item wp-pic-row">
        <span className="wp-set-name">Picture</span>
        <span data-wp="setpic" aria-hidden="true">
          <Face person={person} color={hue} className="wp-me-face wp-me-face--big" base={base} />
        </span>
        <button
          ref={pick}
          type="button"
          className="wp-set-btn"
          data-wp="setpicpick"
          disabled={busy}
          onClick={() => file.current?.click()}
        >
          {pic ? 'Change picture…' : 'Upload a picture…'}
        </button>
        <button
          type="button"
          className="wp-set-btn"
          data-wp="setpic0"
          hidden={!pic}
          disabled={busy}
          onClick={e => {
            pressed.current = e.currentTarget;
            void placer.save(null);
          }}
        >
          Remove
        </button>
        <input
          ref={file}
          type="file"
          accept="image/*"
          data-wp="setpicfile"
          aria-label="A picture from this device"
          hidden
          onChange={e => {
            const [picked] = e.target.files ?? [];
            if (picked) void placer.pick(picked);
            e.target.value = ''; // (the same file again is a change too)
          }}
        />
      </div>
      <Placing
        placer={placer}
        onDrop={() => pick.current?.focus()}
        onPress={button => {
          pressed.current = button;
        }}
      />
      <div className="wp-set-item">
        <span className="wp-set-name">Name</span>
        <TextSetting
          className="wp-set-sel"
          data-wp="setnick"
          maxLength={64}
          spellCheck={false}
          aria-label="Your name in the chat"
          placeholder={user || 'Your Jellyfin name'}
          value={asked ?? nick}
          onSave={profile.rename}
        />
      </div>
      <div className="wp-set-item">
        <span className="wp-set-name">Color</span>
        <div ref={colors} className="wp-set-swatches" role="group" aria-label="Your color" data-wp="setcolors">
          {SWATCHES.map(s => (
            <Swatch key={s.hex} name={s.name} hex={s.hex} on={s.hex === color} onPick={profile.recolor} />
          ))}
          <AnyColor
            title="Any color"
            hook="setcolorown"
            className="wp-swatch-own"
            on={mine}
            hex={mine ? color : undefined}
            value={dragged ?? own.value}
            onStep={hex => {
              own.set(hex);
              drag(hex);
            }}
            onEnter={own.enter}
            onLeave={own.leave}
            onPick={hex => {
              drag(null);
              if (validColor(hex)) profile.recolor(hex);
            }}
          />
        </div>
      </div>
      <div className="wp-set-item">
        <span className="wp-set-name wp-set-me">
          Everyone sees{' '}
          <b className="wp-named" data-wp="setme" style={{ '--wp-name': hue }}>
            {name || 'you'}
          </b>
        </span>
        <button
          type="button"
          className="wp-set-btn"
          data-wp="setcolor0"
          title="Back to the color picked from your account name"
          disabled={!color}
          onClick={() => {
            ownColor()?.focus(); // (this one is off once it is done)
            profile.recolor('');
          }}
        >
          Default color
        </button>
      </div>
      <div className="wp-set-note wp-set-warn" data-wp="setmenote" role="status" hidden={!note}>
        {note}
      </div>
    </div>
  );
}
