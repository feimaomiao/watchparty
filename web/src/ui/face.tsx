import { cn } from 'cn';
import { useState } from 'react';

export interface FaceProps {
  readonly name: string;
  readonly color: string;
  readonly pic: string;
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
