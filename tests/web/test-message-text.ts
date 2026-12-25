// What a message's text is drawn as (web/src/overlay/message-text.tsx), as HTML: no page. Run:
// node tests/web/test-message-text.ts
import assert from 'node:assert';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import type { EmoteMap } from '../../web/src/overlay/app.ts';
import { tokenizeEmotes } from '../../web/src/overlay/emotes.ts';
import { gifTokens } from '../../web/src/overlay/gifs.ts';
import type { Attached } from '../../web/src/shared/protocol.gen.ts';

// (Node takes the types out of a .ts, and not of a .tsx)
registerHooks({
  load(url, context, next) {
    if (!url.endsWith('.tsx')) return next(url, context);
    const { outputText } = ts.transpileModule(fs.readFileSync(new URL(url), 'utf8'), {
      fileName: fileURLToPath(url),
      compilerOptions: {
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
        inlineSourceMap: true // (what --coverage finds the lines by)
      }
    });
    return { format: 'module', source: outputText, shortCircuit: true };
  }
});
const { MessageText } = await import('../../web/src/overlay/message-text.tsx');
type Props = Parameters<typeof MessageText>[0];

const complaints: string[] = [];
console.error = (...what: unknown[]) => complaints.push(what.join(' ')); // (React's: a key that is missing, a wrong attribute)
// (a server's React names the pictures first, to have them fetched early)
const html = (props: Props) =>
  renderToStaticMarkup(createElement(MessageText, props)).replace(/<link rel="preload"[^>]*>/g, '');

const EMOTES: EmoteMap = {
  KEKW: { url: 'k.webp', srcset: 'k.webp 1x, k2.webp 2x', zw: false },
  Rain: { url: 'r.webp', zw: true },
  cat: { url: '/gifs/c.gif', gif: true, w: 320, h: 240 }
};
const said = (text: string, more?: Omit<Props, 'tokens'>) => html({ tokens: tokenizeEmotes(text, EMOTES), ...more });
const KEKW = '<img class="wp-emote" alt=":KEKW:" title="KEKW" srcSet="k.webp 1x, k2.webp 2x" src="k.webp"/>';
const cat = (more: string) =>
  `<img class="wp-emote wp-gif" alt=":cat:" title="cat" src="/gifs/c.gif" width="320" height="240"${more}/>`;

assert.strictEqual(said('two  words'), 'two  words');
assert.strictEqual(said(''), '');
assert.strictEqual(said('<b>x</b> &amp;'), '&lt;b&gt;x&lt;/b&gt; &amp;amp;');
// a link, and what is around it
assert.strictEqual(
  said('see (https://a.example/b?c=1&d=2), ok'),
  'see (<a class="wp-link" href="https://a.example/b?c=1&amp;d=2" target="_blank" rel="noopener noreferrer">' +
    'https://a.example/b?c=1&amp;d=2</a>), ok'
);
assert.strictEqual(said('javascript:alert(1) data:text/html,x'), 'javascript:alert(1) data:text/html,x');
// who is called: the viewer, and nobody in a quote
assert.strictEqual(said('hi @Alice: ok', { names: ['alice'] }), 'hi <span class="wp-mention">@Alice:</span> ok');
assert.strictEqual(said('hi @Alice: ok'), 'hi @Alice: ok');
// emoticons, emotes, and what lies over one
assert.strictEqual(
  said('so :) KEKW'),
  'so <span class="wp-emoji" role="img" title=":)" aria-label="smile">🙂</span> ' + KEKW
);
assert.strictEqual(
  said('KEKW Rain Rain'),
  `<span class="wp-emote-stack">${KEKW}${'<img class="wp-emote wp-emote-zw" alt=":Rain:" title="Rain" src="r.webp"/>'.repeat(2)}</span>`
);
// a GIF keeps its place before it loads; alone it is large, where the place says so
assert.strictEqual(said('cat', { large: true }), cat(' style="width:213px"'));
assert.strictEqual(said('cat'), cat(''));
assert.strictEqual(said('a cat', { large: true }), 'a ' + cat(''));
// an attached one: KLIPY is told no page, before it is asked; one that is gone, or is from elsewhere, is its name
const klipy: Attached = {
  kind: 'klipy',
  id: 'x',
  url: 'https://static.klipy.com/ii/x.webp',
  w: 498,
  h: 280,
  name: '<i>x</i>'
};
assert.match(
  html({ tokens: gifTokens(klipy, ''), large: true }),
  /^<img class="wp-emote wp-gif" alt=":&lt;i&gt;x&lt;\/i&gt;:" title="[^"]*" referrerPolicy="no-referrer" src="https:\/\/static\.klipy\.com\/ii\/x\.webp" width="498" height="280" style="width:285px"\/>$/
);
assert.strictEqual(html({ tokens: gifTokens(klipy, '', true), large: true }), '&lt;i&gt;x&lt;/i&gt;');
assert.strictEqual(
  html({ tokens: gifTokens({ ...klipy, url: 'https://evil.example/x.webp' }, '') }),
  '&lt;i&gt;x&lt;/i&gt;'
);

assert.deepStrictEqual(complaints, []);
console.log("a message's text OK");
