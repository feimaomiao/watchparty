/* GIFs people add: the room's (Settings, This room) and the viewer's own (Settings, You: on the homepage
 * too). The one form that adds one (the chat's picker shows it too, through window.__wpHost.gifForm) and the
 * one list, for either set. The lists come from the room's socket (room.js: `joined`, `gifs`, `my-gifs`), and
 * on the homepage, which has none, from GET /profile (room-home.js) and the answers here. Drawing them in the
 * chat and over the movie is chat-overlay.js's.
 * A part of room.js (its header says what the page does): room.html loads it after room-home.js, and they
 * share window.__wpRoomApp (R). ES5 only. */
(function () {
  'use strict';
  const GIF_MAX = 8 * 1024 * 1024; // watchparty/chat/gifs.py GIF_MAX (the server judges; this saves the sending)

  // A name to start from, out of the file's: its extension off, and what a name can't have as _
  function gifName(file) {
    const n = String(file || '')
      .replace(/\.[^.]*$/, '')
      .replace(/[^A-Za-z0-9_-]+/g, '_')
      .replace(/^_+/, '')
      .slice(0, 32)
      .replace(/_+$/, '');
    return n.length > 1 ? n : '';
  }
  // Whoever added it may remove it, and whoever made the room (the server decides: roomgifs.py remove)
  function mayRemove(gif, me, meta) {
    return !!me && (gif.by === me || (meta || {}).by === me);
  }

  if (typeof module !== 'undefined' && module.exports)
    module.exports = { gifName: gifName, mayRemove: mayRemove, GIF_MAX: GIF_MAX };
  if (typeof window === 'undefined') return; // node import stops here

  const R = window.__wpRoomApp,
    $ = R.$;
  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text) e.textContent = text;
    if (tag === 'button') e.type = 'button';
    return e;
  }
  // The two sets: where each is kept (api: its routes; files: its pictures) and what is said of it.
  const ROOM = {
      box: 'wp-roomgifs',
      head: 'GIFs',
      help: 'Anyone here can post it by its name, or stick it on the movie.',
      formName: 'Add a GIF to this room',
      files: '/gifs/',
      api: function () {
        return '/rooms/' + R.roomId + '/gifs';
      },
      under: function (g) {
        return 'added by ' + (g.by === R.me ? 'you' : g.by);
      },
      sure: function (g) {
        return 'Remove the GIF ' + g.name + ' for everyone here?';
      },
      may: function (g) {
        return mayRemove(g, R.me, R.roomMeta);
      }
    },
    MINE = {
      box: 'wp-mygifs',
      head: 'Your GIFs',
      help: 'Only you can post it or stick it on the movie, in any room.',
      formName: 'Add a GIF of your own',
      files: '/profile-gifs/',
      api: function () {
        return '/profile/gifs';
      },
      under: function () {
        return '';
      },
      sure: function (g) {
        return 'Remove your GIF ' + g.name + '? Where you posted it, only its name stays.';
      },
      may: function () {
        return true;
      }
    };
  // Why the server didn't do it, as a sentence: its own (roomgifs.py says_why), if it is one
  function whyNot(e) {
    if (e && e.code === 'auth') return Promise.resolve('You are signed out. Reload the page to sign in again.');
    if (!e || !e.res) return Promise.resolve("Can't reach the server. Try again in a moment.");
    const plain = /^text\/plain/.test(e.res.headers.get('Content-Type') || '');
    return (plain ? e.res.text() : Promise.resolve('')).then(function (t) {
      // (a proxy in between answers a big file with a page of its own)
      return t || "The server couldn't do that (" + e.res.status + ').';
    });
  }

  // The form, into `box`, for `set`: a file, what it looks like, its name. done(gif) once it's saved, done(null)
  // when it's given up; whoever asked for it takes it away. Not a <form>: the chat's picker is inside one.
  function gifForm(box, set, done) {
    const f = el('div', 'wp-gifform'),
      file = el('input'),
      pic = el('button', 'wp-gifform-pic', 'Choose a file'),
      name = el('input', 'wp-gifform-name'),
      note = el('div', 'wp-gifform-note'),
      save = el('button', 'wp-primary', 'Save'),
      no = el('button', '', 'Cancel'),
      row = el('div', 'wp-gifform-row');
    let picked = null, // the file to send
      url = '', // its preview's
      typed = false; // the name is the viewer's own: another file leaves it
    f.setAttribute('role', 'group');
    f.setAttribute('aria-label', set.formName);
    file.type = 'file';
    file.accept = '.gif,.webp,image/gif,image/webp';
    file.hidden = true;
    file.setAttribute('aria-label', 'A GIF or WebP file from this device');
    pic.setAttribute('data-wp-icon', 'add_photo_alternate');
    name.type = 'text';
    name.maxLength = 32;
    name.placeholder = 'Name';
    name.spellcheck = false;
    name.autocomplete = 'off';
    name.setAttribute('aria-label', 'Its name: letters, digits, _ or -');
    note.setAttribute('role', 'alert');
    row.appendChild(save);
    row.appendChild(no);
    [file, pic, name, note, row].forEach(function (x) {
      f.appendChild(x);
    });
    function able() {
      save.disabled = !picked || !name.value.trim();
    }
    function show(text) {
      note.textContent = text;
      able();
    }
    function drop() {
      if (url) URL.revokeObjectURL(url);
      url = '';
      picked = null;
      pic.textContent = 'Choose a file';
      pic.setAttribute('data-wp-icon', 'add_photo_alternate');
    }
    function pick(got) {
      drop();
      if (got.size > GIF_MAX) return show('That file is over 8 MB.');
      picked = got;
      url = URL.createObjectURL(got);
      const img = el('img');
      img.alt = 'The file you chose. Click to choose another.';
      img.onerror = function () {
        if (picked !== got) return;
        drop();
        show('That file is not a GIF or a WebP picture.');
      };
      img.src = url;
      pic.textContent = '';
      pic.removeAttribute('data-wp-icon');
      pic.appendChild(img);
      if (!typed) name.value = gifName(got.name);
      show('');
      name.focus();
      name.select();
    }
    function close(gif) {
      drop();
      done(gif);
    }
    function send() {
      if (save.disabled) return;
      save.disabled = pic.disabled = name.disabled = true;
      note.textContent = '';
      save.textContent = 'Saving…';
      R.roomsApi('POST', set.api() + '?name=' + encodeURIComponent(name.value.trim()), picked).then(
        close,
        function (e) {
          return whyNot(e).then(function (text) {
            save.textContent = 'Save';
            pic.disabled = name.disabled = false;
            show(text);
            name.focus();
          });
        }
      );
    }
    pic.addEventListener('click', function () {
      file.click();
    });
    file.addEventListener('change', function () {
      if (file.files[0]) pick(file.files[0]);
      file.value = ''; // (the same file again is a change too)
    });
    name.addEventListener('input', function () {
      typed = !!name.value;
      able();
    });
    f.addEventListener('keydown', function (e) {
      if (e.isComposing || e.keyCode === 229) return; // the IME's own Enter / Escape
      if (e.key === 'Escape' && !name.disabled) {
        e.preventDefault(); // (Settings stays up)
        close(null);
      } else if (e.key === 'Enter' && e.target === name) {
        e.preventDefault();
        send();
      }
    });
    save.addEventListener('click', send);
    no.addEventListener('click', function () {
      close(null);
    });
    able();
    box.textContent = '';
    box.appendChild(f);
    pic.focus();
    file.click(); // (the file is what comes first)
  }

  // ---- Settings: a set's GIFs, and adding one ----
  // -> draw(list): the list as it is now; with none, as it was (who may remove one can change on its own).
  // Rows are kept as the list changes, and the form is never drawn again: either may be in use.
  function gifList(set) {
    const box = $(set.box),
      list = el('div'),
      note = el('div', 'wp-set-note wp-set-warn'),
      add = el('div', 'wp-set-item'),
      say = el('span', 'wp-set-name', 'Add a GIF'),
      open = el('button', 'wp-set-btn', 'Choose a file…'),
      form = el('div');
    let gifs = [],
      drawn = []; // [{id, el, x: its Remove button}]
    say.appendChild(el('small', '', set.help));
    add.appendChild(say);
    add.appendChild(open);
    [el('h4', '', set.head), list, note, add, form].forEach(function (x) {
      box.appendChild(x);
    });
    open.addEventListener('click', function () {
      add.hidden = true;
      gifForm(form, set, function (gif) {
        form.textContent = '';
        add.hidden = false;
        open.focus();
        if (gif) draw(without(gif.id).concat(gif));
      });
    });
    // (an answer is drawn at once: the socket, where there is one, says the same)
    function without(id) {
      return gifs.filter(function (g) {
        return g.id !== id;
      });
    }
    function mkRow(g) {
      const row = el('div', 'wp-set-item wp-gif-row'),
        img = el('img'),
        name = el('span', 'wp-set-name', g.name),
        under = set.under(g),
        x = el('button', 'wp-set-btn', 'Remove');
      img.alt = '';
      img.loading = 'lazy';
      img.src = R.BASE + set.files + g.id + '.' + g.ext;
      if (under) name.appendChild(el('small', '', under));
      x.setAttribute('aria-label', 'Remove ' + g.name);
      x.addEventListener('click', function () {
        if (!window.confirm(set.sure(g))) return;
        x.disabled = true;
        note.textContent = '';
        R.roomsApi('DELETE', set.api() + '/' + g.id).then(
          function () {
            draw(without(g.id));
          },
          function (e) {
            return whyNot(e).then(function (text) {
              x.disabled = false;
              note.textContent = text;
            });
          }
        );
      });
      row.appendChild(img);
      row.appendChild(name);
      row.appendChild(x);
      return { id: g.id, el: row, x: x };
    }
    function draw(now) {
      if (now) gifs = now;
      drawn = drawn.filter(function (d) {
        const still = gifs.some(function (g) {
          return g.id === d.id;
        });
        if (!still) list.removeChild(d.el);
        return still;
      });
      drawn = gifs.map(function (g, i) {
        const d =
          drawn.filter(function (x) {
            return x.id === g.id;
          })[0] || mkRow(g);
        if (list.children[i] !== d.el) list.insertBefore(d.el, list.children[i] || null);
        d.x.hidden = !set.may(g);
        return d;
      });
    }
    return draw;
  }

  R.renderGifs = gifList(ROOM);
  R.renderMyGifs = gifList(MINE);
  R.gifForm = function (box, mine, done) {
    gifForm(box, mine ? MINE : ROOM, done);
  };
  R.ready('gifs');
})();
