// Someone's face: their account picture, over their initial in the color the chat gives their account. The initial is
// what shows without a picture, or until it loads.
import { cn } from 'cn';
import { useState } from 'react';

export interface FaceProps {
  readonly name: string;
  readonly color: string;
  /** Its address, '' for none. */
  readonly pic: string;
  /** Its size, and the letter's. */
  readonly className?: string;
}

export function Face({ name, color, pic, className }: FaceProps) {
  const [broken, setBroken] = useState('');
  return (
    <span
      data-slot="face"
      style={{ background: color }}
      className={cn(
        'relative grid shrink-0 place-items-center rounded-full font-sans font-bold text-on-face select-none',
        className,
        'leading-none' // (last: a size before it would take it away)
      )}
    >
      {[...name][0]?.toUpperCase()}
      {pic && pic !== broken && (
        <img
          src={pic}
          alt=""
          draggable={false}
          onError={() => setBroken(pic)}
          className="wp-face-pic absolute inset-0 size-full rounded-full object-cover"
        />
      )}
    </span>
  );
}
