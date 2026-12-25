// The overlay's parts of the page's Settings: Chat, Call and Devices. Each is a section the sheet lists by its data-jump,
// shows one of at a time, and lays out (room.css).
import { memo, type ReactNode } from 'react';
import type { DeviceKind } from '../call/types.ts';
import { CAM_MAX } from '../overlay/cams.ts';
import { Button } from '../ui/button.tsx';
import { PickInput } from '../ui/pick-input.tsx';
import { Segmented } from '../ui/segmented.tsx';
import { Choose, Setting, SettingTick } from '../ui/setting.tsx';
import { useStore } from '../ui/use-store.ts';
import { Press } from './press.tsx';
import type { Person, SettingsShown } from './settings-shown.ts';
import { settingsStore } from './settings-draw.ts';
import { call, chat, devices } from './settings.ts';
import { AUDIO_LABELS, VIDEO_LABELS } from './words.ts';

const useShown = <K extends keyof SettingsShown>(key: K): SettingsShown[K] => useStore(settingsStore, s => s[key]);
const nothing = () => {};

function Part({ id, name, icon, children }: { id: string; name: string; icon: string; children: ReactNode }) {
  const head = `wp-set-${id}-h`;
  return (
    <section
      id={`wp-set-${id}`}
      className="wp-set-part"
      data-jump={name}
      data-icon={icon}
      data-group="This browser"
      aria-labelledby={head}
    >
      <h3 id={head}>{name}</h3>
      {children}
    </section>
  );
}

type Key<T> = { [K in keyof SettingsShown]: SettingsShown[K] extends T ? K : never }[keyof SettingsShown];

function Tick({
  is,
  hook,
  ...props
}: {
  is: Key<boolean>;
  /** Its data-wp, and the row's. */
  hook: string;
  row?: string;
  label: string;
  note?: string;
  hidden?: boolean;
  onTick: (on: boolean) => void;
}) {
  return <SettingTick on={useShown(is)} data-wp={hook} {...props} />;
}

/** One of a few, side by side. */
function OneOf({
  is,
  hook,
  label,
  note,
  choices,
  onPick
}: {
  is: 'chatSits' | 'hideAfter' | 'videoSits' | 'onScreen';
  hook: string;
  label: string;
  note?: string;
  choices: readonly (readonly [value: string, text: string, off?: false, title?: string])[];
  onPick: (value: string) => void;
}) {
  return (
    <Setting label={label} note={note}>
      <Segmented
        data-wp={hook}
        label={label}
        choices={choices}
        value={useShown(is)}
        onPick={onPick}
        className="min-w-53 flex-none"
      />
    </Setting>
  );
}
const SITS = [
  ['sidebar', 'Sidebar'],
  ['float', 'Floating']
] as const;

/** One of a list that never changes. */
function OneOfList({
  is,
  options,
  ...props
}: {
  is: 'cameras' | 'sendVideo' | 'sendSound' | 'getVideo' | 'getSound' | 'tight';
  options: readonly (readonly [value: string, text: string])[];
  className?: string;
  'aria-label': string;
  onPick: (value: string) => void;
}) {
  return <Choose choice={{ value: useShown(is), options }} {...props} />;
}

/** What a setting says of itself right now, under its row. */
const Note = ({ hook, warn, text }: { hook: string; warn?: boolean; text: string }) => (
  <div className={warn ? 'wp-set-note wp-set-warn' : 'wp-set-note'} data-wp={hook} hidden={!text}>
    {text}
  </div>
);

// ---- Chat ----
function IdleBackground() {
  const idle = useShown('idle');
  return (
    <label className="wp-set-item wp-lay-alpha" data-wp="layalpharow" hidden={useShown('chatSits') !== 'float'}>
      <span className="wp-set-name">Background when idle</span>
      <PickInput
        type="range"
        min="10"
        max="95"
        step="5"
        data-wp="layalpha"
        aria-label="Floating chat background opacity when idle"
        value={idle}
        onStep={chat.idle}
        onPick={nothing}
      />
      <output data-wp="layalphaval">{idle}%</output>
    </label>
  );
}
const ChatPart = () => (
  <Part id="chat" name="Chat" icon="chat">
    <OneOf
      is="chatSits"
      hook="setchat"
      label="Where the chat sits"
      note="Drag the chat and call buttons across the screen to switch sides."
      choices={SITS}
      onPick={chat.sits}
    />
    <IdleBackground />
    <Tick
      is="toasts"
      hook="setfxtoast"
      label="Pop-ups for new messages"
      note="Over the video, while the chat is closed."
      onTick={chat.toasts}
    />
    <Tick is="stickers" hook="setfxstk" label="Stickers others send" note="Over the video." onTick={chat.stickers} />
    <OneOf
      is="hideAfter"
      hook="setdockhide"
      label="Hide the chat and call buttons"
      note="Once the mouse stops. Moving it brings them back."
      choices={[
        ['0', 'Never', false, 'Always show the chat and call buttons'],
        ['3', 'After 3 s', false, 'Hide 3 s after the mouse stops'],
        ['10', 'After 10 s', false, 'Hide 10 s after the mouse stops']
      ]}
      onPick={chat.hideAfter}
    />
  </Part>
);

