import { colorForUser, picPath } from '../shared/person.ts';
import { Face as Drawn } from '../ui/face.tsx';

export function Face({
  person: { user, name, pic },
  color,
  className,
  base
}: {
  person: { readonly user: string; readonly name: string; readonly pic: string };
  color?: string;
  className: string;
  base: string;
}) {
  const path = picPath(pic);
  return <Drawn name={name} color={color || colorForUser(user)} pic={path && base + path} className={className} />;
}
