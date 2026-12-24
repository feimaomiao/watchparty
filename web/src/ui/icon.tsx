// One of the vendored Material Icons (web/material-icons.woff2), by its name: https://fonts.google.com/icons. Always
// beside words or inside something with a name of its own: a screen reader is told nothing of it. The font and the
// .material-icons class are the page's (room.css, chat-overlay.css, admin.css).
import { cn } from 'cn';

export function Icon({ name, className }: { name: string; className?: string }) {
  return (
    <span data-slot="icon" aria-hidden="true" className={cn('material-icons shrink-0', className)}>
      {name}
    </span>
  );
}
