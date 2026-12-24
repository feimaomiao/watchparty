// What a list of shows is made of (web/src/shows/), for New room and for Settings, Shows: the search, and the lists a
// show's episode is picked in. Run: node tests/web/test-shows-logic.js
'use strict';
const assert = require('assert');
const { mock } = require('node:test');
const { createEpisodePicker } = require('../../web/src/shows/episode-picker.ts');
const { libraryOf } = require('../../web/src/shows/library.ts');
const { createSearch } = require('../../web/src/shows/search.ts');
const { resultText, sizeText, wholeText } = require('../../web/src/shows/words.ts');

mock.timers.enable({ apis: ['setTimeout', 'Date'] });
const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
const eq = (name, got, want) => assert.deepStrictEqual(got, want, name);
/** An answer the test gives when it likes. */
const later = () => {
  const l = {};
  l.answer = new Promise((yes, no) => Object.assign(l, { yes, no }));
  return l;
};

(async () => {
  // ---- what is asked of Jellyfin ----
  {
    const asked = [],
      say = new Map();
    const library = libraryOf({
      A: { user: 'u1' },
      jf: path => {
        asked.push(path);
        return Promise.resolve([...say].find(([k]) => path.includes(k))?.[1] ?? {});
      },
      item: id => Promise.resolve({ Id: id, SeasonId: 's1-2' })
    });
    eq('nothing in the answer is nothing found', await library.find('a & b'), []);
    assert.match(asked.pop(), /userId=u1&searchTerm=a%20%26%20b&IncludeItemTypes=Series,Movie/);
    eq('no Next Up and no episode', await library.nextUp('s1'), null);
    eq('...both were asked for', asked.splice(0).length, 2);
    say.set('/Shows/s1/Episodes', { Items: [{ Id: 'e1' }] });
    eq('no Next Up: the first episode', await library.nextUp('s1'), 'e1');
    say.set('/Shows/NextUp', { Items: [{ Id: 'e5' }] });
    eq('the Next Up', await library.nextUp('s1'), 'e5');
    eq('an episode knows its season', await library.seasonOf('e5'), 's1-2');
  }

  // ---- the search ----
  {
    const asks = [];
    const search = createSearch({
      find: term => {
        const l = later();
        asks.push({ term, ...l });
        return l.answer;
      }
    });
    const now = () => {
      const { term, found, none } = search.store.get();
      return [term, found.map(x => x.Id).join(), none];
    };
    search.type('a');
    mock.timers.tick(1000);
    eq('one letter asks nothing', asks.length, 0);
    search.type('al');
    mock.timers.tick(200);
    search.type('alp ');
    mock.timers.tick(249);
    eq('not while somebody types', asks.length, 0);
    mock.timers.tick(1);
    eq('then once, for what is there', [asks.length, asks[0].term], [1, 'alp']);
    search.type('alph');
    mock.timers.tick(250);
    asks[1].yes([{ Id: 'new' }]);
    await settle();
    asks[0].yes([{ Id: 'old' }]);
    await settle();
    eq('a slow older answer never takes the place of a newer one', now(), ['alph', 'new', false]);
    search.type('alpha');
    mock.timers.tick(250);
    eq('what was found stays until the next answer', now(), ['alpha', 'new', false]);
    asks[2].no(new Error('down'));
    await settle();
    eq('...and when there is none', now(), ['alpha', 'new', false]);
    search.type('alphaz');
    mock.timers.tick(250);
    asks[3].yes([]);
    await settle();
    eq('nothing by that name', now(), ['alphaz', '', true]);
    search.type('beta');
    mock.timers.tick(250);
    search.clear();
    asks[4].yes([{ Id: 'late' }]);
    await settle();
    eq('one was picked: an answer that comes after is let go', now(), ['', '', false]);
    search.type('gamma');
    search.clear();
    mock.timers.tick(1000);
    eq('...and nothing more is asked', asks.length, 5);
  }

  // ---- a show's season and episode ----
  const episode = (id, n, Played) => ({ Id: id, Name: 'Part ' + n, IndexNumber: n, UserData: { Played } });
  const SEASONS = [{ Id: 's1', Name: 'Season 1' }, { Id: 's2', IndexNumber: 2 }, { Id: 's3' }];
  const EPISODES = {
    s1: [episode('1-1', 1, true), episode('1-2', 2, true)],
    s2: [episode('2-1', 1, true), episode('2-2', 2, false), episode('2-3', 3, false)],
    s3: []
  };
  function made(o = {}) {
    const t = { picks: [], asked: [], takes: true, down: false };
    const say = what => {
      t.asked.push(what);
      return t.down ? Promise.reject(new Error('down')) : (t.slow?.answer ?? Promise.resolve());
    };
    t.picker = createEpisodePicker({
      series: 'show',
      library: {
        seasons: () => say('seasons').then(() => SEASONS),
        episodes: (_, season) => say(season).then(() => EPISODES[season]),
        seasonOf: id => Promise.resolve('s' + id[0])
      },
      where: e => (e.Id === '2-2' ? ' · at 1:00' : ''),
      onPick: id => {
        t.picks.push(id);
        return t.takes;
      },
      ...o
    });
    t.now = () => {
      const { season, episodes, episode } = t.picker.store.get();
      return [season, episodes?.length ?? null, episode];
    };
    return t;
  }
  {
    const t = made();
    eq('empty until it is asked for', [t.now(), t.asked], [['', null, ''], []]);
    t.picker.follow('2-2');
    await settle();
    eq("the show's episode, in its season", [t.now(), t.picks], [['s2', 3, '2-2'], []]);
    eq(
      'each says its number, name, whether it was watched and where it was left',
      t.picker.store.get().episodes.map(e => e.text),
      ['E1 Part 1 ✓', 'E2 Part 2 · at 1:00', 'E3 Part 3']
    );
    eq(
      'the seasons, one without a name too',
      t.picker.store.get().seasons.map(s => s.text),
      ['Season 1', 'Season 2', 'Season ?']
    );
    t.asked.length = 0;
    t.picker.follow('2-2');
    await settle();
    eq('nothing new: nothing asked', t.asked, []);
    t.picker.follow('2-2', true);
    await settle();
    eq('what they say may be old: the episodes again, not the seasons', t.asked, ['s2']);

    // in use
    t.picker.held(true);
    t.picker.follow('1-2');
    await settle();
    eq('lists in use stay as they are', t.now(), ['s2', 3, '2-2']);
    t.picker.held(false);
    await settle();
    eq('...and follow once they are left', t.now(), ['s1', 2, '1-2']);
    t.asked.length = 0;
    t.picker.held(true);
    t.picker.held(false);
    await settle();
    eq('left with nothing new: nothing asked', t.asked, []);

    // picked
    t.picker.pickEpisode('1-1');
    eq('an episode picked: said once, and shown', [t.picks.splice(0), t.now()], [['1-1'], ['s1', 2, '1-1']]);
    t.picker.pickSeason('s2');
    eq('a season picked: its episodes are on their way', t.now(), ['s2', null, '']);
    t.picker.follow('1-1'); // (the redraw every 2 s, before the answer)
    await settle();
    eq('...then its first one not watched yet', [t.picks.splice(0), t.now()], [['2-2'], ['s2', 3, '2-2']]);
    t.picker.follow('2-2');
    t.picker.pickSeason('s1');
    await settle();
    eq('...all of it watched: its first', t.picks.splice(0), ['1-1']);
    t.picker.follow('1-1');
    t.takes = false;
    t.picker.pickSeason('s3');
    await settle();
    eq('a season with none', [t.picks.splice(0), t.now()], [[null], ['s3', 0, '']]);
    t.picker.follow('1-1');
    await settle();
    eq('...which can not be done: back to what the show has', t.now(), ['s1', 2, '1-1']);
    t.picker.held(true);
    t.picker.pickEpisode('1-2');
    t.picker.follow('1-1');
    await settle();
    eq('one that could not be sent stays while the list is in use', t.now(), ['s1', 2, '1-2']);
    t.picker.held(false);
    await settle();
    eq('...and goes back once it is left', t.now(), ['s1', 2, '1-1']);
    t.picks.length = 0;
    t.takes = true;
    t.picker.held(true);
    t.picker.follow('2-3'); // (the room's: the lists are behind)
    t.picker.pickSeason('s1');
    t.picker.follow('2-3');
    await settle();
    eq('a season picked in lists that are behind', [t.picks.splice(0), t.now()], [['1-1'], ['s1', 2, '1-1']]);
    t.picker.held(false);
    t.picker.follow('2-2');
    t.picker.held(true); // (before the answer)
    await settle();
    eq('lists taken into use while Jellyfin is asked stay as they are', t.now(), ['s1', 2, '1-1']);
  }
  {
    const t = made();
    t.picker.follow(null);
    await settle();
    eq('a show at no episode: the first season, none chosen', [t.now(), t.picks], [['s1', 2, ''], []]);
    const n = made({ first: true });
    n.picker.follow(null);
    await settle();
    eq('...or its first one not watched yet, where that is asked for', [n.now(), n.picks], [['s1', 2, '1-1'], ['1-1']]);
  }
  {
    const t = made();
    t.down = true;
    t.picker.follow('2-2');
    await settle();
    for (let i = 0; i < 10; i++) {
      mock.timers.tick(2000);
      t.picker.follow('2-2');
    }
    await settle();
    eq('Jellyfin fails: not asked again at every redraw', t.asked, ['seasons']);
    t.down = false;
    mock.timers.tick(10000);
    t.picker.follow('2-2');
    await settle();
    eq('...but after a while', t.now(), ['s2', 3, '2-2']);
    t.slow = later();
    t.picker.follow('1-1');
    await settle();
    const { yes } = t.slow;
    t.slow = undefined;
    t.picker.follow('2-3');
    await settle();
    yes();
    await settle();
    eq('a slow older answer never takes the place of a newer one', t.now(), ['s2', 3, '2-3']);
  }

  // ---- words ----
  eq('sizes', [0, null, 5e6, 2147483648].map(sizeText), ['0 MB', '0 MB', '5 MB', '2.0 GB']);
  eq('all of a movie', [null, {}, { RunTimeTicks: 36e9 }].map(wholeText), [
    'Whole movie',
    'Whole movie',
    'Whole movie (up to ~2.3 GB)'
  ]);
  eq(
    'a result says its year, and what is a movie',
    [
      { Name: 'Alpha', Type: 'Series' },
      { Name: 'Gamma', Type: 'Movie', ProductionYear: 2019 }
    ].map(resultText),
    ['Alpha', 'Gamma  (2019) — movie']
  );
  console.log('all shows tests passed');
})().catch(e => {
  console.error(e);
  process.exit(1);
});