// ---- Call: in one, its people first; then how its video sits, its quality and its photos ----
const CAMERA = [
  ['', 'Auto'],
  ['pin', 'Pin'],
  ['hide', 'Hide']
] as const;
/** The wheel over a volume moves it as well: settings.ts mountSettings. */
const InCall = memo(function InCall({ person: p }: { person: Person }) {
  const loud = p.volume + '%';
  return (
    <div className="wp-person" data-user={p.key}>
      <span className="wp-person-name">{p.name}</span>
      <PickInput
        type="range"
        min="0"
        max="200"
        step="1"
        aria-label={`Volume of ${p.name}`}
        title={`Volume ${loud} (only for you; past 100% boosts their voice)`}
        value={p.volume}
        onStep={v => call.volume(p.key, v)}
        onPick={nothing}
      />
      <span className="wp-person-pct">{loud}</span>
      <Press
        className="wp-cb wp-person-mute"
        data-wp-icon={p.muted ? 'volume_off' : 'volume_up'}
        title={p.muted ? 'Unmute (only for you)' : 'Mute (only for you)'}
        aria-label={`Mute ${p.name} (only for you)`}
        aria-pressed={p.muted}
        onClick={() => call.mute(p.key, !p.muted)}
      />
      <Choose
        className="wp-person-pick"
        aria-label={`Camera of ${p.name}`}
        title="Camera: Auto = rotates in when they talk; Pin = always shown; Hide = never shown (voice still plays)"
        choice={{ value: p.camera, options: CAMERA }}
        onPick={v => call.camera(p.key, v)}
      />
    </div>
  );
});
/** (Alone in the call there is nobody to list: no heading over nothing.) */
function People() {
  const people = useShown('people');
  return (
    <div data-wp="peoplesec" hidden={!people.length}>
      <h4>People</h4>
      <div data-wp="people">
        {people.map(p => (
          <InCall key={p.key} person={p} />
        ))}
      </div>
      <h4>Video</h4>
    </div>
  );
}

const CAMERAS = CAM_MAX.map(n => [String(n), n ? String(n) : 'All'] as const);
const VIDEO = Object.entries(VIDEO_LABELS);
const SOUND = Object.entries(AUDIO_LABELS);
const Quality = () => (
  <div className="wp-call-q" data-wp="callqpanel" hidden={!useShown('inCall')}>
    <h4>Quality</h4>
    <Setting label="You send">
      <span className="wp-set-two">
        <OneOfList
          is="sendVideo"
          data-wp="cap-up-v"
          aria-label="Video you send"
          options={VIDEO}
          onPick={v => call.limit('up', 'v', v)}
        />
        <OneOfList
          is="sendSound"
          data-wp="cap-up-a"
          aria-label="Sound you send"
          options={SOUND}
          onPick={v => call.limit('up', 'a', v)}
        />
      </span>
    </Setting>
    <Setting label="You receive, at most" note="1080p needs a pure call, or your own copy playing.">
      <span className="wp-set-two">
        <OneOfList
          is="getVideo"
          data-wp="cap-down-v"
          aria-label="The most video you receive"
          options={VIDEO}
          onPick={v => call.limit('down', 'v', v)}
        />
        <OneOfList
          is="getSound"
          data-wp="cap-down-a"
          aria-label="The most sound you receive"
          options={SOUND}
          onPick={v => call.limit('down', 'a', v)}
        />
      </span>
    </Setting>
    <Setting
      label="When the connection is tight"
      note="The other gives way: cameras lose quality, or the movie may pause."
    >
      <OneOfList
        is="tight"
        data-wp="prio"
        aria-label="When the connection is tight"
        options={[
          ['movie', 'Keep the movie smooth'],
          ['cams', 'Keep the cameras sharp']
        ]}
        onPick={call.tight}
      />
    </Setting>
  </div>
);
const PhotosNote = () => <Note hook="photonote" text={useShown('photosSay')} />;
const CallPart = () => (
  <Part id="call" name="Call" icon="call">
    <People />
    <Tick
      is="pure"
      hook="setpure"
      row="setpuresec"
      label="Pure call"
      note="The call fills the screen for everyone in it, and the movie pauses."
      hidden={!useShown('inCall')}
      onTick={call.pure}
    />
    <OneOf is="videoSits" hook="setvideo" label="Where the video sits" choices={SITS} onPick={call.videoSits} />
    <OneOf
      is="onScreen"
      hook="setview"
      label="Who is on screen"
      note="Speaker shows whoever is talking large."
      choices={[
        ['speaker', 'Speaker', false, 'Whoever is talking large, the others in a strip'],
        ['everyone', 'Everyone', false, 'A picture per person']
      ]}
      onPick={call.onScreen}
    />
    <Setting label="Cameras shown at once" note="With more than that, whoever talks comes in.">
      <OneOfList
        is="cameras"
        data-wp="setcammax"
        aria-label="Cameras shown at once"
        className="wp-set-short"
        options={CAMERAS}
        onPick={call.cameras}
      />
    </Setting>
    <Tick is="self" hook="layself" label="Show my own camera" onTick={call.self} />
    <Quality />
    <h4>Photos</h4>
    <Tick
      is="photos"
      hook="setphotos"
      label="Allow call photos"
      note="Full-quality photos from each other's cameras, once everyone in the call allows them. You see when someone takes yours."
      onTick={call.photos}
    />
    <PhotosNote />
  </Part>
);

