// The homepage (its rooms, New room), and the side panel and Settings, there and in a room. Its modules are in home/. Other
// parts and scripts have places in Settings, which are there once this has been drawn.
import { adminOf, apiOf } from '../../home/api.ts';
import { createNewRoom } from '../../home/create.ts';
import { createGuests } from '../../home/guests.ts';
import { Homepage } from '../../home/homepage.tsx';
import { NewRoomDialog } from '../../home/new-room.tsx';
import { openPicture } from '../../home/picture-file.ts';
import { createPlacer } from '../../home/picture.ts';
import { createProfile } from '../../home/profile.ts';
import { createLobby } from '../../home/rooms.ts';
import { pageAddress, sheetsPage } from '../../home/sheets-page.ts';
import { createSheets } from '../../home/sheets.ts';
import { Side } from '../../home/side.tsx';
import { createThisRoom } from '../../home/this-room.ts';
import type { Part, RoomCore, RoomHome, RoomState } from '../app.ts';
import { el, onClick } from '../dom.ts';
import { BASE, R } from '../page/core.ts';
import { epWhere } from '../shows.ts';
import { readUsers } from '../../shared/jellyfin.ts';
import { keepSignIn } from '../../shared/sign-in.ts';
import { libraryOf } from '../../shows/library.ts';
import { mount } from '../../ui/page.tsx';

/** `core`: R, as far as it goes without the parts. What is called later asks R. */
export function createHome(core: RoomState & RoomCore): Part<RoomHome> {
  const api = apiOf(core),
    isAdmin = adminOf(api);

  function signedOut() {
    keepSignIn(null);
    location.reload();
  }
  const profile = createProfile({
    api,
    signedOut,
    gotGifs(gifs) {
      if (!R.joined) R.renderMyGifs(gifs); // (in a room its socket says them, and says them first)
    }
  });
  const placer = createPlacer({ open: openPicture, send: profile.sendPicture, say: profile.say });

  /** Jellyfin's accounts: the full list needs an administrator's sign-in, else those its sign-in screen shows. */
  async function accounts(): Promise<string[]> {
    const all = await R.jf('/Users').catch(() => R.jf('/Users/Public'));
    return (readUsers(all) ?? []).map(u => u.Name);
  }
  const guests = () => createGuests({ me: R.A?.name ?? '', accounts });
  const room = createThisRoom({ send: m => R.sendChange(m), guests });
  function renderRoomSet(fresh = false) {
    if (R.roomId && (fresh || sheets.store.get().settings)) room.follow(R.roomMeta, R.me, R.gifSearch, fresh);
  }
  function removeRoom() {
    if (!confirm('Delete this room for everyone? Its chat, shows, GIFs and place go too.')) return;
    api('DELETE', '/rooms/' + R.roomId).then(
      () => {
        location.href = BASE + '/';
      },
      (e: unknown) => alert("Couldn't delete it: " + (e instanceof Error ? e.message : String(e)))
    );
  }

  const onPhone = matchMedia('(max-width: 640px)'); // (room.css)
  const sheets = createSheets({
    page: sheetsPage(core),
    address: pageAddress,
    phone: onPhone.matches,
    onOpen(first) {
      // (a room's chat, or another browser, may have changed the name and color since; the page's start has just asked)
      if (!first) profile.load();
      if (sheets.store.get().inRoom) renderRoomSet(true);
    }
  });
  /** The homepage hears it with every poll of the rooms; a room asks once. */
  function showAdmin(on: boolean) {
    sheets.admin(on);
    sheets.changed();
  }
  function startSheets(inRoom: boolean) {
    profile.start(R.A?.name ?? '');
    onPhone.addEventListener('change', () => sheets.phone(onPhone.matches));
    // (their own keys stop at them: this is Escape with the focus elsewhere, after a click on their text)
    document.addEventListener('keydown', e => {
      if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229) return;
      if (sheets.escape()) e.stopImmediatePropagation(); // (in a room, Escape would also leave the room's home)
    });
    addEventListener('popstate', sheets.moved);
    sheets.start(inRoom);
  }

  function startHome() {
    const home = el('wp-home');
    document.body.classList.add('wp-home-mode');
    home.dataset.view = 'rooms';
    home.hidden = false;

    const lobby = createLobby({
      api,
      jf: R.jf,
      user: () => R.A?.user,
      admin: showAdmin,
      paint: theme => R.showTheme(theme),
      signedOut
    });
    const newRoom = createNewRoom({
      api,
      guests,
      library: libraryOf(R),
      where: e => epWhere(e, R.TL, R.sNow()),
      rooms: () => lobby.store.get().rooms,
      preview: theme => R.previewTheme(theme),
      made(id, prefs) {
        R.freshRoom(id);
        for (const [key, value] of prefs) R.setPrefOf(id, key, value);
        location.href = BASE + '/room/' + id;
      },
      sorry: text => alert(text)
    });
    let opener: HTMLElement | null = null;
    // Where the focus goes back to: the invitation's button may have gone meanwhile, with the invitation.
    const from = {
      get current() {
        return opener?.isConnected ? opener : el('wp-newroom');
      }
    };
    newRoom.store.subscribe(() => {
      home.inert = !!newRoom.store.get().form;
    });
    mount(
      home,
      <>
        <Homepage
          title={R.appName}
          gone={new URLSearchParams(location.search).get('deleted')}
          sheets={sheets}
          lobby={lobby}
          profile={profile}
          at={{ base: BASE, jellyfin: R.JF }}
          newRoom={button => {
            opener = button;
            sheets.nav(false);
            newRoom.open();
          }}
        />
        <NewRoomDialog room={newRoom} from={from} />
      </>
    );
    // (back from the room it made, with this page as it was left)
    addEventListener('pageshow', e => {
      if (e.persisted) newRoom.close();
    });
    startSheets(false);
    lobby.start();
  }

  return {
    on: {
      startHome,
      startRoomNav() {
        onClick('wp-room-navbtn', () => sheets.nav());
        startSheets(true);
        void isAdmin().then(showAdmin);
      },
      openSettings: part => sheets.open(part),
      closeSettings: sheets.close,
      settingsSlot: () => el('wp-set-overlay'),
      settingsChanged: sheets.changed,
      renderRoomSet,
      renderRoomName() {
        const { name = '' } = R.roomMeta;
        el('wp-roomname').textContent = name;
        if (name) document.title = name + ' · ' + R.appName;
        R.renderInfo(); // (an empty room's lobby says its name)
        renderRoomSet(); // (Settings, if it is up: what someone else set)
      },
      isAdmin,
      roomsApi: api
    },
    draw() {
      mount(
        el('wp-side'),
        <Side
          sheets={sheets}
          profile={profile}
          placer={placer}
          room={room}
          base={BASE}
          signOut={R.signOut}
          removeRoom={removeRoom}
        />
      );
    }
  };
}
