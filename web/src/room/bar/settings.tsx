// Sound, subtitles and quality: what the tune button opens.
import type { ReactNode } from 'react';
import { Button } from '../../ui/button.tsx';
import { Icon } from '../../ui/icon.tsx';
import { PickInput } from '../../ui/pick-input.tsx';
import { Popover } from '../../ui/popover.tsx';
import { Select } from '../../ui/select.tsx';
import { useStore } from '../../ui/use-store.ts';
import { kindOn, type Track } from '../bar-view.ts';
import { SUB_FONTS, isFont, type Look } from '../settings.ts';
import { R, shown } from '../page/core.ts';
import { IconButton } from './icon-button.tsx';

const { bar } = shown;

function Row({
  icon,
  name,
  hidden,
  title,
  children
}: {
  icon: string;
  name: string;
  hidden?: boolean;
  title?: string;
  children: ReactNode;
}) {
  return (
    <label hidden={hidden} title={title} className="flex items-center gap-2">
      <Icon name={icon} className="text-dim" />
      <span className="w-[4.6em] flex-none text-sm text-dim">{name}</span>
      {children}
    </label>
  );
}
function TrackRow({
  id,
  icon,
  name,
  tracks,
  on,
  pick
}: {
  id: string;
  icon: string;
  name: string;
  tracks: readonly Track[];
  on: number | null;
  pick: (index: number) => void;
}) {
  return (
    <Row icon={icon} name={name} hidden={!tracks.length}>
      <Select
        id={id}
        aria-label={name}
        className="max-w-65 flex-1"
        value={on ?? ''}
        onChange={e => pick(+e.target.value)}
      >
        {tracks.map(t => (
          <option key={t.index} value={t.index}>
            {t.name}
          </option>
        ))}
      </Select>
    </Row>
  );
}

/** For everyone in the room, only with a subtitle on. */
function Timing() {
  const offset = useStore(bar, b => b.offset),
    on = useStore(bar, b => kindOn(b.tracks) !== null);
  const by = (d: number, sign: string, says: string) => (
    <Button data-d={d} aria-label={`Subtitles ${says}`} onClick={() => R.shiftSubs(d)}>
      {sign}
    </Button>
  );
  return (
    <span
      id="wp-off"
      hidden={!on}
      title="Subtitle offset for everyone in the room: + shows them earlier, − later"
      className="flex items-center gap-1"
    >
      <span className="flex-1 text-sm text-dim">Subtitle timing</span>
      {by(-0.5, '−½', '0.5 s later')}
      {by(-0.1, '−', '0.1 s later')}
      <span id="wp-offv" className="min-w-[4.5em] text-center text-dim tabular-nums">
        {`${offset > 0 ? '+' : ''}${offset.toFixed(1)} s`}
      </span>
      {by(0.1, '+', '0.1 s earlier')}
      {by(0.5, '+½', '0.5 s earlier')}
    </span>
  );
}

function Check() {
  const check = useStore(bar, b => b.check);
  return (
    <div
      id="wp-sync"
      hidden={!check}
      title="Checked by lining the subtitles up with the speech in the sound track you picked (ffsubsync); Apply sets it for everyone in the room"
      className="max-w-75 text-sm text-dim"
    >
      <span id="wp-synct">{check?.text}</span>{' '}
      <Button id="wp-syncbtn" hidden={!check?.act} className="ml-1 text-sm" onClick={() => R.applySync()}>
        {check?.act === 'undo' ? 'Undo' : 'Apply'}
      </Button>
    </div>
  );
}

