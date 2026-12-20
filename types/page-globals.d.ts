// What TOMLIN's page scripts share. The page (public/index.html) loads public/*.js as plain scripts in one scope, so a
// name made at the top of one file is used by the others. The page type check (tsconfig.page.json) reads the files that
// are turned on and learns their own names from them; this file tells it the names that come from files not turned on
// yet. When a file is turned on, take its names out of here (the check says "duplicate" until they are gone).
// This file is only for the check: it sits outside public/, so it is never served and never in a release.

/** The attributes el() takes: class and text are set as such, an on... name is a listener, the rest are attributes
 *  (true = present with no value; false, null and undefined = left off). */
type ElAttrs = Record<string, string | number | boolean | null | undefined | ((e: any) => unknown)>;
type ElKid = Node | string | number | false | null | undefined;

/** Ids a script makes itself (they are not in index.html), added to the page's own list. One may be missing until its
 *  part is drawn, so a caller that cannot be sure asks with `?.`. */
interface PageIds {
  'usb-cuda': HTMLInputElement;
  'usb-name': HTMLInputElement;
  'usb-take': HTMLInputElement;
  'usb-install': HTMLInputElement;
  'usb-melody': HTMLInputElement;
}

// ---- Every page script is turned on now (4 Dec 2026): each file's own names come from the file itself. ----

// ---- Made by a turned-on file as window.<name> (the check does not learn a name from that form) ----

/** public/themewords.js: the lines that change with the theme. */
declare var themeWords: {
  say(key: string, plain: string): string;
  put<E extends HTMLElement | null | undefined>(el: E, key: string, plain: string): E;
  sweep(): void;
  silly(): boolean;
};
/** public/theme.js: Day, Night or Auto. */
declare var tomlinColours: { picked(): string; shown(): string; draw(): void; today(): string; sunUp(now?: number): boolean };
/** public/pcgrid.js: the grid of linked PCs. Its parts are pure functions over the server's PC rows (open shapes). */
declare var pcGrid: Record<string, any>;
/** public/banter.js: what the office staff say. Used by office.js and the tests. */
declare var officeBanter: Record<string, any>;

// ---- What the check cannot work out by itself ----

// A browser takes null for a timer that was never started (it does nothing); the built-in types only take a number.
declare function clearInterval(id: number | null | undefined): void;
declare function clearTimeout(id: number | null | undefined): void;

interface Array<T> {
  /** `.filter(Boolean)` leaves out null, undefined, false, 0 and '': the check does not see that without this line. */
  filter(predicate: BooleanConstructor): Exclude<T, null | undefined | false | 0 | ''>[];
}
