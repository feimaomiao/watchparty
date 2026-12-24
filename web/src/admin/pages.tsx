// The seven pages of settings, in the order Jellyfin's dashboard has them: the server, what it plays, then the parts.
import type { ReactNode } from 'react';
import { Field, FieldLabel } from '../ui/field.tsx';
import { Icon } from '../ui/icon.tsx';
import { Input } from '../ui/input.tsx';
import { Tooltip } from '../ui/tooltip.tsx';
import {
  CheckField,
  Desc,
  Heading,
  Lede,
  LinesField,
  Notice,
  PlainButton,
  Said,
  Save,
  SecretField,
  Sheet,
  TextField,
  useAdmin,
  useAdminState
} from './parts.tsx';
import { words, type Page } from './settings.ts';

const Out = ({ href, children }: { href: string; children: ReactNode }) => (
  <a href={href} target="_blank" rel="noopener">
    {children}
  </a>
);

const General = ({ shown }: { shown: Page }) => (
  <Sheet page="general" shown={shown} title="General">
    <TextField
      id="instanceName"
      label="Server name"
      maxLength={64}
      desc="The title of the home page and of the chat."
    />
    <Save />
  </Sheet>
);

function Jellyfin({ shown }: { shown: Page }) {
  const admin = useAdmin(),
    status = useAdminState(s => s.status.jellyfin),
    asked = useAdminState(s => s.jellyfin),
    on = useAdminState(s => s.saved.jellyfinAuth);
  return (
    <Sheet page="jellyfin" shown={shown} title="Jellyfin">
      <Notice id="jfStatus">{status}</Notice>
      <TextField
        id="jellyfinPublicUrl"
        spellCheck={false}
        label="Jellyfin address"
        kind="url"
        placeholder="https://jellyfin.example.ts.net"
        desc="The address viewers open Jellyfin at from their own devices, such as its tailnet name or public domain: a room signs them in with Quick Connect there and plays straight from it. So not an address only this machine knows, like host.docker.internal or 127.0.0.1. Party rooms and the home page are off while this is empty."
        after={<Said id="jfCheck" line={asked} className="empty:hidden" />}
      />
      <details className="mb-[1.8em]" open={!!admin.first.jellyfinServerUrl}>
        <summary className="mb-[1em] cursor-pointer text-dim">Address this server uses</summary>
        <TextField
          id="jellyfinServerUrl"
          spellCheck={false}
          label="Address this server uses"
          kind="url"
          placeholder="Found by itself"
          desc="Where this server itself, not the viewers, asks Jellyfin: to check who signs in and to fetch what rooms need. Empty, it uses the Jellyfin address above when it can reach it, else finds the same Jellyfin on the Docker host (host.docker.internal:8096) or on this machine (127.0.0.1:8096); the note at the top says which. Set it only when it finds none, such as Jellyfin on another machine or port: then it is the only address tried."
        />
      </details>
      <Heading>Sign-in</Heading>
      <CheckField
        id="jellyfinAuth"
        label="Sign in with Jellyfin"
        disabled={on}
        desc={
          <>
            Everyone is who their Jellyfin sign-in says, and this page is for Jellyfin's administrators. Off: anyone who
            reaches this server says who they are, and this page takes the admin password below instead. Only for a
            server that can't ask Jellyfin, so it is turned off in config.json on the server (
            <code>"jellyfinAuth": false</code>), never here; here it can only be turned back on.
          </>
        }
      />
      <SecretField
        id="adminPassword"
        label="Admin password"
        fresh
        desc="The way into this page while Jellyfin sign-in is off; not used while it's on."
      />
      <Save />
    </Sheet>
  );
}

