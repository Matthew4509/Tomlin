// @ts-check
// Getting started guide: a window of six tiles, one for each thing a new owner usually wants first. A tile opens its
// steps; each step's button opens the page it is done on and makes that spot glow (showme.js, the same places Help
// uses). Nothing is changed for the person: the guide only shows the way. It opens by itself once on a new install
// (Home, while Getting started? shows), and any time from Getting started? and the Help menu.
'use strict';

/**
 * A step: words, and what its button does. `place`: a place in help/places.json (opened and lit); `run`: anything else.
 * A step with neither is done somewhere else (another PC, a stick) and has no button.
 * `icon`: a small picture beside the step's words (GUIDE_ICONS).
 * @typedef {{ text: string, icon?: string, about?: string, button?: string, place?: string, run?: () => void }} GuideStep
 * @typedef {{ id: string, title: string, about: string, steps: GuideStep[] }} GuideTile
 */

/** The steps' small pictures, drawn as the page's other line icons are (24 x 24, the text colour). */
const GUIDE_ICONS = {
  download: [['path', { d: 'M12 4v10M7.5 9.5L12 14l4.5-4.5' }], ['path', { d: 'M4 15v4h16v-4' }]],
  person: [['circle', { cx: '12', cy: '8', r: '3.5' }], ['path', { d: 'M5 20c0-3.9 3.1-6 7-6s7 2.1 7 6' }]],
  chat: [['path', { d: 'M4 5h16v11H10l-5 4v-4H4z' }]],
  folder: [['path', { d: 'M3 6h6l2 2h10v11H3z' }]],
  pc: [['rect', { x: '3', y: '4', width: '18', height: '12', rx: '1.5' }], ['path', { d: 'M8 20h8M12 16v4' }]],
  check: [['path', { d: 'M5 12.5l4.5 4.5L19 7.5' }]],
  key: [['circle', { cx: '8', cy: '12', r: '3.5' }], ['path', { d: 'M11.5 12H21M18 12v3M21 12v2.5' }]],
  link: [['path', { d: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1' }], ['path', { d: 'M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1' }]],
  picture: [['rect', { x: '3', y: '5', width: '18', height: '14', rx: '1.5' }], ['circle', { cx: '8.5', cy: '10', r: '1.5' }], ['path', { d: 'M21 16l-5-5-9 8' }]],
  usb: [['rect', { x: '7.5', y: '9', width: '9', height: '12', rx: '1.5' }], ['path', { d: 'M9.5 9V3.5h5V9M11 6h.01M13 6h.01' }]],
  power: [['path', { d: 'M12 3v8' }], ['path', { d: 'M7 6.5a7 7 0 1 0 10 0' }]],
};

/** A step's small picture, or an empty place of the same size (the steps' words stay in one column). */
function guideIcon(/** @type {string | undefined} */ id) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: '22', height: '22', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.7', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false', class: 'guide-step-icon' })) svg.setAttribute(k, v);
  for (const [tag, attrs] of GUIDE_ICONS[/** @type {keyof typeof GUIDE_ICONS} */ (id)] ?? []) {
    const part = document.createElementNS(ns, /** @type {string} */ (tag));
    for (const [k, v] of Object.entries(attrs)) part.setAttribute(k, v);
    svg.append(part);
  }
  return svg;
}

const guideNewChat = () => /** @type {HTMLElement | null} */ (document.querySelector('#rail-new'))?.click();

