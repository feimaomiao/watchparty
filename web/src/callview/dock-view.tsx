// The dock's buttons: chat, call, stickers, settings, and who is in the call without a camera. Its look is
// chat-overlay.css's (.wp-dock), and its box is chat-overlay.js's: that places, drags and hides it.
import { cn } from 'cn';
import { memo } from 'react';
import { Menu, MenuItem } from '../ui/menu.tsx';
import { useStore } from '../ui/use-store.ts';
import type { MoreChip } from './chips.ts';
import type { DockShown, Voice } from './dock-shown.ts';
import { dockStore, hearCall, join, pickChip, toggleCallMenu, toggleCam, toggleMic } from './dock.ts';
import { O } from './from-overlay.ts';
import { Press } from './press.tsx';
import { setPureCall } from './pure-call.ts';
import { openSettings } from './settings.ts';
import { popOut } from './video-tab.ts';
import { menuWords } from './words.ts';

const useShown = <K extends keyof DockShown>(key: K): DockShown[K] => useStore(dockStore, s => s[key]);

function Chat() {
  const open = useShown('chat'),
    unread = useShown('unread');
  return (
    <Press
      className={cn('wp-btn', open && 'wp-btn--open', unread && 'wp-btn--alert')}
      title="Watch Party chat"
      aria-label="Watch Party chat"
      aria-pressed={open}
      onClick={() => O.chatButtonClick()}
    >
      <span className="material-icons" aria-hidden="true">
        chat
      </span>
      <span>Chat</span>
      <span className="wp-badge" hidden={!unread}>
        {unread}
      </span>
    </Press>
  );
}

/** Call, or Join: with a voice or with a camera. */
function Call() {
  const call = useShown('call'),
    inCall = useShown('inCall'),
    title = useShown('callTitle'),
    words = menuWords(call === 'live');
  return (
    <Menu
      open={useShown('menu')}
      onOpen={toggleCallMenu}
      side={useShown('menuUp') ? 'top' : 'bottom'}
      offset={11}
      className="wp-callmenu min-w-47 bg-linear-to-b from-raised to-(--wp-bg-2) rounded-[10px]"
      data-wp="callmenu"
      trigger={
        <button
          type="button"
          className="wp-callbtn"
          data-wp="callbtn"
          data-wp-icon="call"
          data-state={call}
          title={title}
          aria-label={title}
          disabled={useShown('callOff')}
          hidden={call === 'hidden' || inCall}
        >
          {useShown('callText')}
        </button>
      }
    >
      <MenuItem
        data-wp="callbtnvoice"
        data-wp-icon="mic"
        className="rounded-[7px] leading-[normal]"
        onPick={() => join(false)}
      >
        {words.voice}
      </MenuItem>
      <MenuItem
        data-wp="callbtncam"
        data-wp-icon="videocam"
        className="rounded-[7px] leading-[normal]"
        onPick={() => join(true)}
      >
        {words.cam}
      </MenuItem>
    </Menu>
  );
}

function InCall() {
  const mic = useShown('mic'),
    cam = useShown('cam'),
    pure = useShown('pure'),
    tab = useShown('tab');
  return (
    <span className="wp-dk-incall" data-wp="dkcall" hidden={!useShown('inCall')}>
      <Press
        className="wp-cb"
        data-wp="callmic"
        data-wp-icon={mic ? 'mic' : 'mic_off'}
        title={mic ? 'Mute' : 'Unmute'}
        aria-label="Mute"
        aria-pressed={!mic}
        onClick={toggleMic}
      />
      <Press
        className={cn('wp-cb', cam && 'wp-cb--on')}
        data-wp="callcam"
        data-wp-icon={cam ? 'videocam' : 'videocam_off'}
        title={cam ? 'Turn camera off' : 'Turn camera on'}
        aria-label="Camera"
        aria-pressed={cam}
        onClick={toggleCam}
      />
      <Press
        className={cn('wp-cb', pure && 'wp-cb--on')}
        data-wp="callpure"
        data-wp-icon="crop_free"
        title={
          pure
            ? 'End pure call (for everyone)'
            : "Pure call for everyone: the call fills the screen (pauses what's playing)"
        }
        aria-label="Pure call"
        aria-pressed={pure}
        onClick={() => setPureCall(!O.layoutPrefs().pure)}
      />
      <Press
        className={cn('wp-cb', tab && 'wp-cb--on')}
        data-wp="callpop"
        data-wp-icon="open_in_new"
        title={tab ? 'Bring the video back to this tab' : 'Video in a new tab (drag it to another screen)'}
        aria-label="Video in a new tab"
        aria-pressed={tab}
        onClick={() => popOut()} // window.open: in the click
      />
      {/* (pressed: dock.ts hearLeave) */}
      <Press className="wp-cb wp-call-leave" data-wp="callleave">
        Leave
      </Press>
    </span>
  );
}