// ---- Devices: what the call hears and sees you with, and plays through ----
const Device = ({ kind, hook, label }: { kind: DeviceKind; hook: string; label: string }) => (
  <Choose data-wp={hook} aria-label={label} choice={useShown(kind)} onPick={id => devices.pick(kind, id)} />
);
const Missing = ({
  is,
  hook,
  text
}: {
  is: 'micMissing' | 'camMissing' | 'spkMissing';
  hook: string;
  text: string;
}) => <Note hook={hook} warn text={useShown(is) ? text : ''} />;
function TestMic() {
  return (
    <Button className="wp-set-btn" data-wp="mictest" hidden={useShown('inCall')} onClick={devices.testMic}>
      {useShown('testing') ? 'Stop test' : 'Test mic'}
    </Button>
  );
}
const DevicesPart = () => (
  <Part id="devices" name="Devices" icon="mic">
    <Setting label="Microphone">
      <Device kind="mic" hook="devmic" label="Microphone" />
    </Setting>
    <Missing is="micMissing" hook="micnote" text="Chosen microphone not found — using the system default." />
    <Setting label="Microphone level">
      <span className="wp-set-two">
        {/* (mic.ts moves it, at every frame) */}
        <span className="wp-q-meter" title="Your microphone level">
          <i data-wp="callmeter" />
        </span>
        <TestMic />
      </span>
    </Setting>
    <Setting label="Camera">
      <Device kind="cam" hook="devcam" label="Camera" />
    </Setting>
    <Missing is="camMissing" hook="camnote" text="Chosen camera not found — using the system default." />
    <div data-wp="spksec" hidden={!useShown('canPickSpeaker')}>
      <Setting label="Speaker" note="For call voices only, not the movie.">
        <span className="wp-set-two">
          <Device kind="spk" hook="devspk" label="Speaker" />
          <Button className="wp-set-btn" data-wp="spktest" aria-label="Test the speaker" onClick={devices.testSpeaker}>
            Test
          </Button>
        </span>
      </Setting>
      <Missing is="spkMissing" hook="spknote" text="Chosen speaker not available — using the system default." />
    </div>
    <Note
      hook="devnote"
      text={useShown('named') ? '' : 'Device names appear once the microphone is allowed (Test mic, or join the call).'}
    />
    <h4>How your voice sounds</h4>
    <Tick
      is="isolation"
      hook="setvoiceiso"
      label="Voice isolation"
      note="Filters out background noise and keeps your mic quiet between words."
      onTick={devices.isolation}
    />
    <Note hook="voiceisonote" text={useShown('isolationSays')} />
    <Tick is="ns" hook="procns" label="Noise suppression" onTick={on => devices.processing('ns', on)} />
    <Tick
      is="ec"
      hook="procec"
      label="Echo cancellation"
      note="With headphones, your voice is cleaner with this off."
      onTick={on => devices.processing('ec', on)}
    />
    <Tick is="agc" hook="procagc" label="Automatic volume" onTick={on => devices.processing('agc', on)} />
  </Part>
);

export const OverlaySettings = () => (
  <>
    <ChatPart />
    <CallPart />
    <DevicesPart />
  </>
);
