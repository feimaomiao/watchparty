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
import { R } from '../page/core.ts';
import { epWhere } from '../shows.ts';
import { readUsers } from '../../shared/jellyfin.ts';
import { keepSignIn } from '../../shared/sign-in.ts';
import { libraryOf } from '../../shows/library.ts';
import { createAsk } from '../../ui/ask.ts';
import { mount } from '../../ui/page.tsx';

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
      if (!R.joined) R.renderMyGifs(gifs);
    }
  });
  const placer = createPlacer({ open: openPicture, send: profile.sendPicture, say: profile.say });

  async function accounts(): Promise<string[]> {
    const all = await R.jf('/Users').catch(() => R.jf('/Users/Public'));
    return (readUsers(all) ?? []).map(u => u.Name);
  }
  const guests = () => createGuests({ me: R.A?.name ?? '', accounts });
  const ask = createAsk();
  const room = createThisRoom({
    send: m => R.sendChange(m),
    guests,
    sure: ask.sure,
    async remove() {
      await api('DELETE', '/rooms/' + R.roomId);
      location.href = R.BASE + '/';
    }
  });
  function renderRoomSet(fresh = false) {
    if (R.roomId && (fresh || sheets.store.get().settings)) room.follow(R.roomMeta, R.me, R.gifSearch, fresh);
  }

  const onPhone = matchMedia('(max-width: 640px)');
  const sheets = createSheets({
    page: sheetsPage(core),
    address: pageAddress,
    phone: onPhone.matches,
    onOpen(first) {
      if (!first) profile.load();
      if (sheets.store.get().inRoom) renderRoomSet(true);
    }
  });
  sheets.store.subscribe(() => {
    if (!sheets.store.get().settings) ask.answer(false);
  });
  function showAdmin(on: boolean) {
    sheets.admin(on);
    sheets.changed();
  }
  function startSheets(inRoom: boolean) {
    profile.start(R.A?.name ?? '');
    onPhone.addEventListener('change', () => sheets.phone(onPhone.matches));
    document.addEventListener('keydown', e => {
      if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229) return;
      if (sheets.escape()) e.stopImmediatePropagation();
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
        R.startSettingsEmpty(id);
        for (const [key, value] of prefs) R.setPrefOf(id, key, value);
        location.href = R.BASE + '/room/' + id;
      }
    });
    let opener: HTMLElement | null = null;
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
          at={{ base: R.BASE, jellyfin: R.JF }}
          newRoom={button => {
            opener = button;
            sheets.nav(false);
            newRoom.open();
          }}
        />
        <NewRoomDialog room={newRoom} from={from} />
      </>
    );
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
        R.renderInfo();
        renderRoomSet();
      },
      isAdmin,
      roomsApi: api,
      sure: ask.sure
    },
    draw() {
      mount(
        el('wp-side'),
        <Side
          sheets={sheets}
          profile={profile}
          placer={placer}
          room={room}
          base={R.BASE}
          signOut={R.signOut}
          ask={ask}
        />
      );
    }
  };
}