/** @type {GuideTile[]} */
const GUIDE_TILES = [
  {
    id: 'first-model',
    title: 'Install my first model and start chatting',
    about: 'Pick a model that fits this PC, give it to a staff member, and ask your first question.',
    steps: [
      { icon: 'download', text: 'Pick a chat model that fits this PC', about: 'Models lists the ones this PC can run. Press Download on one.', button: 'Open Models', place: 'Settings > Models' },
      { icon: 'person', text: 'Hire your first staff member', about: 'A name, a role and the model you just downloaded.', button: 'Open Hire staff', place: 'Settings > Hire staff' },
      { icon: 'chat', text: 'Start a chat', about: 'Pick your hire in the new chat and ask anything.', button: 'New chat', run: guideNewChat },
    ],
  },
  {
    id: 'own-models',
    title: 'Use existing models',
    about: 'Select models you already have from LM Studio, Ollama, or Hugging Face.',
    steps: [
      { icon: 'folder', text: 'Point TOMLIN at the folder that holds them', about: 'Look for models on this PC finds them, or pick the folder yourself.', button: 'Open Model storage', place: 'Settings > Model storage > Models stored outside TOMLIN' },
      { icon: 'person', text: 'Give one to a staff member', button: 'Open Hire staff', place: 'Settings > Hire staff > Choose a model' },
      { icon: 'chat', text: 'Start a chat', button: 'New chat', run: guideNewChat },
    ],
  },
  {
    id: 'node',
    title: 'Set up this PC as a node, so another PC can use it',
    about: 'Another TOMLIN PC on your home network can then run models and staff on this one.',
    steps: [
      { icon: 'pc', text: 'Pick Node at the top of This PC', about: 'Requires setting a PIN code first.', button: 'Set up now', run: guideNodeSetup },
      { icon: 'check', text: 'No need to install models or set anything else up', about: 'This can all be done remotely once connected.' },
      { icon: 'key', text: 'Write down your 8 character setup code', about: 'On the other PC, enter it in.' },
    ],
  },
  {
    id: 'connect',
    title: 'Connect to another PC',
    about: 'Use a stronger PC on your home network for some of the work.',
    steps: [
      { icon: 'pc', text: 'On the other PC: pick Node at the top of This PC', about: 'Its own guide has a tile for it: "Set up this PC as a node".' },
      { icon: 'link', text: 'Find it from here and link it', about: 'Find PCs on my network lists the nodes it can see.', button: 'Open Add another PC', place: 'Settings > Add another PC > Find PCs on my network' },
      { icon: 'person', text: 'Put a staff member on it', about: 'Once it is linked, Hire staff shows Assign a PC: pick that PC there.', button: 'Open Hire staff', place: 'Settings > Hire staff' },
    ],
  },
  {
    id: 'pictures',
    title: 'Make pictures',
    about: 'A picture model draws what you ask for in a chat.',
    steps: [
      { icon: 'picture', text: 'Download a picture model', about: 'Under Model categories, tick Picture models.', button: 'Open Models', place: 'Settings > Models > Kinds of model' },
      { icon: 'person', text: 'Hire an artist', about: 'Pick Artist as the role.', button: 'Open Hire staff', place: 'Settings > Hire staff > Role' },
      { icon: 'chat', text: 'Ask in a chat: "draw me a lighthouse at dusk"', button: 'New chat', run: guideNewChat },
    ],
  },
  {
    id: 'usb',
    title: 'Turn an old PC into a node with a USB stick',
    about: 'An old PC starts from the stick and works for this one.',
    steps: [
      { icon: 'usb', text: 'Make the stick', about: 'Plug a USB stick into this PC: the page takes you through it and says what happens to what is on it.', button: 'Open Bootable USB', place: 'Settings > Bootable USB' },
      { icon: 'power', text: 'Start the old PC from the stick', about: 'Plug it in, switch the PC on and pick the stick in its boot menu (often F9, F12 or Esc).' },
      { icon: 'link', text: 'Link it from here', about: 'Once it has started: Settings, Add another PC, Find PCs on my network, then Add.', button: 'Open Network', place: 'Settings > Network > Linked PCs' },
    ],
  },
];

/**
 * An NVIDIA card here that chat, or pictures, cannot use yet because its runner is not installed (/api/recommend): the
 * guide then asks for the runner first. Read each time the guide opens; nothing is installed by itself.
 * @type {{ chat: { name: string, total: number } | null, pictures: { name: string, total: number } | null }}
 */
const guideIdle = { chat: null, pictures: null };
/** The tile on screen ('' for the tiles), so the guide can be drawn again once the card is known. */
let guideShown = '';

/** The step before the others when the card's runner is missing: Models, Model runners. */
const runnerStep = (/** @type {{ name: string }} */ card, /** @type {boolean} */ pictures) => /** @type {GuideStep} */ ({
  text: pictures ? 'Install the picture runner for your graphics card' : 'Install the runner for your graphics card',
  about: `${card.name} is here, but ${pictures ? 'pictures are drawn' : 'chat runs'} on the processor until its runner is installed.`,
  button: 'Open Model runners', run: () => app.openModels?.('runner'),
});

