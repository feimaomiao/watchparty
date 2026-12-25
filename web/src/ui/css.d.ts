// The custom properties our views set on an element (room.css reads them).
import 'react';

declare module 'react' {
  interface CSSProperties {
    /** A person's own color, for .wp-named. */
    '--wp-name'?: string;
    /** Cards side by side on a page of the homepage's row. */
    '--wp-per'?: number;
  }
}
