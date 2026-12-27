// Whether a path is a folder or inside it, by the path's words only (T33): what relative() says climbs out ("..", or
// "..\x") or is on another drive is outside; a real name that only starts with two dots ("..old") is inside. The same
// folder counts as inside. Nothing is read from the disk: a caller that cares about links passes real paths.
import { isAbsolute, relative, sep } from 'node:path';

export function isInside(child: string, parent: string): boolean {
  const rel = relative(parent, child);
  return !(rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel));
}