type Amount = 'size' | 'pos' | 'opacity';
function AmountRow({
  id,
  of,
  as,
  name,
  min,
  max,
  step,
  title
}: {
  id: string;
  of: Amount;
  as: (amount: number) => Partial<Look>;
  name: string;
  min: number;
  max: number;
  step: number;
  title?: string;
}) {
  const amount = useStore(bar, b => b.look[of]);
  return (
    <>
      <label htmlFor={id}>{name}</label>
      <PickInput
        type="range"
        id={id}
        min={min}
        max={max}
        step={step}
        title={title}
        aria-valuetext={`${amount}%`}
        value={amount}
        className="w-full min-w-0"
        onStep={v => R.trySubStyle(as(+v))}
        onPick={v => R.setSubStyle(as(+v))}
        onBlur={() => R.dropSubStyle()}
      />
      <output htmlFor={id} className="text-right tabular-nums">
        {amount}%
      </output>
    </>
  );
}
function ColorRow({
  id,
  of,
  as,
  name
}: {
  id: string;
  of: 'color' | 'bg';
  as: (hex: string) => Partial<Look>;
  name: string;
}) {
  const color = useStore(bar, b => b.look[of]);
  return (
    <>
      <label htmlFor={id}>{name}</label>
      <PickInput
        type="color"
        id={id}
        value={color}
        className="col-span-2 h-6.5 w-14 min-w-0 cursor-pointer rounded-md border border-solid border-line bg-field p-0.5"
        onStep={hex => R.trySubStyle(as(hex))}
        onPick={hex => R.setSubStyle(as(hex))}
      />
    </>
  );
}
/** How text subtitles look, for everyone: only with one of those on (ASS brings its own look, and PGS is pictures). */
function Style() {
  const text = useStore(bar, b => kindOn(b.tracks) === 'text'),
    font = useStore(bar, b => b.look.font);
  return (
    <details id="wp-substyle" hidden={!text} className="text-sm text-dim">
      <summary className="cursor-pointer py-0.75 hover:text-text">
        Subtitle style<span className="float-right text-xs opacity-80">for everyone here</span>
      </summary>
      <div className="grid grid-cols-[5.6em_1fr_3em] items-center gap-2 pt-2 accent-accent [color-scheme:var(--wp-scheme)]">
        <label htmlFor="wp-ss-font">Font</label>
        <Select
          id="wp-ss-font"
          className="col-span-2 text-sm"
          value={font}
          onChange={e => {
            if (isFont(e.target.value)) R.setSubStyle({ font: e.target.value });
          }}
        >
          {Object.entries(SUB_FONTS).map(([value, [name]]) => (
            <option key={value} value={value}>
              {name}
            </option>
          ))}
        </Select>
        <AmountRow id="wp-ss-size" of="size" as={size => ({ size })} name="Size" min={50} max={250} step={10} />
        <AmountRow
          id="wp-ss-pos"
          of="pos"
          as={pos => ({ pos })}
          name="Height"
          min={0}
          max={85}
          step={1}
          title="How far up the picture"
        />
        <ColorRow id="wp-ss-color" of="color" as={color => ({ color })} name="Text color" />
        <ColorRow id="wp-ss-bg" of="bg" as={bg => ({ bg })} name="Background" />
        <AmountRow
          id="wp-ss-opacity"
          of="opacity"
          as={opacity => ({ opacity })}
          name="Opacity"
          min={0}
          max={100}
          step={5}
          title="The background's: 0% is none"
        />
        <Button
          id="wp-ss-reset"
          className="col-span-full justify-self-end px-3 py-0.75 text-sm"
          onClick={() => R.resetSubStyle()}
        >
          Reset
        </Button>
      </div>
    </details>
  );
}

function Quality() {
  const { choices, value, title } = useStore(bar, b => b.quality);
  return (
    <Row icon="high_quality" name="Quality" title={title}>
      <Select
        id="wp-quality"
        aria-label="Quality"
        className="max-w-65 flex-1"
        value={value}
        onFocus={() => R.qualityMenu()} // (what's measured may have changed since)
        onChange={e => R.pickQuality(e.target.value)}
      >
        {choices.map(c => (
          <option key={c.value} value={c.value} disabled={!c.value}>
            {c.text}
          </option>
        ))}
      </Select>
    </Row>
  );
}

export function Settings() {
  const open = useStore(bar, b => b.open),
    full = useStore(bar, b => b.full),
    dot = useStore(bar, b => !!b.check?.dot),
    tracks = useStore(bar, b => b.tracks),
    name = 'Sound, subtitles and quality';
  return (
    <Popover
      open={open}
      onOpen={now => bar.set({ open: now })}
      id="wp-avpop"
      label={name}
      dark={full}
      className="grid min-w-70 gap-2"
      button={
        <IconButton id="wp-avbtn" icon="tune" label={name} title={name} className="relative">
          {dot && <span className="absolute top-1 right-1 size-1.75 rounded-full bg-accent" />}
        </IconButton>
      }
    >
      {!tracks.sounds.length && !tracks.subs.length && (
        <div id="wp-avnone" className="max-w-75 text-sm text-dim">
          Nothing is playing yet: the sound and subtitle choices come with the movie.
        </div>
      )}
      <TrackRow
        id="wp-audio"
        icon="audiotrack"
        name="Sound"
        tracks={tracks.sounds}
        on={tracks.sound}
        pick={i => R.pickSound(i)}
      />
      <TrackRow
        id="wp-sub"
        icon="subtitles"
        name="Subtitles"
        tracks={tracks.subs}
        on={tracks.sub}
        pick={i => R.pickSub(i)}
      />
      <Timing />
      <Check />
      <Style />
      <Quality />
    </Popover>
  );
}