/** The guide window drawn: the tiles, or one tile's steps. */
function guideDraw(/** @type {string} */ open = '') {
  guideShown = open;
  const tile = GUIDE_TILES.find(t => t.id === open);
  const body = /** @type {HTMLElement} */ (document.querySelector('#guide-body'));
  const title = /** @type {HTMLElement} */ (document.querySelector('#guide-title'));
  if (!tile) {
    title.textContent = 'Getting started';
    body.replaceChildren(
      el('p', { class: 'hint', text: 'What would you like to do first? Each choice shows a few steps and opens the right page for each one.' }),
      el('div', { class: 'guide-tiles' }, ...GUIDE_TILES.map(t => el('button', { class: 'guide-tile', type: 'button', 'data-guide': t.id, onclick: () => guideDraw(t.id) },
        // A small picture of what the tile is for (public/img/guide, one per tile id), above its words.
        el('img', { class: 'guide-pic', src: `img/guide/${t.id}.svg`, alt: '', width: '160', height: '90' }),
        el('strong', { text: t.title }), el('span', { class: 'hint', text: t.about })))));
    /** @type {HTMLElement | null} */ (body.querySelector('.guide-tile'))?.focus();
    return;
  }
  title.textContent = tile.title;
  const steps = tile.id === 'first-model' && guideIdle.chat ? [runnerStep(guideIdle.chat, false), ...tile.steps]
    : tile.id === 'pictures' && guideIdle.pictures ? [runnerStep(guideIdle.pictures, true), ...tile.steps]
    : tile.steps;
  body.replaceChildren(
    el('p', { class: 'hint', text: tile.about }),
    el('ol', { class: 'guide-steps' }, ...steps.map((s, i) => el('li', { class: 'guide-step' },
      el('span', { class: 'home-start-n', 'aria-hidden': 'true', text: String(i + 1) }),
      guideIcon(s.icon),
      el('span', { class: 'guide-step-txt' }, el('b', { text: s.text }), s.about ? el('span', { class: 'hint', text: s.about }) : null),
      s.button ? el('button', { class: `btn${i === 0 ? ' primary' : ''}`, type: 'button', text: s.button, onclick: () => guideGo(s) }) : null))),
    el('div', { class: 'team-actions' }, el('button', { class: 'btn quiet', type: 'button', text: '\u2039 All choices', onclick: () => guideDraw('') })));
  /** @type {HTMLElement | null} */ (body.querySelector('.guide-step .btn'))?.focus();
}

/** Set up now on the node tile: This PC opens at its role choice, and with no app lock yet the PIN window opens over it (the node then turns on as Node once the PIN is made, as the choice's own Set a PIN does). */
function guideNodeSetup() {
  void app.showMeWhenReady?.('Settings > This PC > Node');
  // @ts-ignore: lock.js's shared state and window opener (page scripts share one scope)
  if (typeof appLockUi !== 'undefined' && appLockUi.view?.on) return;
  store('node-on-after-lock', '1');
  // As Node: the ticks it starts with, Enable backups off.
  // @ts-ignore: home.js's shared state (page scripts share one scope)
  const role = roleBody('node', homeUi.nodes?.share ?? { on: false });
  store('node-allow-after-lock', role?.allow ? JSON.stringify(role.allow) : '');
  // @ts-ignore: lock.js
  openAppLockNew();
}

/** A step's button: the guide closes, its page opens with the spot lit. */
function guideGo(/** @type {GuideStep} */ s) {
  /** @type {HTMLDialogElement} */ (document.querySelector('#guide-dlg')).close();
  if (s.run) return s.run();
  if (s.place) void app.showMeWhenReady?.(s.place);
}

/** Opens the guide on its tiles (or on one tile, by its id). */
function openGuide(/** @type {string} */ tile = '') {
  store('start-guide-seen', '1');
  guideDraw(tile);
  const dlg = /** @type {HTMLDialogElement} */ (document.querySelector('#guide-dlg'));
  if (!dlg.open) dlg.showModal();
  // Whether a card here waits for its runner: the two tiles that need one are drawn again with it first.
  void api('/api/recommend').then(r => {
    guideIdle.chat = r?.idle ?? null;
    guideIdle.pictures = r?.idlePictures ?? null;
    if (dlg.open && (guideShown === 'first-model' || guideShown === 'pictures')) guideDraw(guideShown);
  }, () => undefined);
}

// @ts-ignore: the app's shared object (app.js)
if (typeof app !== 'undefined') {
  app.openGuide = openGuide;
  /** Home calls this while Getting started? shows: the guide opens by itself once per browser, never again after. */
  app.guideFirstTime = () => {
    if (store('start-guide-seen') === '1' || app.lockShown || document.querySelector('dialog[open]')) return;
    openGuide();
  };
}
for (const id of ['#home-start-guide', '#help-guide']) /** @type {HTMLElement | null} */ (document.querySelector(id))?.addEventListener('click', () => openGuide());
