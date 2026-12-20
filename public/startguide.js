// @ts-check
// Getting started guide: a window of six tiles, one for each thing a new owner usually wants first. A tile opens its
// steps; each step's button opens the page it is done on and makes that spot glow (showme.js, the same places Help
// uses). Nothing is changed for the person: the guide only shows the way. It opens by itself once on a new install
// (Home, while Getting started? shows), and any time from Getting started? and the Help menu.
'use strict';

/**
 * A step: words, and what its button does. `place`: a place in help/places.json (opened and lit); `run`: anything else.
 * A step with neither is done somewhere else (another PC, a stick) and has no button.
 * @typedef {{ text: string, about?: string, button?: string, place?: string, run?: () => void }} GuideStep
 * @typedef {{ id: string, title: string, about: string, steps: GuideStep[] }} GuideTile
 */

const guideNewChat = () => /** @type {HTMLElement | null} */ (document.querySelector('#rail-new'))?.click();

/** @type {GuideTile[]} */
const GUIDE_TILES = [
  {
    id: 'first-model',
    title: 'Install my first model and start chatting',
    about: 'Pick a model that fits this PC, give it to a staff member, and ask your first question.',
    steps: [
      { text: 'Pick a chat model that fits this PC', about: 'Models lists the ones this PC can run. Press Download on one.', button: 'Open Models', place: 'Settings > Models' },
      { text: 'Hire your first staff member', about: 'A name, a role and the model you just downloaded.', button: 'Open Hire staff', place: 'Settings > Hire staff' },
      { text: 'Start a chat', about: 'Pick your hire in the new chat and ask anything.', button: 'New chat', run: guideNewChat },
    ],
  },
  {
    id: 'own-models',
    title: 'Use models I already have',
    about: 'Models from LM Studio, Ollama or another drive are used where they are: nothing is copied.',
    steps: [
      { text: 'Point TOMLIN at the folder that holds them', about: 'Look for models on this PC finds them, or pick the folder yourself.', button: 'Open Model storage', place: 'Settings > Model storage > Models stored outside TOMLIN' },
      { text: 'Give one to a staff member', button: 'Open Hire staff', place: 'Settings > Hire staff > Choose a model' },
      { text: 'Start a chat', button: 'New chat', run: guideNewChat },
    ],
  },
  {
    id: 'node',
    title: 'Set up this PC as a node, so another PC can use it',
    about: 'Another TOMLIN PC on your home network can then run models and staff on this one.',
    steps: [
      { text: 'Turn on "Use this PC as a node"', about: 'It asks you to make an app lock PIN first, so nobody else can change this PC from the network.', button: 'Open This PC', place: 'Settings > This PC > Use this PC as a node' },
      { text: 'Let the other PC send models here', about: 'Once the node is on, This PC shows "Accept models from linked PCs": tick it if the other PC should put models on this one.' },
      { text: 'On the other PC: open this guide and choose "Connect to another PC"', about: 'It finds this PC on the network and links to it.' },
    ],
  },
  {
    id: 'connect',
    title: 'Connect to another PC',
    about: 'Use a stronger PC on your home network for some of the work.',
    steps: [
      { text: 'On the other PC: turn on "Use this PC as a node"', about: 'Its own guide has a tile for it: "Set up this PC as a node".' },
      { text: 'Find it from here and link it', about: 'Find PCs on my network lists the nodes it can see.', button: 'Open Add another PC', place: 'Settings > Add another PC > Find PCs on my network' },
      { text: 'Put a staff member on it', about: 'Once it is linked, Hire staff shows Assign a PC: pick that PC there.', button: 'Open Hire staff', place: 'Settings > Hire staff' },
    ],
  },
  {
    id: 'pictures',
    title: 'Make pictures',
    about: 'A picture model draws what you ask for in a chat.',
    steps: [
      { text: 'Download a picture model', about: 'Under Kinds of model, tick Image.', button: 'Open Models', place: 'Settings > Models > Kinds of model' },
      { text: 'Hire an artist', about: 'Pick Artist as the role.', button: 'Open Hire staff', place: 'Settings > Hire staff > Role' },
      { text: 'Ask in a chat: "draw me a lighthouse at dusk"', button: 'New chat', run: guideNewChat },
    ],
  },
  {
    id: 'usb',
    title: 'Turn an old PC into a node with a USB stick',
    about: 'An old PC starts from the stick and works for this one.',
    steps: [
      { text: 'Make the stick', about: 'Plug a USB stick into this PC: the page takes you through it and says what happens to what is on it.', button: 'Open Bootable USB', place: 'Settings > Bootable USB' },
      { text: 'Start the old PC from the stick', about: 'Plug it in, switch the PC on and pick the stick in its boot menu (often F9, F12 or Esc).' },
      { text: 'Link it from here', about: 'It shows under Linked PCs once it has started.', button: 'Open Network', place: 'Settings > Network > Linked PCs' },
    ],
  },
];

/** The guide window drawn: the tiles, or one tile's steps. */
function guideDraw(/** @type {string} */ open = '') {
  const tile = GUIDE_TILES.find(t => t.id === open);
  const body = /** @type {HTMLElement} */ (document.querySelector('#guide-body'));
  const title = /** @type {HTMLElement} */ (document.querySelector('#guide-title'));
  if (!tile) {
    title.textContent = 'Getting started';
    body.replaceChildren(
      el('p', { class: 'hint', text: 'What would you like to do first? Each choice shows a few steps and opens the right page for each one.' }),
      el('div', { class: 'guide-tiles' }, ...GUIDE_TILES.map(t => el('button', { class: 'guide-tile', type: 'button', 'data-guide': t.id, onclick: () => guideDraw(t.id) },
        el('strong', { text: t.title }), el('span', { class: 'hint', text: t.about })))));
    /** @type {HTMLElement | null} */ (body.querySelector('.guide-tile'))?.focus();
    return;
  }
  title.textContent = tile.title;
  body.replaceChildren(
    el('p', { class: 'hint', text: tile.about }),
    el('ol', { class: 'guide-steps' }, ...tile.steps.map((s, i) => el('li', { class: 'guide-step' },
      el('span', { class: 'home-start-n', 'aria-hidden': 'true', text: String(i + 1) }),
      el('span', { class: 'guide-step-txt' }, el('b', { text: s.text }), s.about ? el('span', { class: 'hint', text: s.about }) : null),
      s.button ? el('button', { class: `btn${i === 0 ? ' primary' : ''}`, type: 'button', text: s.button, onclick: () => guideGo(s) }) : null))),
    el('div', { class: 'team-actions' }, el('button', { class: 'btn quiet', type: 'button', text: '\u2039 All choices', onclick: () => guideDraw('') })));
  /** @type {HTMLElement | null} */ (body.querySelector('.guide-step .btn'))?.focus();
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
