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
}

// ---- public/app.js ----

/** One element of the page. An id from index.html gives its own kind of element (types/page-ids.d.ts). The page's own
 *  elements are always there, so the answer is not typed as "or null"; a caller that looks for a part that may be
 *  missing still tests for it. */
declare function $<K extends keyof PageIds>(sel: `#${K}`, root?: ParentNode): PageIds[K];
declare function $<K extends keyof HTMLElementTagNameMap>(sel: K, root?: ParentNode): HTMLElementTagNameMap[K];
declare function $(sel: string, root?: ParentNode): HTMLElement;

/** Makes an element: el('button', { class: 'btn', text: 'Go', onclick }, ...children). */
declare function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs?: ElAttrs, ...kids: ElKid[]): HTMLElementTagNameMap[K];
declare function el(tag: string, attrs?: ElAttrs, ...kids: ElKid[]): HTMLElement;

/** Asks TOMLIN's own server: a GET without `body`, a JSON POST with one. The answer is the JSON it sent back (a
 *  different shape for each path, so it is open here). Throws an Error with `status` and `data` on a refusal. */
declare function api(path: string, body?: unknown): Promise<any>;

/** What the page knows now, and the hooks the scripts hang on it for each other (app.copyText, app.avatar, ...).
 *  Each script adds its own, so beyond the three made at the start the shape is open. */
declare const app: {
  /** The last /api/status answer (null until the first one). */
  status: any;
  /** The last /api/models answer (null until the first one). */
  models: any;
  /** Called with each new status. */
  onStatus: ((status: any) => void)[];
  [hook: string]: any;
};

declare const GB: number;
/** A size in bytes as "3.4 GB". */
declare function gb(n: number): string;
/** A question in `box` with two buttons, in place of confirm(). True = the first button. */
declare function askHere(box: HTMLElement, text: string, yes: string, no?: string, danger?: boolean): Promise<boolean>;
/** askHere with more than one way to say yes. The value picked, or null for `no`. */
declare function askPick<T>(box: HTMLElement, text: string, choices: { label: string; value: T; danger?: boolean }[], no?: string): Promise<T | null>;
/** A message in `box` with a Close button, in place of alert(). */
declare function sayHere(box: HTMLElement, text: string): void;
declare function poll(): Promise<void>;
declare const READ_ONLY_BOX: string;
declare function chatUrl(id: string): string;

// ---- public/chats.js ----

/** The chat list as drawn. The rows are the server's own (/api/chats), so their shape is open here. */
declare const chatUi: { list: any[]; people: any[]; current: string; all: boolean; open: any; projects: any[]; recent: any[]; openProjects: Set<string>; previews: Record<string, any>; [more: string]: any };
declare function kindOf(who: unknown): string;
declare function loadChats(): Promise<void>;
declare function chatAvatar(c: any): HTMLElement;
declare function showOpened(r: any, turn?: number): Promise<void>;
declare function drawPeople(): void;
declare function trashIcon(): SVGSVGElement;

// ---- public/home.js ----

/** The Home screen as drawn. `data` is the last /api/home answer and `pcs` the linked PCs (server shapes, open here). */
declare const homeUi: { data: any; pcs: any[]; view: string; drawn: Record<string, any>; pcMem: Record<string, any>; dragging: any; [more: string]: any };
declare const PICTURE_RUNNING: string[];
declare function setView(view: string): void;
declare const asPage: { dlg: HTMLDialogElement | null; view: string; back: string; fromMenu: boolean };
declare function plainWho(): string;
declare function keepPlain(v: unknown): void;
declare function drawRail(): void;
declare function clusterIcon(d: string, size?: number): SVGSVGElement;
declare const ICON_PC: string;
declare function clusterGb(n: number): string;
declare function updatePcWithPin(pc: any, held?: { pin?: string }): Promise<any>;
declare function nodeShare(body: unknown, onSaved?: (answer: any) => void): Promise<any>;
declare function openPcDetail(id: string): void;
declare function refreshNodes(): Promise<void>;
declare function refreshOthers(): Promise<void>;
declare function openNodes(): void;
declare function openThisPc(): void;
declare function updateAllLinked(): Promise<void>;
/** Puts `kids` in `box` and keeps the keyboard focus where it was. A part not drawn now is null. */
declare function keepFocus(box: Element, kids: (Element | null | undefined | false)[]): void;

// ---- public/team.js ----

declare const team: { data: any; open: Set<string> };
declare function svgIcon(d: string, size?: number): SVGSVGElement;
declare function roleIcon(id: string): SVGSVGElement;

// ---- Still in public/app.js and public/chatview.js ----

/** The chat's text box. */
declare const input: PageIds['chat-input'];
/** Reads (one argument) or keeps (two) a small setting in this browser. Null when there is none or it cannot be kept. */
declare function store(key: string, value?: string): string | null;
/** Draws an opened chat (the /api/chat answer). */
declare function showChat(r: any): void;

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