const Rooms = ({ shown }: { shown: Page }) => (
  <Sheet page="rooms" shown={shown} title="Party rooms">
    <Lede>
      Rooms play from the Jellyfin address set under <a href="#jellyfin">Jellyfin</a>.
    </Lede>
    <TextField
      id="roomGraceMin"
      label="Keep an empty room for (minutes)"
      kind="number"
      min={2}
      max={10080}
      desc="A room's chat and its place in the movie stay this long after the last viewer leaves. A link opened later starts fresh, from Jellyfin's resume position."
    />
    <Heading>Downloads</Heading>
    <CheckField
      id="partyCopies"
      label="Allow party copies"
      desc="In a party room, a viewer's browser downloads what the room will watch ahead and plays its own copy instead of streaming. Desktop Chrome or Edge over HTTPS; each viewer needs Jellyfin's download permission."
      more="Most movies are converted for the browser (picture copied, sound to AAC). While a viewer downloads a conversion, Jellyfin holds a full-size temporary copy on this server (50–80 GB for a 4K movie), so one conversion runs at a time; that copy is deleted when the download ends."
    />
    <TextField
      id="copyCacheGb"
      label="Copy cache (GB)"
      kind="number"
      min={0}
      max={100000}
      step="any"
      desc="Converted copies are kept here (the copies folder beside the settings) so a movie is converted once for everyone; the least recently read goes first. 0: nothing is kept, and each viewer's browser has Jellyfin convert its own."
    />
    <TextField
      id="copyCacheDays"
      label="Delete a cached copy unread for (days)"
      kind="number"
      min={0}
      max={3650}
      step="any"
      desc="0: only the size above limits it."
    />
    <Save />
  </Sheet>
);

function Chat({ shown }: { shown: Page }) {
  const admin = useAdmin(),
    reactions = useAdminState(s => s.draft.reactionSet),
    status = useAdminState(s => s.status.emotes),
    refreshing = useAdminState(s => s.refreshing),
    refreshed = useAdminState(s => s.refreshed);
  return (
    <Sheet page="chat" shown={shown} title="Chat">
      <TextField
        id="reactionSet"
        label="Reactions"
        desc="The emoji offered under each message, separated by spaces: 1 to 24."
        between={
          <div id="preview" aria-hidden="true" className="mt-[.3em] min-h-[1.4em] text-[22px] tracking-[4px]">
            {words(reactions).join(' ')}
          </div>
        }
      />
      <TextField
        id="historySize"
        label="Messages kept per room"
        kind="number"
        min={1}
        max={500}
        desc="What someone joining later sees of the chat so far: 1 to 500."
      />
      <Heading>7TV emotes</Heading>
      <CheckField
        id="sevenEnabled"
        label="Enable 7TV emotes"
        desc="Off: no 7TV emotes anywhere, rooms' own sets included."
      />
      <LinesField
        id="sevenSetIds"
        label="Default emote sets"
        rows={4}
        placeholder="global"
        desc={
          <>
            One set ID per line, up to 20. The top line wins when two sets share an emote's name; <code>global</code> is
            7TV's built-in set. Every party room that hasn't picked its own in Settings uses these.
          </>
        }
      />
      <TextField
        id="emotePollMin"
        label="Check 7TV every (minutes)"
        kind="number"
        min={1}
        max={1440}
        desc="How often the sets are asked again for emotes added or removed (Refresh emotes below asks now)."
      />
      <Heading>GIF search</Heading>
      <SecretField
        id="klipyKey"
        label="KLIPY app key"
        desc={
          <>
            Everyone who can join a room can read this key. Use one made only for this server. With it, the people in a
            room can search <Out href="https://klipy.com">KLIPY</Out> for GIFs: their own browsers ask KLIPY and load
            the GIFs from it, never this server. Empty, or with Jellyfin sign-in off: no search.
          </>
        }
      />
      <Save />
      <Heading>Emotes loaded now</Heading>
      <p id="emoteStatus" className="mt-0 mb-[.8em] text-dim">
        {status}
      </p>
      <Tooltip side="top" text="Ask 7TV now instead of waiting for the next check">
        <PlainButton id="refreshEmotes" disabled={refreshing} onClick={() => void admin.refreshEmotes()}>
          <Icon name="refresh" className="text-[20px]" />
          Refresh emotes
        </PlainButton>
      </Tooltip>
      <Said id="refreshMsg" line={refreshed} />
    </Sheet>
  );
}

