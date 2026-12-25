// What a message says, as every place draws it: the chat, a quote, a pop-up over the picture. Nothing a person wrote is
// ever markup: it is text, and a link's address is one that splitLink let through.
import type { ReactNode } from 'react';
import type { NamedEmote, Token } from './app.ts';
import { groupEmoteStacks } from './emotes.ts';
import { gifWidth, klipyUrl, onlyGif } from './gifs.ts';
import { mentionToken, splitLink } from './words.ts';

function Picture({
  of: e,
  over,
  width,
  onGone
}: {
  of: NamedEmote;
  over?: boolean; // it lies over the one before it
  width?: number | undefined;
  onGone?: (() => void) | undefined;
}) {
  return (
    <img
      className={over ? 'wp-emote wp-emote-zw' : e.gif ? 'wp-emote wp-gif' : 'wp-emote'}
      alt={`:${e.name}:`}
      title={e.name}
      referrerPolicy={klipyUrl(e.url) ? 'no-referrer' : undefined}
      srcSet={e.srcset}
      src={e.url}
      width={e.gif ? (e.w ?? 0) : undefined} // (their ratio reserves its place before it has loaded)
      height={e.gif ? (e.h ?? 0) : undefined}
      style={width ? { width } : undefined}
      onError={onGone}
    />
  );
}

function word(value: string, names: string[], key: number): ReactNode {
  const link = splitLink(value);
  if (link)
    return [
      link.pre,
      <a key={key} className="wp-link" href={link.url} target="_blank" rel="noopener noreferrer">
        {link.url}
      </a>,
      link.post
    ];
  if (!mentionToken(value, names)) return value;
  return (
    <span key={key} className="wp-mention">
      {value}
    </span>
  );
}

/**
 * `tokens`: tokenizeEmotes() of a text, or gifTokens() of an attached GIF, which are its name once the picture is gone.
 * `names`: what calls the viewer, tinted; none in a quote. `large`: a GIF that is all of it is as large as the chat
 * shows one. `onGone`: its picture doesn't load.
 */
export function MessageText({
  tokens,
  names = [],
  large,
  onGone
}: {
  tokens: Token[];
  names?: string[];
  large?: boolean;
  onGone?: (() => void) | undefined;
}) {
  const gif = large ? onlyGif(tokens) : null,
    width = gif ? gifWidth(gif.w ?? 0, gif.h ?? 0) : undefined;
  return groupEmoteStacks(tokens).map((g, i) => {
    if (g.type === 'text') return word(g.value, names, i);
    if (g.type === 'emoji')
      return (
        <span key={i} className="wp-emoji" role="img" title={g.name} aria-label={g.label}>
          {g.char}
        </span>
      );
    if (!g.overlays.length) return <Picture key={i} of={g.base} width={width} onGone={onGone} />;
    return (
      <span key={i} className="wp-emote-stack">
        <Picture of={g.base} />
        {g.overlays.map((over, n) => (
          <Picture key={n} of={over} over />
        ))}
      </span>
    );
  });
}