const VoiceChip = memo(function VoiceChip({ voice: v }: { voice: Voice }) {
  return (
    <span
      className={cn('wp-call-chip', v.speaking && 'wp-speaking', v.waiting && 'wp-call-chip--wait')}
      data-peer={v.key}
      data-wp-icon-after={v.muted ? 'mic_off' : undefined}
    >
      {v.name}
    </span>
  );
});
/** (Its icon is after the text: a chip's own ::before is its talking dot.) */
const CameraChip = memo(function CameraChip({ chip: c, open }: { chip: MoreChip; open: boolean }) {
  const all = c.who === undefined;
  return (
    <Press
      className={cn('wp-call-chip wp-more', all && 'wp-more-n', c.speaking && 'wp-speaking')}
      data-key={c.key}
      data-wp={all ? 'camsmore' : 'campick'}
      data-wp-icon-after={c.icon}
      title={c.title}
      aria-expanded={all ? open : undefined}
      onClick={() => pickChip(c)}
    >
      {c.text}
    </Press>
  );
});
function Chips() {
  const open = useShown('moreOpen');
  return (
    <span className="wp-call-chips" data-wp="callchips">
      {useShown('voices').map(v => (
        <VoiceChip key={v.key} voice={v} />
      ))}
      {useShown('more').map(c => (
        <CameraChip key={c.key} chip={c} open={open} />
      ))}
    </span>
  );
}

function Settings() {
  return (
    <Press
      className={cn('wp-cb wp-dk-set', useShown('settings') && 'wp-cb--on')}
      data-wp="settings"
      data-wp-icon="settings"
      title="Settings"
      aria-label="Settings"
      onClick={openSettings}
    />
  );
}

export function Dock() {
  const inCall = useShown('inCall'),
    call = useShown('call') !== 'hidden' || inCall; // (there is none until call.js is there)
  return (
    <>
      <span className="wp-dk-grip" aria-hidden="true" title="Drag to move" data-wp-icon="drag_indicator" />
      <Chat />
      <span className="wp-dk-sep" data-wp="sepcall" aria-hidden="true" hidden={!call} />
      <span className="wp-dk-seg" data-wp="callseg" hidden={!call}>
        <Call />
        <InCall />
      </span>
      <span className="wp-dk-sep" aria-hidden="true" />
      {/* (how it is while the tray is open, or a sticker has to wait, is overlay-stickers.js's: all of this is constant) */}
      <Press
        className="wp-cb wp-dk-stk"
        data-wp="stickbtn"
        data-wp-icon="emoji_emotions"
        title="Stickers: drag an emote onto the movie"
        aria-label="Stickers"
        aria-expanded={false}
        onClick={() => O.toggleTray()}
      />
      <Settings />
      <Chips />
      <Press
        className="wp-call-audio"
        data-wp="callaudio"
        data-wp-icon="volume_up"
        hidden={!useShown('blocked')}
        onClick={hearCall}
      >
        Enable call audio
      </Press>
      <span className="wp-call-note" data-wp="callnote">
        {useShown('saving') && 'Saving bandwidth for the movie'}
      </span>
    </>
  );
}