function Calls({ shown }: { shown: Page }) {
  const status = useAdminState(s => s.status.calls);
  return (
    <Sheet page="calls" shown={shown} title="Calls">
      <Notice id="iceStatus">{status}</Notice>
      <LinesField
        id="callStun"
        label="STUN servers"
        rows={2}
        placeholder="stun:stun.cloudflare.com:3478"
        desc="One per line, up to 4. Calls go browser to browser; this server only introduces the callers. A STUN server tells each caller's browser its public address, so two people behind home routers can connect; it carries no sound or picture. With none, calls connect on a tailnet or a LAN only, and nothing outside is contacted."
      />
      <CheckField
        id="relayProbe"
        label="Measure a relay through this server during calls"
        desc={
          <>
            Each caller's page also sends voice-sized test packets through this server (about 64 kbps each way) and
            reports how late they come back, beside the call's own numbers: the Relay probe column on the Dashboard,{' '}
            <code>relay*</code> in telemetry. It carries no call.
          </>
        }
      />
      <Heading>Relay (TURN)</Heading>
      <Lede>
        Optional, and most setups need none: for the networks where two browsers can't reach each other even with STUN
        (some office, campus and phone networks), a TURN server carries the call between them. Handed to signed-in
        callers only. Either a Cloudflare Realtime TURN key, or a TURN server of your own (coturn).
      </Lede>
      <TextField
        id="turnKeyId"
        spellCheck={false}
        label="Cloudflare TURN key ID"
        desc="From Cloudflare's dashboard: Realtime → TURN Server. With its API token below, it wins over a server of your own."
      />
      <SecretField id="turnKeyToken" label="Cloudflare TURN API token" />
      <LinesField
        id="turnUrls"
        label="Your own TURN server"
        rows={2}
        placeholder="turn:turn.example.com:3478"
        desc="Its turn: and turns: addresses, one per line (stun: ones too, if it has them)."
      />
      <SecretField
        id="turnSecret"
        label="Its shared secret"
        desc={
          <>
            coturn's <code>static-auth-secret</code>: each caller gets credentials made from it.
          </>
        }
      />
      <TextField id="turnTtlS" label="A credential lasts (seconds)" kind="number" min={600} max={604800} />
      <CheckField
        id="turnForce"
        label="Always use the relay"
        desc="Every call goes through the relay above, never browser to browser, so callers never learn each other's addresses. It adds the trip to the relay and back, and all of every call's video crosses the relay's link. Only while a relay is handed out: without one, calls connect directly. A call already going keeps its path until its people leave and join again."
      />
      <Save />
    </Sheet>
  );
}

const Notifications = ({ shown }: { shown: Page }) => (
  <Sheet page="notify" shown={shown} title="Notifications">
    <Lede>
      A message to an <Out href="https://ntfy.sh">ntfy</Out> server for each party copy this server converts (started,
      ready, stopped, failed, or its tab went quiet), so whoever runs it sees them without reading logs.
    </Lede>
    <TextField
      id="ntfyUrl"
      spellCheck={false}
      label="ntfy server"
      kind="url"
      placeholder="https://ntfy.sh"
      desc="Its base address, as this server reaches it (e.g. http://host.docker.internal:2586 for one on the Docker host). Empty: no notifications."
    />
    <TextField id="ntfyTopic" spellCheck={false} label="Topic" />
    <SecretField
      id="ntfyToken"
      label="Access token"
      desc="One allowed to publish to that topic, if the server asks for one."
    />
    <Save />
  </Sheet>
);

const Advanced = ({ shown }: { shown: Page }) => (
  <Sheet page="advanced" shown={shown} title="Advanced">
    <TextField
      id="clientIpHeader"
      spellCheck={false}
      label="Viewer address header"
      desc="The header the proxy in front of this server puts each viewer's address in (its last entry is taken), for the logs and the sign-in lock: X-Forwarded-For behind Tailscale Serve and most proxies, CF-Connecting-IP behind a Cloudflare Tunnel."
    />
    <Field className="mb-[1.8em]">
      <FieldLabel htmlFor="ffmpeg" className="mb-[.25em]">
        ffmpeg
      </FieldLabel>
      <Input
        id="ffmpeg"
        readOnly
        value={useAdmin().first.ffmpeg}
        placeholder="None"
        aria-describedby="ffmpegDesc"
        className="rounded-[.2em] border-2 border-field px-[.25em] py-[.4em] text-[110%]"
      />
      <Desc id="ffmpegDesc">
        For the subtitle timing check in party rooms (the Docker image has it). A program this server runs, so not set
        from this page: <code>"ffmpeg"</code> in config.json on the server (a command name or a path; empty: no check),
        read when the server starts.
      </Desc>
    </Field>
    <Save />
  </Sheet>
);

export const Sheets = ({ shown }: { shown: Page }) => (
  <>
    <General shown={shown} />
    <Jellyfin shown={shown} />
    <Rooms shown={shown} />
    <Chat shown={shown} />
    <Calls shown={shown} />
    <Notifications shown={shown} />
    <Advanced shown={shown} />
  </>
);
