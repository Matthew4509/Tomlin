// @ts-check
// The Models page: a whole page on the right (the left panel stays). Its own side has the search filters (chat model
// size: Smallest / Largest size (billions) and download (GB)), Model categories as tick boxes (kinds, Abliterated, Uncensored, Mixture-of-experts), and
// Import models (two tiles: Download, Connect); on top, the search box, Search, and All | Not installed | Installed, then
// Models on my other PCs. Right of the list's heading, Size and A to Z order the list (pressed again, the other way round).
// Every model shows two short lines; "See more" opens the rest. Hugging Face's answer comes a page at a time, from the
// file list (shipped with TOMLIN, or this PC's own after Rescan Hugging Face) or, with none, Hugging Face's own search.
// Chat models come from Hugging Face (a PC downloads only to itself): each row shows its size before anything is pressed,
// Download takes the recommended size in one press, and the button turns into the download's progress. Picture models,
// helpers and runners come from the registry.
// Uses app.js's helpers ($, el, api, app, loadModels) and home.js's setView.
'use strict';

const mp = {
  q: '', data: /** @type {any} */ (null),
  /** Ticked categories (none = all models), and Import models open (the folder part instead of a list). */
  cats: new Set(), importing: false,
  /** Hugging Face's list kept on this PC (/api/hflist): scannedAt, count, scanning, error; listTimer asks while it scans. */
  list: /** @type {any} */ (null), listTimer: 0,
  /** Ticked terms (abliterated, uncensored): either one in the name. */
  terms: new Set(),
  /** Mixture-of-experts ticked: mixtures of experts only (as well as any term). */
  moe: false,
  /** Available as torrent ticked: only models Pirate Face has a torrent for (asked once per search, for the words typed). */
  torOnly: false,
  /** Capability ticks (images, tools, general): a model that is any one of them shows; none ticked = all. */
  caps: new Set(),
  /** The Tools filter (app.js toolFilter): 'any', 'basic' (Basic or Full) or 'full'. */
  tools: 'any',
  /** Fits my card ticked: only chat models with a size that sits wholly on the graphics cards; cards = {n, total} (/api/models). */
  card: false, cards: /** @type {any} */ (null),
  /** Recommended for this PC (/api/recommend): {line, picks: [{label, repo, name, about, line}]}. */
  rec: /** @type {any} */ (null),
  /** The page has been read once (mpLoad): before that only Recommended for this PC is drawn. */
  ready: false,
  /** Fits (the drop-down): '' = all sizes, 'here' = fits this PC, or a linked PC's id = fits that PC (its memory). */
  fitOn: '',
  /** Download's To list: the linked PCs (/api/network: name, and fetchCode, '' when one can download a model itself now),
   *  and the PC picked for each Download (by row; none = This PC, or the PC picked under Fits). */
  net: /** @type {any} */ (null), to: new Map(),
  /** The runners on this PC (/api/runtimes: here, kept files, why not, a download running), and the PC picked for each Send to. */
  runners: /** @type {any} */ (null), runnerTo: new Map(),
  /** The list's order: '' (as it comes: Hugging Face's most downloaded first), size-asc / size-desc, name-asc / name-desc. */
  order: '',
  /** Every list: 'all', 'hide' (only what is not on this PC yet) or 'only' (only what is), from the two ticks. */
  show: 'all', open: new Set(), timer: 0, hfTimer: 0,
  /** The one timer that reads the downloads again each second while one goes, and what the list was last drawn from (mpShape). */
  dlTimer: 0, shape: '',
  /** Hugging Face's answer: page (0 = first), cursors[i] = how page i is asked for (null for the first), next = more after. */
  hf: /** @type {{ key: string, busy: boolean, found: any[], error: string, page: number, cursors: any[], next: boolean, seen: any[], total?: number | null, note?: string, pageOrder?: boolean }} */ ({ key: '', busy: false, found: [], error: '', page: 0, cursors: [null], next: false, seen: [] }),
  /** Each Hugging Face repo's sizes, read once: {busy} | {error} | {rev, licence, params, usual, models}. */
  sizes: {},
  /** Repos whose other sizes are open. */
  more: new Set(),
  /** Size filters: billions of parameters and download size in GB (null = any). */
  f: /** @type {Record<string, number | null>} */ ({ minB: null, maxB: null, minGB: null, maxGB: null }),
  /** The chat-model download now (from /api/chatmodels/get). */
  job: /** @type {any} */ (null),
};
// Under 0.1 GB in MB: a Vulkan runner (about 30 MB) read "0.0 GB".
const MP_GB = n => (n > 0 && n < 0.1 * 2 ** 30 ? `${Math.max(1, Math.round(n / 2 ** 20))} MB` : `${(n / 2 ** 30).toFixed(n >= 100 * 2 ** 30 ? 0 : 1)} GB`);

// Chat models people often start with. Each was checked on Hugging Face (public, not gated) on 4 Oct 2026; the sizes and
// files are read from Hugging Face when the page opens, never written here.
const POPULAR = [
  { repo: 'unsloth/Qwen3.5-0.8B-GGUF', name: 'Qwen3.5 0.8B', about: 'The smallest Qwen3.5. Very fast on any PC; fine for short replies, weak at facts.' },
  { repo: 'unsloth/Qwen3.5-2B-GGUF', name: 'Qwen3.5 2B', about: 'A good Junior: quick on a laptop, clearer answers than the 0.8B.' },
  { repo: 'unsloth/Qwen3.5-4B-GGUF', name: 'Qwen3.5 4B', about: 'A step up in sense and writing; wants about 4 GB free.' },
  { repo: 'unsloth/Qwen3.5-9B-GGUF', name: 'Qwen3.5 9B', about: 'Experienced level: solid writing and code; wants 8 GB free or a graphics card.' },
  { repo: 'unsloth/Qwen3.5-35B-A3B-GGUF', name: 'Qwen3.5 35B-A3B (MoE)', about: 'Expert level. A mixture of experts: big knowledge, fast for its size; wants about 24 GB.' },
  { repo: 'unsloth/gemma-3-1b-it-GGUF', name: 'Gemma 3 1B', about: 'Google\'s smallest Gemma 3. Fast and friendly; short answers.' },
  { repo: 'unsloth/gemma-3-4b-it-GGUF', name: 'Gemma 3 4B', about: 'Warm, natural chat; a good writer for its size.' },
  { repo: 'unsloth/gemma-3-12b-it-GGUF', name: 'Gemma 3 12B', about: 'Experienced level; strong writing. Wants about 9 GB free.' },
  { repo: 'unsloth/Llama-3.2-3B-Instruct-GGUF', name: 'Llama 3.2 3B', about: 'Meta\'s small Llama; plain and steady. Check its licence for business use.' },
  { repo: 'unsloth/Phi-4-mini-instruct-GGUF', name: 'Phi-4 mini', about: 'Microsoft\'s small model; good at reasoning and code for its size.' },
];

// Model categories as tick boxes: any ticked kind shows; Abliterated / Uncensored (either word in the name) narrow it;
// none ticked (All models) shows every one.
const CATS = [['all', 'All models'], ['chat', 'Chat models'], ['image', 'Picture models'], ['video', 'Video models'], ['helper', 'Helpers'], ['runner', 'Model runners'], ['torrents', 'Torrents (Pirate Face)']];
const CAT_NAME = Object.fromEntries(CATS);
const TERM_NAME = { abliterated: 'Abliterated', uncensored: 'Uncensored' };
const TERM_TIP = { abliterated: 'Only models with abliterated in the name: their built-in refusals were taken out', uncensored: 'Only models with uncensored in the name' };
/**
 * A mixture of experts, known by its name (the same pattern as src/hflist.ts isMoe): the active part ("30B-A3B"),
 * "8x7B", MoE, Mixtral, gpt-oss, DeepSeek V2 and V3. A model on this PC is also known by its file.
 */
const MOE = /(?:^|[^a-z0-9])(?:\d+x\d+(?:\.\d+)?b|a\d+(?:\.\d+)?[bm]|[a-z]*moe|mixtral|gpt-oss|deepseek-v[23])(?![a-z])/i;
/**
 * What a model can do, as ticks and badges. A badge says what the file or its Hugging Face entry says, not that the model
 * does it well: a small model can have a place for tools and still not use it (src/capabilities.ts).
 */
const CAP_NAME = { images: 'Reads pictures', tools: 'Uses tools', general: 'General chat' };
const CAP_TIP = {
  images: 'Only models that can read pictures: a picture-and-text model, or one with a vision file. A picture added to a chat goes to a model on this PC that has its vision file (an mmproj file) beside it',
  tools: 'Only models whose chat format has a place for tools (web search, reading pages, files). The format allows it; a small model may still not use tools well',
  general: 'Only plain chat models: no picture reading and no place for tools in the chat format',
};
/** A model's capabilities: its file's (on this PC), or its Hugging Face entry's once read; null while not known. */
const capsOfItem = x => (x.repo ? mp.sizes[x.repo]?.caps : x.caps) ?? null;
/** Whether a model passes the ticked capabilities (any one of them); one not known yet passes none. */
function capsPass(caps) {
  if (!mp.caps.size) return true;
  if (!caps) return false;
  return [...mp.caps].some(k => (k === 'images' ? caps.images : k === 'tools' ? caps.tools : !caps.images && !caps.tools));
}
const TOR_TIP = 'Only models Pirate Face has a torrent for, with seeds. Pirate Face is asked once per search, for the words typed; with nothing typed, the picked torrents list shows.';
const MOE_TIP = 'Only mixture-of-experts models (MoE): known by the name (A3B, 8x7B, MoE, Mixtral, gpt-oss…) or, on this PC, by the file. Fast for their size, but they need the memory of the whole model';
const isMoeItem = x => (x.kind === 'chat' || x.kind === 'popular') && (!!x.moe || MOE.test(`${x.name} ${x.repo ?? ''}`));

/** The categories as tick boxes, built once (a box kept between draws keeps its focus), then Import models. */
function mpNav() {
  const nav = $('#mp-side');
  if (!nav.childElementCount) {
    const tick = (data, name, title, onchange) => el('li', {}, el('label', { class: 'mp-tick', title }, el('input', { type: 'checkbox', ...data, onchange }), el('span', { text: name })));
    nav.replaceChildren(
      el('h3', { text: 'Model categories' }),
      el('ul', { class: 'mp-ticks' },
        ...CATS.map(([id, name]) => tick({ 'data-cat': id }, name, null, e => {
          if (id === 'all') {
            mp.cats.clear();
            mp.terms.clear();
            mp.moe = false;
            mp.torOnly = false;
            mp.caps.clear();
            mp.tools = 'any';
            mp.card = false;
            mp.fitOn = '';
          } else if (e.target.checked) mp.cats.add(id);
          else mp.cats.delete(id);
          mp.importing = false;
          mpDraw();
          if (id === 'all') mpHfSearch();
        })),
        ...Object.entries(TERM_NAME).map(([id, name]) => tick({ 'data-term': id }, name, TERM_TIP[id], e => {
          if (e.target.checked) mp.terms.add(id);
          else mp.terms.delete(id);
          mp.importing = false;
          mpDraw();
          mpHfSearch(true);
        })),
        tick({ 'data-moe': '' }, "Mixture-of-experts", MOE_TIP, e => {
          mp.moe = e.target.checked;
          mp.importing = false;
          mpDraw();
          mpHfSearch(true);
        }),
        tick({ 'data-toronly': '' }, 'Available as torrent', TOR_TIP, e => {
          mp.torOnly = e.target.checked;
          mp.importing = false;
          mpDraw();
          mpHfSearch(true);
        }),
        // Uses tools is in the Tools choice below (one place for tools), not a tick of its own.
        ...Object.entries(CAP_NAME).filter(([id]) => id !== 'tools').map(([id, name]) => tick({ 'data-cap': id }, name, CAP_TIP[id], e => {
          if (e.target.checked) mp.caps.add(id);
          else mp.caps.delete(id);
          mp.importing = false;
          mpDraw();
          mpHfSearch(true);
        })),
        el('li', {}, toolFilter('mp-tools', mp.tools, v => {
          mp.tools = v;
          // Uses tools also asks Hugging Face for models with tools (the search's tools kind).
          if (v === 'file') mp.caps.add('tools');
          else mp.caps.delete('tools');
          mp.importing = false;
          mpDraw();
          mpHfSearch(true);
        })),
        tick({ 'data-card': '' }, 'Fits my card', null, e => {
          mp.card = e.target.checked;
          mp.importing = false;
          mpDraw();
          mpHfSearch(true);
        }),
        el('li', {}, el('label', { class: 'field mp-fits', title: 'Only chat models with a size that could run on that PC: an estimate from its memory (RAM and graphics card), the same as the marks beside each size' },
          el('span', { text: 'Fits' }),
          el('select', { id: 'mp-fit-on', onchange: e => {
            mp.fitOn = e.target.value;
            mp.importing = false;
            mpDraw();
            mpHfSearch(true);
          } })))),
      el('ul', { class: 'mp-own' }, el('li', {}, el('button', { class: 'mp-cat mp-cat-own', type: 'button', id: 'mp-import', text: 'Import models', onclick: () => { mp.importing = !mp.importing; mpDraw(); } }))));
  }
  for (const box of /** @type {NodeListOf<HTMLInputElement>} */ (nav.querySelectorAll('[data-cat]'))) box.checked = box.dataset.cat === 'all' ? !mp.cats.size && !mp.terms.size && !mp.moe && !mp.torOnly && !mp.caps.size && mp.tools === 'any' && !mp.card && !mp.fitOn : mp.cats.has(box.dataset.cat);
  drawFitOn();
  // Fits my card: only on a PC whose chat can use a graphics card with memory of its own.
  const cardBox = /** @type {HTMLInputElement} */ (nav.querySelector('[data-card]'));
  cardBox.checked = mp.card;
  /** @type {HTMLLIElement} */ (cardBox.closest('li')).hidden = !mp.cards?.n;
  if (mp.cards?.n) {
    /** @type {Element} */ (cardBox.nextElementSibling).textContent = `${mp.cards.n === 1 ? 'Fits my card' : 'Fits my cards'} (${Math.round(mp.cards.total / 2 ** 30)} GB)`;
    /** @type {HTMLElement} */ (cardBox.parentElement).title = `Only chat models with a size that sits wholly on the graphics card (${cardWord()}, about ${MP_GB(mp.cards.total - mp.cards.n * 2 ** 29)} of it usable). An estimate: the file and room for an 8K chat. A model that does not fit still runs, part on the card and part on the processor, slower.`;
  }
  for (const box of /** @type {NodeListOf<HTMLInputElement>} */ (nav.querySelectorAll('[data-term]'))) box.checked = mp.terms.has(box.dataset.term);
  for (const box of /** @type {NodeListOf<HTMLInputElement>} */ (nav.querySelectorAll('[data-moe]'))) box.checked = mp.moe;
  for (const box of /** @type {NodeListOf<HTMLInputElement>} */ (nav.querySelectorAll('[data-toronly]'))) box.checked = mp.torOnly;
  for (const box of /** @type {NodeListOf<HTMLInputElement>} */ (nav.querySelectorAll('[data-cap]'))) box.checked = mp.caps.has(box.dataset.cap);
  /** @type {HTMLSelectElement} */ ($('#mp-tools')).value = mp.tools;
}

// ---- Sizes: parameters ("9B") and what fits ----

/** Parameters from a name ("Qwen3.5-9B", "35B-A3B" = 35B, "270M"), for when Hugging Face does not say. */
function paramsFromName(name) {
  const m = /(?:^|[^\w.])(\d+(?:\.\d+)?)\s*([BM])(?![a-z])/i.exec(String(name).replace(/[-_]A\d+(?:\.\d+)?B/i, ''));
  return m ? Number(m[1]) * (m[2].toUpperCase() === 'B' ? 1e9 : 1e6) : null;
}
/** 8953803264 -> "9B" (well, "9B" from 8.95), 752000000 -> "0.75B", 270000000 -> "0.27B": the B people search by. */
function paramsText(n) {
  const b = n / 1e9;
  return `${String(Number(b.toFixed(b < 1 ? 2 : b < 100 ? 1 : 0)))}B`;
}
const MP_FITS = {
  ok: { mark: '✓', text: 'fits this PC' },
  tight: { mark: '▲', text: 'tight on this PC' },
  no: { mark: '✕', text: 'too big for this PC' },
};
const fitsText = f => (MP_FITS[f] ? `${MP_FITS[f].mark} ${MP_FITS[f].text}` : '');
/** "6 GB card", or "2 cards, 12 GB": this PC's graphics cards that chat can use. */
const cardWord = () => (mp.cards.n === 1 ? `${Math.round(mp.cards.total / 2 ** 30)} GB card` : `${mp.cards.n} cards, ${Math.round(mp.cards.total / 2 ** 30)} GB`);
/** A size's card mark beside "fits this PC" (none when the PC itself is too small, or there is no card). */
const cardText = m => (!mp.cards?.n || !m.card || m.fits === 'no' ? '' : m.card === 'ok' ? `✓ fits the ${cardWord()}` : `▲ more than the ${cardWord()} holds: part runs on the processor`);

// ---- Fits: All, This PC, or a linked PC (by the memory it last reported) ----

/**
 * The linked PCs Home knows (name, address, RAM and card memory; none while one is off), one row per box: the off
 * system of a box whose other system answers now is not listed again (app.pcsFolded, public/home.js; UI walk P1-1).
 */
const linkedPcs = () => (typeof homeUi !== 'undefined' ? app.pcsFolded?.() ?? homeUi.pcs ?? [] : []);
/** A linked PC's name as every page shows it (app.pcLabel, public/home.js): the name you gave it, told apart from a twin. */
const pcLabel = p => app.pcLabel?.(p.id) ?? p.name;
/** The linked PC picked under Fits, while its memory is known (else null: Fits shows all). */
const fitPc = () => (mp.fitOn && mp.fitOn !== 'here' ? linkedPcs().find(p => p.id === mp.fitOn && p.ram > 0) ?? null : null);
/** src/calc.ts fitsRoom, the same sum: RAM less 2 GB, plus the card's own memory less 1 GB; the file x 1.1 + 0.8 GB. */
function fitsThere(bytes, p) {
  const room = Math.max(0, p.ram - 2 * 2 ** 30) + Math.max(0, (p.vram ?? 0) - 2 ** 30);
  const need = bytes * 1.1 + 0.8 * 2 ** 30;
  return need <= room * 0.85 ? 'ok' : need <= room ? 'tight' : 'no';
}
/** A size inside Fits: this PC's own mark, or the linked PC's sum. */
function fitsOn(m) {
  if (mp.fitOn === 'here') return m.fits !== 'no';
  const p = fitPc();
  return !p || fitsThere(m.bytes, p) !== 'no';
}
/** A size's mark for the linked PC picked under Fits ("✓ fits Worker PC"). */
function thereText(m) {
  const p = fitPc();
  if (!p || !m.bytes) return '';
  const f = fitsThere(m.bytes, p);
  const name = pcLabel(p);
  return f === 'ok' ? `✓ fits ${name}` : f === 'tight' ? `▲ tight on ${name}` : `✕ too big for ${name}`;
}
/** The Fits drop-down: All, This PC, then each linked PC (one that is off is listed, not pickable: its memory is not known). */
function drawFitOn() {
  const box = /** @type {HTMLSelectElement} */ ($('#mp-fit-on'));
  const all = linkedPcs();
  const opts = [['', 'All', false], ['here', 'This PC', false], ...all.map(p => [p.id, `${pcLabel(p)}${p.ram > 0 ? p.backupsOnly ? ' (backups only)' : '' : ' (off: its memory is not known)'}`, !(p.ram > 0)])];
  const sig = JSON.stringify(opts);
  if (box.dataset.sig !== sig) {
    box.dataset.sig = sig;
    box.replaceChildren(...opts.map(([value, text, off]) => el('option', { value, text, disabled: off })));
  }
  // A PC that went off (or was removed) since it was picked: Fits shows all again.
  if (mp.fitOn && mp.fitOn !== 'here' && !fitPc()) mp.fitOn = '';
  box.value = mp.fitOn;
}

/** True when no size filter is set (Fits my card and Fits count as one). */
const noFilter = () => !mp.f.minB && !mp.f.maxB && !mp.f.minGB && !mp.f.maxGB && !mp.card && !mp.fitOn;
const inB = p => (!mp.f.minB || p >= mp.f.minB * 0.95e9) && (!mp.f.maxB || p <= mp.f.maxB * 1.05e9);
const inGB = bytes => (!mp.f.minGB || bytes >= mp.f.minGB * 2 ** 30) && (!mp.f.maxGB || bytes <= mp.f.maxGB * 2 ** 30);
/** A size filter on an item whose figures are known: false only when a known figure is outside it. Unknown = hidden while a filter is set. */
function passes(params, sizes) {
  if (noFilter()) return true;
  if ((mp.f.minB || mp.f.maxB) && (params == null || !inB(params))) return false;
  if ((mp.f.minGB || mp.f.maxGB || mp.card || mp.fitOn) && !(sizes ?? []).some(sizeOk)) return false;
  return true;
}
/** A size ({bytes, card, fits}) inside the GB filter, with Fits my card ticked wholly on the card, and inside Fits. */
function sizeOk(m) {
  return inGB(m.bytes) && (!mp.card || m.card === 'ok') && fitsOn(m);
}
/** The size a row shows and downloads: the recommended one, or, with a filter set and the recommended one outside it, the biggest size inside it. */
function shownSize(s) {
  const u = s.models.find(m => m.name === s.usual) ?? s.models[0];
  if (noFilter() || sizeOk(u)) return u;
  return s.models.filter(sizeOk).sort((a, b) => b.bytes - a.bytes)[0] ?? u;
}
function filterText() {
  const r = (a, b, unit) => (a && b ? `${a} to ${b}${unit}` : a ? `${a}${unit} or more` : b ? `up to ${b}${unit}` : '');
  const p = fitPc();
  return [r(mp.f.minB, mp.f.maxB, 'B'), r(mp.f.minGB, mp.f.maxGB, ' GB download'), mp.card && mp.cards?.n ? `fits the ${cardWord()}` : '', mp.fitOn === 'here' ? 'fits this PC' : p ? `fits ${pcLabel(p)}` : ''].filter(Boolean).join(', ');
}

// ---- The download in progress: the button that started it turns into its progress ----

const jobFor = (repo, name) => (mp.job && mp.job.repo === repo && mp.job.name === name ? mp.job : null);
const busyNow = () => mp.job?.state === 'downloading';
/** In this PC's downloads list behind the one running (src/dlqueue.ts): it starts by itself when its turn comes. */
const pendingNow = (repo, name) => (mp.job?.pending ?? []).some(x => x.repo === repo && x.name === name);

/** What sits where a size's Download button was: the button, its progress (with Stop), or "On this PC". */
function sizeAction(repo, rev, m, primary) {
  return withTo(`hf|${repo}|${m.name}`, sizeHere(repo, rev, m, primary), { kind: 'chat', repo, rev, name: m.name, what: `${repo.split('/')[1]} ${shortQuant(m.name)}` }, m.bytes, primary);
}
/** Download to This PC (Hugging Face): the button, or the download's progress once it runs. */
function sizeHere(repo, rev, m, primary) {
  const j = jobFor(repo, m.name);
  if (m.have || j?.state === 'done') return el('span', { class: 'hint ok mp-have', text: j?.state === 'done' ? '✓ Downloaded and checked' : '✓ On this PC' });
  if (j?.state === 'downloading') {
    const pc = j.bytes ? Math.floor((j.got / j.bytes) * 100) : 0;
    return el('div', { class: 'dl-now', 'data-dl': `${repo}|${m.name}` },
      el('div', { class: 'dl-track', role: 'progressbar', 'aria-label': `Downloading ${m.name}`, 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(pc) }, el('span', { class: 'dl-fill', style: null })),
      el('span', { class: 'dl-text', text: `Downloading ${pc}% of ${MP_GB(j.bytes)}` }),
      el('button', { class: 'btn quiet', type: 'button', text: 'Stop', onclick: mpStop }));
  }
  if (pendingNow(repo, m.name)) return el('span', { class: 'hint mp-have', text: 'Pending in the downloads list: it starts when the one before it is done.' });
  const failed = j && (j.state === 'failed' || j.state === 'stopped');
  const btn = el('button', {
    class: `btn${primary && m.fits !== 'no' ? ' primary' : ''}`, type: 'button',
    text: failed ? `Download again · ${MP_GB(m.bytes)}` : `Download ${MP_GB(m.bytes)}`,
    title: busyNow() ? `Adds ${m.name} (${MP_GB(m.bytes)}) to the downloads list: it starts by itself when ${mp.job.name} is done.` : `Downloads ${m.name} (${MP_GB(m.bytes)}) from Hugging Face into TOMLIN's models folder. Each file is checked before it is kept.`,
    onclick: e => mpGet(repo, rev, m.name, e.currentTarget),
  });
  return failed ? el('div', { class: 'dl-now' }, btn, el('span', { class: j.state === 'failed' ? 'fault-line' : 'hint', text: j.state === 'failed' ? `It failed: ${j.error}` : 'Stopped. Download it again to carry on from where it stopped.' })) : btn;
}

// ---- Download's To list: This PC, or a linked PC that downloads the model itself ----

const TO_WHY = { off: ' (off)', backups: ' (backups only)', old: ' (update it first)' };
/** The PC a row downloads to: picked on it, else the PC picked under Fits; '' (This PC) unless that PC can take it now. */
function toOf(key) {
  const v = mp.to.get(key) ?? (fitPc() ? mp.fitOn : '');
  if (v === 'store') return mp.store ? 'store' : '';
  return v && (mp.net ?? []).some(p => p.id === v && !p.fetchCode) ? v : '';
}
/** A linked PC's name in the To list, as every page shows it (app.pcLabel). */
function toName(id) {
  const p = (mp.net ?? []).find(x => x.id === id);
  return p ? pcLabel(p) : 'that PC';
}
/** The linked PCs a model can go to, one row per box (the off system of a box whose other system answers is that PC). */
const netBoxes = () => (mp.net ?? []).filter(p => !app.pcIsTwin?.(p.id));
/** The To list under a Download: This PC, then each linked PC (one that cannot take a download now is listed, not pickable, with why). */
function toPick(key) {
  const pcs = netBoxes();
  // The Model store (Network page): kept there, never loaded from, on its drive with the most room or twice (Mirror).
  const store = mp.store && key.startsWith('hf|') ? el('option', { value: 'store', text: `Main model storage (${mp.store === 'mirror' ? 'Duplicate' : 'Extended'})` }) : null;
  if (!pcs.length && !store) return null;
  const sel = el('select', { 'aria-label': 'Download to', onchange: e => { mp.to.set(key, e.target.value); mpDraw(); } },
    el('option', { value: '', text: 'This PC' }),
    ...pcs.map(p => el('option', { value: p.id, disabled: !!p.fetchCode, text: `${toName(p.id)}${TO_WHY[p.fetchCode] ?? ''}`, title: p.fetch || '' })),
    store);
  sel.value = toOf(key);
  return el('label', { class: 'mp-to' }, el('span', { text: 'To' }), sel);
}
/** Torrent | Download on one line: beside the Download button (above its To list, when it has one). */
function withTorrent(get, torBtn) {
  if (!torBtn) return get ?? null;
  if (!get) return el('div', { class: 'mp-dl-line' }, torBtn);
  if (get.classList?.contains('mp-get') && get.firstChild) {
    const first = get.firstChild;
    const line = el('div', { class: 'mp-dl-line' }, torBtn);
    get.insertBefore(line, first);
    line.append(first);
    return get;
  }
  return el('div', { class: 'mp-dl-line' }, torBtn, get);
}
/** A Download with its To list: on This PC the button it had; on a linked PC, one that asks that PC to download it itself. */
function withTo(key, here, ask, bytes, primary) {
  const pick = toPick(key);
  if (!pick) return here;
  const to = toOf(key);
  if (!to) return el('div', { class: 'mp-get mp-get-row' }, here, pick);
  if (to === 'store') return el('div', { class: 'mp-get mp-get-row' }, storeBtn(ask, bytes, primary), pick);
  const name = toName(to);
  const btn = el('button', {
    class: `btn${primary ? ' primary' : ''}`, type: 'button', text: `Download ${MP_GB(bytes)} to ${name}`,
    title: `${name} downloads it itself, from the internet, into its own models folder: nothing passes through this PC. Models on my other PCs shows how far it is, with Stop.`,
    onclick: async e => {
      const b = e.currentTarget;
      b.disabled = true;
      b.textContent = 'Starting…';
      try {
        await api('/api/network/fetch', { pc: to, ...ask });
        b.textContent = `Downloading on ${name}`;
        app.openNet?.();
      } catch (error) {
        b.replaceWith(el('span', { class: 'fault-line', text: error.message }));
      }
    },
  });
  return el('div', { class: 'mp-get mp-get-row' }, btn, pick);
}

/** Keep in the Model store: each PC with a store drive downloads its copy itself; the downloads list shows how far. */
function storeBtn(ask, bytes, primary) {
  return el('button', {
    class: `btn${primary ? ' primary' : ''}`, type: 'button', text: `Keep ${MP_GB(bytes)} in Main model storage`,
    title: mp.store === 'mirror' ? 'Two copies, on two different PCs: each PC downloads its copy itself. The downloads button in the top bar shows how far each one is.' : 'One copy, on the Main model storage drive with the most room: that PC downloads it itself. The downloads button in the top bar shows how far it is.',
    onclick: async e => {
      const b = e.currentTarget;
      b.disabled = true;
      b.textContent = 'Adding…';
      try {
        const r = await api('/api/network/store-get', { repo: ask.repo, rev: ask.rev, name: ask.name, bytes });
        b.replaceWith(el('span', { class: 'hint', text: r.said }));
        app.refreshDownloads?.();
      } catch (error) {
        b.replaceWith(el('span', { class: 'fault-line', text: error.message }));
      }
    },
  });
}

// ---- Model runners: the NVIDIA (CUDA) one downloaded here, or sent to a linked PC with an NVIDIA card ----

/** A linked PC's reason it cannot take the runner now, in a word or two for the list. */
function runnerWord(why) {
  if (!why) return '';
  if (/already has it/.test(why)) return ' (has it)';
  if (/no NVIDIA card/.test(why)) return ' (no NVIDIA card)';
  if (/has no code for/.test(why)) return ' (card too old for it)';
  if (/driver/.test(why)) return ' (driver too old)';
  if (/older TOMLIN/.test(why)) return ' (update it first)';
  if (/Backups only/.test(why)) return ' (backups only)';
  if (/being used/.test(why)) return ' (in use)';
  return ' (off)';
}

/**
 * Send to a linked PC: the PCs listed (those that cannot take it now with why, and those that have it), and Send. Only
 * when this PC holds its files: one not here is downloaded here first, or on that PC itself. Nothing is taken off a
 * linked PC from here: that is for the file tools elsewhere.
 */
function runnerPick(r) {
  const pcs = mp.net ?? [];
  if (!pcs.length || !r.zips) return null;
  // Each linked PC says how each CUDA build is there; an older TOMLIN says only how its CUDA 12.4 one is.
  const there = p => (p.runner?.pins ? p.runner.pins[r.id] : r.id === 'llama-cuda' ? { state: p.runner?.cuda } : null);
  const whyOf = p => p.runnerWhys?.[r.id] ?? p.runnerWhy;
  const has = p => there(p)?.state === 'installed';
  const usable = p => !whyOf(p) || has(p);
  const chosen = pcs.find(p => p.id === mp.runnerTo.get(r.id) && usable(p)) ?? pcs.find(p => !whyOf(p)) ?? pcs.find(has);
  const sel = el('select', { 'aria-label': `Send ${r.name} to`, onchange: e => { mp.runnerTo.set(r.id, e.target.value); mpDraw(); } },
    ...pcs.map(p => el('option', { value: p.id, disabled: !usable(p), text: `${toName(p.id)}${runnerWord(whyOf(p))}${p.runner?.best === r.id && !has(p) ? ' (suits its card)' : ''}`, title: whyOf(p) || '' })));
  if (chosen) sel.value = chosen.id;
  const said = el('span', { class: 'hint', role: 'status' });
  // No linked PC can take it now: the list says so, and the line beside it says why (one PC) or where to look (several).
  if (!chosen) {
    sel.prepend(el('option', { value: '', text: 'No linked PC can take it now' }));
    sel.value = '';
    said.textContent = pcs.length === 1 ? whyOf(pcs[0]) : 'Open the list to see why for each PC.';
  }
  /** @type {HTMLButtonElement | null} */
  let btn = null;
  if (chosen && !has(chosen)) {
    const name = toName(chosen.id);
    btn = el('button', {
      class: 'btn', type: 'button', text: `Send to ${name}`,
      title: `Sends it to ${name} over your home network. ${name} checks every file against the build its own TOMLIN names before it unpacks it. Network shows how far it is, with Stop.`,
      onclick: async e => {
        const b = e.currentTarget;
        b.disabled = true;
        b.textContent = 'Starting…';
        try {
          await api('/api/network/runner', { pc: chosen.id, id: r.id });
          b.textContent = `Sending to ${name}`;
          app.openNet?.();
        } catch (error) {
          b.replaceWith(el('span', { class: 'fault-line', text: error.message }));
        }
      },
    });
  }
  return el('div', { class: 'mp-get mp-get-row' }, el('label', { class: 'mp-to' }, el('span', { text: 'Send to' }), sel), btn, said);
}

/** A linked PC's reason it cannot take a model sent to it now, in a word or two for the list. */
function sendWord(why) {
  if (!why) return '';
  if (/Accept models/.test(why)) return ' (does not accept models)';
  if (/older TOMLIN/.test(why)) return ' (update it first)';
  if (/being used/.test(why)) return ' (in use)';
  return ' (off)';
}

/**
 * Send a downloaded video model to a linked PC (all its files, checked there by size and SHA-256), so a Videographer can be
 * set up on a PC nobody sits at. The PCs listed say why one cannot take it now.
 */
function videoSendPick(x) {
  const pcs = netBoxes();
  // No other PC linked (once the network has answered): the row says why there is nothing to send to.
  if (!pcs.length) return mp.net ? el('p', { class: 'hint mp-send-none', text: 'Send to: no other PC is linked to this one yet. Link one with Add another PC, then send it there.' }) : null;
  const whyOf = p => p.sendVideo ?? p.send ?? '';
  const chosen = pcs.find(p => p.id === mp.videoTo?.get(x.id) && !whyOf(p)) ?? pcs.find(p => !whyOf(p));
  mp.videoTo ??= new Map();
  const sel = el('select', { 'aria-label': `Send ${x.short} to`, onchange: e => { mp.videoTo.set(x.id, e.target.value); mpDraw(); } },
    ...pcs.map(p => el('option', { value: p.id, disabled: !!whyOf(p), text: `${toName(p.id)}${sendWord(whyOf(p))}`, title: whyOf(p) })));
  const said = el('span', { class: 'hint', role: 'status' });
  if (!chosen) {
    sel.prepend(el('option', { value: '', text: 'No linked PC can take it now' }));
    sel.value = '';
    said.textContent = pcs.length === 1 ? whyOf(pcs[0]) : 'Open the list to see why for each PC.';
    return el('div', { class: 'mp-get' }, el('label', { class: 'mp-to' }, el('span', { text: 'Send to' }), sel), said);
  }
  sel.value = chosen.id;
  const name = toName(chosen.id);
  const btn = el('button', {
    class: 'btn', type: 'button', text: `Send ${MP_GB(x.bytes)} to ${name}`,
    title: `Sends every file of it to ${name} over your home network. ${name} checks each file by size and SHA-256 and keeps it in its own models folder. Network shows how far it is, with Stop.`,
    onclick: async e => {
      const b = e.currentTarget;
      b.disabled = true;
      b.textContent = 'Starting…';
      try {
        await api('/api/network/send', { pc: chosen.id, kind: 'video', model: x.id });
        b.textContent = `Sending to ${name}`;
        app.openNet?.();
      } catch (error) {
        b.replaceWith(el('span', { class: 'fault-line', text: error.message }));
      }
    },
  });
  return el('div', { class: 'mp-get' }, el('label', { class: 'mp-to' }, el('span', { text: 'Send to' }), sel), btn, said);
}

/**
 * A runner row's buttons: Download (a CUDA one only with an NVIDIA card here, a ROCm one with an AMD card; a Vulkan one for
 * any card) or Remove (CUDA and ROCm only: Vulkan may have come with TOMLIN) on this PC, and Send to a linked PC (CUDA only).
 */
function runnerButtons(r) {
  if (r.device !== 'cuda' && r.device !== 'vulkan' && r.device !== 'rocm') return null;
  const parts = [];
  const g = r.getting;
  if (g && !g.done && !g.error) {
    const pc = g.bytes ? Math.floor((g.got / g.bytes) * 100) : 0;
    parts.push(el('div', { class: 'dl-now', 'data-dl': `runner|${r.id}` },
      el('div', { class: 'dl-track', role: 'progressbar', 'aria-label': `Downloading ${r.name}`, 'aria-valuenow': String(pc) }, el('span', { class: 'dl-fill', 'data-w': String(pc) })),
      el('span', { class: 'dl-text', text: `${g.checking ? 'Checking' : 'Downloading'} ${pc}% of ${MP_GB(g.bytes)}` }),
      el('button', { class: 'btn quiet', type: 'button', text: 'Stop', onclick: async e => { const b = e.currentTarget; try { await api('/api/runtimes/stop', { id: r.id }); } catch (error) { b.replaceWith(el('span', { class: 'fault-line', text: `Not stopped: ${error.message}` })); return; } mpLoad(); } })));
  } else if ((r.device === 'cuda' || r.device === 'rocm') && (r.installed || r.zips)) {
    parts.push(el('button', {
      class: 'btn quiet', type: 'button', text: r.installed ? 'Remove from this PC' : 'Remove its files from this PC',
      title: r.installed ? `Takes the ${r.device === 'rocm' ? 'AMD (ROCm)' : 'NVIDIA'} runner off this PC (and its kept files): models run on the graphics chip (Vulkan) again from their next load.` : `Deletes the ${MP_GB(r.bytes)} of files kept here for sending to another PC.`,
      onclick: async e => {
        const b = /** @type {HTMLButtonElement} */ (e.currentTarget);
        // Asked first, in a box beside the button: the runner can be downloaded again, but that is a big download.
        const ask = el('span', { class: 'mp-ask', hidden: true });
        b.after(ask);
        const go = await askHere(ask, r.installed ? `Take the ${r.name} runner off this PC?` : `Delete the ${MP_GB(r.bytes)} of ${r.name} files kept here?`, r.installed ? 'Remove it' : 'Delete the files', 'Keep it');
        ask.remove();
        if (!go) return;
        b.disabled = true;
        try {
          await api('/api/runtimes/remove', { id: r.id });
        } catch (error) {
          e.target.replaceWith(el('span', { class: 'fault-line', text: error.message }));
          return;
        }
        mpLoad();
      },
    }));
  }
  if (!r.installed && !r.why && !(g && !g.done && !g.error)) {
    parts.push(el('button', {
      class: 'btn', type: 'button', text: `Download ${MP_GB(r.bytes)}`,
      title: `Downloads it from the ${r.engine === 'sd' ? 'stable-diffusion.cpp' : 'llama.cpp'} release on GitHub, checks each file by SHA-256 and unpacks it for this PC. The next model loaded uses it.`,
      onclick: async e => {
        e.currentTarget.disabled = true;
        e.currentTarget.textContent = 'Starting…';
        try {
          await api('/api/runtimes/get', { id: r.id });
        } catch (error) {
          e.target.replaceWith(el('span', { class: 'fault-line', text: error.message }));
          return;
        }
        mpLoad();
      },
    }));
  }
  // Sending between PCs: the CUDA chat runners, and the CUDA picture and video one (a Videographer on a linked PC needs it).
  const pick = r.device === 'cuda' && (r.engine === 'llama' || r.engine === 'sd') ? runnerPick(r) : null;
  if (pick) parts.push(pick);
  return parts.length ? el('div', { class: 'mp-get' }, ...parts) : null;
}

/** The first-run test (public/runnercheck.js), again whenever wanted: the chat card runners only, in the left column beside See more. */
function runnerTest(r) {
  return r.engine === 'llama' && r.installed && app.openRunnerCheck
    ? el('button', { class: 'btn quiet mp-left-btn', type: 'button', text: 'Test the runners on this PC', title: 'Loads the smallest chat model that fits the card on each graphics runner here, asks three short questions, and keeps the first that passes (about 2 to 6 minutes).', onclick: () => app.openRunnerCheck() })
    : null;
}

/** What a runner row says under its name. */
function runnerMore(r) {
  if (r.device === 'vulkan') return r.installed ? [] : [`For any graphics card (AMD, Intel or NVIDIA): ${r.engine === 'sd' ? 'pictures' : 'chat'} on the card instead of the CPU.`, ...(r.getting?.error ? [`✕ ${r.getting.error}`] : []), `Licence: ${r.licence}.`];
  if (r.device === 'rocm') {
    const more = ['For AMD Radeon cards (llama.cpp\'s ROCm build). Auto keeps the graphics chip (Vulkan) runner first; the speed finder tries this one too, and recommends it for a model it runs faster. A card it has no code for fails the runner test, and stays on Vulkan.'];
    if (r.why) more.push(r.why);
    if (r.check) more.push(r.check.state === 'passed' ? `✓ Passed the runner test on this PC (${new Date(r.check.at).toLocaleDateString([], { day: 'numeric', month: 'short' })}).` : `✕ Failed the runner test on this PC: ${r.check.why} Auto does not use it here until a new test passes.`);
    if (r.getting?.error) more.push(`✕ ${r.getting.error}`);
    more.push(`Licence: ${r.licence}.`);
    return more;
  }
  if (r.device !== 'cuda') return r.installed ? [] : [`To install it, close TOMLIN and run: npm run fetch -- ${r.id}`];
  const more = [
    r.engine !== 'llama' ? 'For NVIDIA cards from the GTX 10 series (Pascal) on, with code made for each up to the RTX 50 series: usually faster than the graphics chip (Vulkan) runner. Auto uses it once it is here.'
      : r.cuda === '13.4' ? 'For NVIDIA cards from the RTX 20 and GTX 16 series on, with code made for RTX 30, 40 and 50 cards. Not for GTX 10 series (Pascal) cards or older.'
        : 'For NVIDIA cards, older ones too (GTX 750 and newer): RTX 30 and 40 cards have code made for them, other cards have it compiled at their first start.',
  ];
  if (r.engine === 'llama' && r.best) more.push(r.installed ? '★ The one that suits this PC\'s card: Auto starts models on it.' : '★ The one that suits this PC\'s card.');
  else if (r.engine === 'llama' && r.installed && !r.why) more.push('Auto uses the CUDA build that suits the card first; the speed finder tries this one too, and recommends it for a model it runs faster.');
  if (r.why) more.push(r.why);
  if (r.check) more.push(r.check.state === 'passed' ? `✓ Passed the runner test on this PC (${new Date(r.check.at).toLocaleDateString([], { day: 'numeric', month: 'short' })}).` : `✕ Failed the runner test on this PC: ${r.check.why} Auto does not use it here until a new test passes.`);
  if (r.getting?.error) more.push(`✕ ${r.getting.error}`);
  if (r.zips) more.push(`Its files (${MP_GB(r.bytes)}) are kept here for sending to another PC.`);
  more.push(`Licence: ${r.licence}.`);
  return more;
}

/** The progress bars and percentages on the page, moved on without drawing the list again (a click is never lost). */
function mpPaintJob() {
  const j = mp.job;
  if (!j || j.state !== 'downloading') return;
  const pc = j.bytes ? Math.floor((j.got / j.bytes) * 100) : 0;
  for (const box of document.querySelectorAll(`[data-dl="${CSS.escape(`${j.repo}|${j.name}`)}"]`)) {
    /** @type {HTMLElement} */ (box.querySelector('.dl-fill')).style.width = `${pc}%`;
    /** @type {Element} */ (box.querySelector('.dl-track')).setAttribute('aria-valuenow', String(pc));
    /** @type {Element} */ (box.querySelector('.dl-text')).textContent = `Downloading ${pc}% of ${MP_GB(j.bytes)}`;
  }
  const top = $('#mp-job .dl-fill');
  if (top) top.style.width = `${pc}%`;
  const line = $('#mp-job .dl-text');
  if (line) line.textContent = `Downloading ${j.name}: ${pc}% of ${MP_GB(j.bytes)}`;
}

/**
 * What the list is drawn from, with the progress of each download still going left out: while only the bars move it
 * stays the same, and the list is not drawn again (an open choice stays open, a fault written in a row stays).
 */
function mpShape() {
  const going = o => (o && !o.done && !o.error ? 'going' : o);
  const d = mp.data;
  const dls = list => (list ?? []).map(x => ({ ...x, download: going(x.download) }));
  const runners = list => (list ?? []).map(r => ({ ...r, getting: going(r.getting) }));
  return JSON.stringify([d && { ...d, image: dls(d.image), helpers: dls(d.helpers), video: dls(d.video), runtimes: runners(d.runtimes) }, runners(mp.runners), mp.cards]);
}

/** The bars of the picture, video, helper and runner downloads still going, moved on in place. */
function mpPaintDownloads() {
  const d = mp.data;
  const going = [
    ...[...(d?.image ?? []), ...(d?.helpers ?? [])].map(x => [`/api/downloads|${x.id}`, x.download]),
    ...(d?.video ?? []).map(x => [`/api/videomodels|${x.id}`, x.download]),
    ...(mp.runners ?? d?.runtimes ?? []).map(r => [`runner|${r.id}`, r.getting]),
  ].filter(([, g]) => g && !g.done && !g.error);
  for (const [key, g] of going) {
    const pc = g.bytes ? Math.floor((g.got / g.bytes) * 100) : 0;
    for (const box of document.querySelectorAll(`[data-dl="${CSS.escape(key)}"]`)) {
      const fill = /** @type {HTMLElement | null} */ (box.querySelector('.dl-fill'));
      if (fill) fill.style.width = `${pc}%`;
      box.querySelector('.dl-track')?.setAttribute('aria-valuenow', String(pc));
      const text = box.querySelector('.dl-text');
      if (text) text.textContent = `${g.checking ? 'Checking' : 'Downloading'} ${pc}% of ${MP_GB(g.bytes)}`;
    }
  }
}

/** The download card at the top of the page: stays in view while the list scrolls. */
function mpJobCard() {
  const box = $('#mp-job');
  const j = mp.job;
  $('#mp-stop').hidden = true;
  if (!j) return void box.replaceChildren();
  box.className = `mp-job${j.state === 'downloading' ? ' on' : j.state === 'done' ? ' done' : ''}`;
  const pc = j.bytes ? Math.floor((j.got / j.bytes) * 100) : 0;
  if (j.state === 'downloading') {
    box.replaceChildren(
      el('span', { class: 'dl-text', text: `Downloading ${j.name}: ${pc}% of ${MP_GB(j.bytes)}${j.waiting ? ` · ${j.waiting} more in the downloads list` : ''}` }),
      el('div', { class: 'dl-track', 'aria-hidden': 'true' }, el('span', { class: 'dl-fill' })),
      el('button', { class: 'btn quiet', type: 'button', text: 'Stop', onclick: mpStop }),
      // The models folder's drive had no room: which drive it went to instead, and why.
      j.said ? el('span', { class: 'hint', text: j.said }) : '');
    /** @type {HTMLElement} */ (box.querySelector('.dl-fill')).style.width = `${pc}%`;
  } else if (j.state === 'done') {
    // Done: it stands out (a green box), with a button straight to the staff to give it to.
    box.replaceChildren(el('span', { class: 'mp-done-text', text: `✓ ${j.name} is downloaded and checked. Assign this to a staff, or pick it in a chat.` }),
      app.seeAllStaff ? el('button', { class: 'btn primary', type: 'button', text: 'Edit staff', title: 'Opens All staff: press Edit beside someone, then Works on, to give them this model', onclick: () => app.seeAllStaff() }) : '',
      j.said ? el('span', { class: 'hint', text: j.said }) : '');
  } else {
    box.replaceChildren(el('span', { class: j.state === 'failed' ? 'fault-line' : 'hint', text: j.state === 'stopped' ? `${j.name}: stopped. Download it again to carry on from where it stopped.` : `${j.name}: the download failed. ${j.error}` }),
      // A file of its name already here and not it: Fix now opens the card with both files (dlclash.js).
      j.state === 'failed' && j.clash && j.id && app.fixClash ? el('button', { class: 'btn primary', type: 'button', text: 'Fix now', onclick: () => app.fixClash?.(j.id) }) : '');
  }
}

async function mpGet(repo, rev, name, btn) {
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Starting…';
  }
  try {
    mpSetJob(await api('/api/chatmodels/get', { repo, rev, name }));
    app.refreshDownloads?.();
  } catch (e) {
    // Not enough room: Free up space opens with the numbers (the error carries `room`).
    const free = e.data?.room ? app.cleanupButton(e.data.room) : null;
    if (btn) btn.replaceWith(el('span', { class: 'fault-line', text: e.message }), ...(free ? [' ', free] : []));
    else $('#mp-job').replaceChildren(el('span', { class: 'fault-line', text: e.message }), ...(free ? [' ', free] : []));
  }
}
async function mpStop() {
  mpSetJob(await api('/api/chatmodels/stop', {}).catch(() => mp.job));
}

/** A new view of the download: the list is drawn again only when its state changes; while it runs, only the bars move. */
function mpSetJob(j) {
  const was = mp.job ? `${mp.job.repo}|${mp.job.name}|${mp.job.state}` : '';
  mp.job = j;
  clearTimeout(mp.timer);
  const now = j ? `${j.repo}|${j.name}|${j.state}` : '';
  if (now !== was) {
    // A finished download is on this PC now: its sizes are read again so every row says so.
    if (j?.state === 'done' && j.repo) {
      delete mp.sizes[j.repo];
      mpLoad().then(() => loadModels()).catch(() => undefined);
    }
    mpJobCard();
    mpDraw();
  } else {
    mpPaintJob();
  }
  if (j?.state === 'downloading') mp.timer = setTimeout(async () => mpSetJob(await api('/api/chatmodels/get').catch(() => mp.job)), 1000);
}

// ---- Every model as one item ----

/** Every model as one item: what it is, two short lines, the rest under "See more", its state and its button. */
function mpItems() {
  const d = mp.data;
  if (!d) return [];
  const items = [];
  // A video model downloads through its own door (src/server/videomodels.ts); the rest through /api/downloads.
  const downloadBtn = (x, door = '/api/downloads') => {
    const dl = x.download;
    const moving = dl && !dl.done && !dl.error;
    if (x.installed) return null;
    if (moving) {
      const pc = Math.floor((dl.got / dl.bytes) * 100);
      return el('div', { class: 'dl-now', 'data-dl': `${door}|${x.id}` },
        el('div', { class: 'dl-track', role: 'progressbar', 'aria-label': `Downloading ${x.name}`, 'aria-valuenow': String(pc) }, el('span', { class: 'dl-fill', 'data-w': String(pc) })),
        el('span', { class: 'dl-text', text: `${dl.checking ? 'Checking' : 'Downloading'} ${pc}% of ${MP_GB(dl.bytes)}` }),
        el('button', { class: 'btn quiet', type: 'button', text: 'Stop', onclick: async e => { const b = e.currentTarget; try { await api(`${door}/stop`, { id: x.id }); } catch (error) { b.replaceWith(el('span', { class: 'fault-line', text: `Not stopped: ${error.message}` })); return; } mpLoad(); } }));
    }
    return el('button', { class: 'btn', type: 'button', text: `Download ${MP_GB(door === '/api/videomodels' && x.missing ? x.missing : x.bytes)}`, onclick: async e => { e.currentTarget.disabled = true; e.currentTarget.textContent = 'Starting…'; try { await api(`${door}/start`, { id: x.id }); } catch (error) { e.target.replaceWith(el('span', { class: 'fault-line', text: error.message }), ...(error.data?.room ? [' ', app.cleanupButton(error.data.room)] : [])); return; } mpLoad(); } });
  };
  const regState = x => {
    const dl = x.download;
    if (x.installed) return '✓ On this PC';
    if (dl?.error) return `✕ ${dl.error}`;
    return '';
  };
  for (const x of d.image) {
    const more = [`Licence: ${x.licence}`];
    if (x.nonCommercial) more.push('▲ Non-commercial licence: not for a business website or blog.');
    if (x.hardwareFit) more.push(`${x.hardwareFit.level === 'ok' ? '✓' : x.hardwareFit.level === 'slow' ? '▲' : '✕'} ${x.hardwareFit.text}`);
    items.push({ id: `image:${x.id}`, kind: 'image', modes: x.modes ?? [], name: x.name.replace(/\s*\(.*\)$/, ''), tag: (/\((.*)\)$/.exec(x.name) ?? [])[1] ?? '', about: x.about ?? '', more, warn: x.nonCommercial || x.hardwareFit?.level === 'no', state: regState(x), button: withTo(`img|${x.id}`, downloadBtn(x), { kind: 'image', id: x.id, what: x.name.replace(/\s*\(.*\)$/, '') }, x.bytes, true), bytes: x.bytes });
  }
  // Video models (a Videographer's): the fits guide for this PC's card, with what each needs (an estimate until measured).
  for (const x of d.video ?? []) {
    const more = [`Licence: ${x.licence}`, `From ${x.source.replace(/^https:\/\//, '')}.`, `${x.fit === 'Fits' ? '✓' : x.fit === 'Tight fit' ? '▲' : '✕'} ${x.fit ?? 'Card not known'}: ${x.fitLine}`];
    items.push({ id: `video:${x.id}`, kind: 'video', name: x.short, tag: x.fit ?? '', about: x.about ?? '', more, warn: x.fit === 'Not enough memory', state: regState(x), button: x.installed ? videoSendPick(x) : downloadBtn(x, '/api/videomodels'), bytes: x.bytes });
  }
  for (const x of d.helpers) items.push({ id: `helper:${x.id}`, kind: 'helper', name: x.name, tag: '', about: x.about ?? '', more: [`Licence: ${x.licence}`], state: regState(x), button: downloadBtn(x), bytes: x.bytes });
  for (const c of d.chat) items.push({ id: `chat:${c.id}`, kind: 'chat', name: c.name, tag: MP_GB(c.bytes), about: c.where === 'ollama' ? 'From Ollama\'s models (the file stays where Ollama keeps it).' : c.where === 'other' ? 'From your other models folder (models-folder.txt); the file stays there.' : 'In TOMLIN\'s models folder.', more: [`File: ${c.id}`, cardText(c)].filter(Boolean), state: '✓ On this PC', button: null, params: paramsFromName(c.name), bytes: c.bytes, card: c.card ?? null, moe: !!c.moe, caps: c.caps ?? null, toolGroup: c.toolGroup ?? null });
  for (const r of mp.runners ?? d.runtimes) items.push({ id: `runner:${r.id}`, kind: 'runner', name: r.name, tag: '', about: `${r.installed ? 'Installed: it runs the models.' : `Not on this PC (${MP_GB(r.bytes)}).`}${r.video ? ' It makes pictures and video clips.' : ''}`, more: runnerMore(r), state: r.installed ? '✓ Installed' : 'Not installed', button: runnerButtons(r), left: runnerTest(r) });
  // A pointer to the newer llama.cpp runners (Manage updates): they are installed and taken away there, not here.
  items.push({ id: 'runner:latest', kind: 'runner', name: 'Newer llama.cpp runners', tag: '', about: 'A newer build of the chat runner, straight from llama.cpp\'s GitHub, for a model the runners listed here cannot read yet: under Manage updates.', more: ['Checked by its SHA-256 as these are, but not tried by TOMLIN\'s maker. Go back there takes it away again.'], state: '', button: el('button', { class: 'btn quiet', type: 'button', text: 'Open Manage updates', onclick: () => app.openUpdateInstall?.() }) });
  for (const p of POPULAR) items.push({ id: `popular:${p.repo}`, kind: 'popular', name: p.name, tag: 'Suggested', about: p.about, more: [`From huggingface.co/${p.repo}.`], repo: p.repo });
  return items;
}

/** On this PC now (Installed / Not installed): a model found here (its own folder or another), or a suggestion one of whose sizes is downloaded. */
const onThisPc = x => (x.kind === 'popular' ? !!mp.sizes[x.repo]?.models?.some(m => m.have) : /^✓/.test(x.state ?? ''));

const inCat = (x, cat) => (cat === 'chat' ? x.kind === 'chat' || x.kind === 'popular' : x.kind === cat);
/** In any ticked category (none ticked: every model). */
const inCats = x => !mp.cats.size || [...mp.cats].some(c => inCat(x, c));
/** Hugging Face's chat models belong in the list: no category ticked, or Chat models. */
const hfInCats = () => !mp.cats.size || mp.cats.has('chat');

/** A Hugging Face model's line under its name: "9B · Q4_K_M 5.6 GB · ✓ fits this PC", read before anything is pressed. */
function hfLine(x) {
  const s = mp.sizes[x.repo];
  const params = s?.params ?? x.params ?? paramsFromName(x.repo.split('/')[1]) ?? paramsFromName(x.name);
  if (!s || s.busy) return `${params ? `${paramsText(params)} · ` : ''}Reading its sizes on Hugging Face…`;
  if (s.error) return `${params ? `${paramsText(params)} · ` : ''}Its sizes could not be read: ${s.error}`;
  const u = rowSize(x, s);
  return [params ? paramsText(params) : '', `${shortQuant(u.name)} ${MP_GB(u.bytes)}${u.name === recName(x, s) && s.models.length > 1 ? ' - recommended' : ''}`, fitsText(u.fits), cardText(u), thereText(u)].filter(Boolean).join(' · ');
}
/**
 * The file a row was picked for: a Recommended for this PC row's own, or, for any other row of a repo that is one of
 * those picks, the pick's, so both rows offer and mark the same size (they share one list of sizes, mp.more).
 */
const pickFile = x => x.file ?? mp.rec?.picks?.find(p => p.repo === x.repo)?.file ?? '';
/** A row's picked file among the repo's sizes (its name without .gguf, in any case), or null. */
const ownSize = (x, s) => (pickFile(x) ? s.models.find(m => m.name.toLowerCase() === pickFile(x).replace(/\.gguf$/i, '').toLowerCase()) ?? null : null);
/** A size inside the size filters set (all of them, with none set). */
const inFilters = m => noFilter() || sizeOk(m);
/**
 * The size a row offers: the file it was picked for (pickFile: its size and speed line are that file's) when it is here,
 * else a size of it here already inside the filters (no second download), else the picked file when the filters let it
 * in, else the usual size (shownSize); a row not picked for this PC, the usual size.
 */
function rowSize(x, s) {
  const own = ownSize(x, s);
  if (!own) return shownSize(s);
  if (own.have) return own;
  return s.models.find(m => m.have && inFilters(m)) ?? (inFilters(own) ? own : shownSize(s));
}
/**
 * The size marked "recommended" in a row and in its list of sizes: the file it was picked for, else the usual one. A
 * picked file the filters leave out (and not here) is not offered, so no size is marked.
 */
const recName = (x, s) => (o => (!o ? s.usual : o.have || inFilters(o) ? o.name : ''))(ownSize(x, s));
/** The hint under See more: the size recommended for this row, and why. */
function sizeHint(x, s) {
  const own = ownSize(x, s);
  if (own) return `${shortQuant(own.name)} is the size picked for this PC.`;
  if (!s.usual) return '';
  if (/q4_k_m/i.test(s.usual)) return 'Q4_K_M is recommended: about a quarter of the full size, little loss.';
  return `${shortQuant(s.usual)} is recommended for this model: smaller sizes lose more, bigger ones need more memory.`;
}
/** "Qwen3.5-9B-Q4_K_M" -> "Q4_K_M": the size's own name, when the file names one. */
const shortQuant = name => ([...name.matchAll(/(?:^|[-_.])((?:UD-)?(?:I?Q\d(?:_[A-Z0-9]+)*|F16|BF16|F32|MXFP4\w*|NVFP4\w*))(?=$|[-_.])/gi)].at(-1)?.[1].toUpperCase() ?? name);

/** A Hugging Face model row: its sizes, Download (the recommended size, one press), and every size folded away. */
function hfRow(x) {
  const s = mp.sizes[x.repo];
  const ready = s && !s.busy && !s.error;
  const u = ready ? rowSize(x, s) : null;
  const open = mp.open.has(x.id);
  const others = ready && s.models.length > 1;
  const side = el('div', { class: 'model-side' });
  // Torrent sits beside Download (Torrent | Download), as the other way to get the same model.
  const torBtn = u?.have ? null : el('button',{ class: 'btn quiet', type: 'button', 'aria-expanded': String(tor.open.has(x.repo)), text: tor.open.has(x.repo) ? 'Hide torrent' : 'Torrent', title: 'Asks Pirate Face whether this model can be fetched by torrent, with the qBittorrent app on this PC', onclick: () => torToggle(x.repo) });
  const get = withTorrent(u ? sizeAction(x.repo, s.rev, u, true) : null, torBtn);
  if (get) side.append(get);
  const row = el('article', { class: `model-row mp-row${u?.fits === 'no' ? ' wont-fit' : ''}` },
    el('div', { class: 'mp-text' },
      el('div', { class: 'mp-name' }, el('b', { text: x.name }), x.tag ? el('span', { class: 'mp-tag', text: x.tag }) : null, ...toolMarks({ ...x, caps: capsOfItem(x) })),
      el('p', { class: 'mp-size', text: hfLine(x) }),
      // Its kind of model (its GGUF's architecture) is one no chat runner here reads: still listed, and the way to a newer one.
      s?.notYet ? el('p', { class: 'mp-size mp-notyet' }, `▲ Not compatible yet: needs a newer llama.cpp (its kind, "${s.arch}", is not one this PC's runners read). `,
        el('button', { class: 'link', type: 'button', text: 'Newer llama.cpp runners', title: 'Opens Manage updates, where a newer llama.cpp runner can be installed from llama.cpp\'s GitHub.', onclick: () => app.openUpdateInstall?.() })) : null,
      el('p', { class: `mp-about${open ? ' open' : ''}`, text: x.about }),
      el('div', { class: 'mp-links' },
        others ? el('button', { class: 'link', type: 'button', 'aria-expanded': String(mp.more.has(x.repo)), 'data-key': `mp-sizes|${x.repo}`, text: mp.more.has(x.repo) ? 'Hide the sizes' : `Available in (${s.models.length}) sizes.`, onclick: () => { if (mp.more.has(x.repo)) mp.more.delete(x.repo); else mp.more.add(x.repo); mpDrawKeep(); } }) : null,
        el('button', { class: 'link mp-more-btn', type: 'button', 'aria-expanded': String(open), 'data-key': `mp-more|${x.id}`, onclick: () => { if (open) mp.open.delete(x.id); else mp.open.add(x.id); mpDrawKeep(); } }, el('span', { class: 'mp-i', 'aria-hidden': 'true', text: 'i' }), open ? ' See less' : ' See more')),
      open ? el('div', { class: 'mp-more' },
        el('p', { class: 'hint mp-src' }, `${ready ? `Licence: ${s.licence}. ` : ''}From huggingface.co/${x.repo}. `,
          el('a', { class: 'btn mp-hf-link', href: `https://huggingface.co/${x.repo}`, target: '_blank', rel: 'noopener noreferrer', text: 'Open on Hugging Face' })),
        ready && sizeHint(x, s) ? el('p', { class: 'hint', text: sizeHint(x, s) }) : null) : null),
    side);
  const out = [row];
  if (tor.open.has(x.repo)) out.push(torBox(x.repo));
  if (others && mp.more.has(x.repo)) out.push(mpSizes(x.repo, x.name, recName(x, s)));
  return out;
}

// ---- Get by torrent: Pirate Face's torrent of a model, fetched by the qBittorrent app on this PC (src/server/torrents.ts) ----

/**
 * open: repos whose torrent box shows; look[repo]: Pirate Face's answer ({busy} | {error} | {listed, seeders, models}); data:
 * /api/torrents; tracker[repo]: the seeding tracker typed and not saved yet (the box is drawn again every 2 s while a
 * torrent fetches).
 */
const tor = { open: new Set(), look: /** @type {Record<string, any>} */ ({}), data: /** @type {any} */ (null), timer: 0, tracker: /** @type {Record<string, string>} */ ({}) };

async function torToggle(repo) {
  if (tor.open.has(repo)) {
    tor.open.delete(repo);
    return mpDraw();
  }
  tor.open.add(repo);
  if (!tor.look[repo] || tor.look[repo].error) tor.look[repo] = { busy: true };
  mpDraw();
  const [look, data] = await Promise.all([
    tor.look[repo].busy ? api('/api/torrents/look', { repo }).catch(e => ({ error: e.message })) : tor.look[repo],
    api('/api/torrents').catch(() => tor.data),
  ]);
  tor.look[repo] = look;
  torSet(data);
}

/** A new view of the torrents: the open boxes are drawn again, and asked again every 2 s while one is fetching. */
function torSet(data) {
  tor.data = data;
  // The keyboard stays where it was (the tracker box, a button) and keeps what was typed.
  for (const box of document.querySelectorAll('[data-tor]')) {
    const id = box.getAttribute('data-tor') ?? '';
    const fresh = /^(image|helper|video):/.test(id) ? torModelBox(id) : torBox(id);
    if (box.parentElement) keepPlace(box.parentElement, () => box.replaceWith(fresh));
    else box.replaceWith(fresh);
  }
  clearTimeout(tor.timer);
  if (data?.list?.some(x => ['adding', 'downloading', 'checking'].includes(x.state)) && tor.open.size) {
    tor.timer = setTimeout(async () => {
      // Away from the Models page: not asked (mpLoad asks again on the way back).
      if (homeUi.view !== 'models') return;
      const before = (tor.data?.list ?? []).filter(x => x.state === 'done').length;
      const now = await api('/api/torrents').catch(() => tor.data);
      // One became whole and checked: the models list reads it again so it shows as on this PC.
      if ((now?.list ?? []).filter(x => x.state === 'done').length > before) { loadModels().catch(() => undefined); mpLoad().catch(() => undefined); }
      torSet(now);
    }, 2000);
  }
}

async function torGet(repo, name, btn) {
  btn.disabled = true;
  btn.textContent = 'Adding to qBittorrent…';
  try {
    torSet(await api('/api/torrents/get', { repo, name }));
  } catch (e) {
    btn.replaceWith(el('span', { class: 'fault-line', text: e.message }));
  }
}

/** One size's line in the torrent box: Get by torrent, or how far qBittorrent is. */
function torLine(repo, name, bytes) {
  const x = (tor.data?.list ?? []).filter(y => y.repo === repo && y.name === name).at(-1);
  const label = `${shortQuant(name)}${bytes ? ` ${MP_GB(bytes)}` : ''}`;
  let side;
  if (x?.state === 'done') side = el('span', { class: 'hint ok', text: '✓ Downloaded by torrent and checked. It seeds while qBittorrent runs.' });
  else if (x?.state === 'checking') side = el('span', { class: 'hint', text: 'Checking each file against Pirate Face…' });
  else if (x?.state === 'adding') side = el('span', { class: 'hint', text: 'Getting the file list from the swarm…' });
  else if (x?.state === 'downloading') {
    const pc = Math.floor((x.progress ?? 0) * 100);
    side = el('span', { class: 'hint', text: `Downloading ${pc}%${x.bytes ? ` of ${MP_GB(x.bytes)}` : ''} · ${x.seeds} seeds · ${MP_GB(x.speed)}/s${/^(paused|stopped)/i.test(x.qbState) ? ' · paused in qBittorrent' : ''}` });
  } else {
    side = el('button', { class: 'btn', type: 'button', text: x?.state === 'failed' ? 'Get by torrent again' : 'Get by torrent', title: 'qBittorrent downloads only this size into TOMLIN\'s models folder; pause, stop or slow it in qBittorrent at any time', disabled: tor.data?.qb?.state !== 'ok', onclick: e => torGet(repo, name, e.currentTarget) });
    if (x?.state === 'failed') side = el('div', { class: 'dl-now' }, side, el('span', { class: 'fault-line', text: x.error }));
  }
  return el('div', { class: 'job-remote' }, el('span', { text: label }), side);
}

/** The torrent box under a Hugging Face row: qBittorrent's state, the seeding tracker, Pirate Face's seeds and each size. */
function torBox(repo) {
  const box = el('div', { class: 'mp-files', 'data-tor': repo });
  const d = tor.data;
  const l = tor.look[repo];
  if (d?.qb && d.qb.state !== 'ok') box.append(el('p', { class: 'fault-line', text: `Torrents need the qBittorrent app with its Web UI on. ${d.qb.words}` }));
  if (d && !d.tracker) {
    const input = el('input', { type: 'text', placeholder: 'http://tracker.pirateface.co:6970/…/announce', 'aria-label': 'Your Pirate Face seeding tracker', size: '50', 'data-key': `tor-tracker:${repo}`, value: tor.tracker[repo] ?? '', oninput: () => { tor.tracker[repo] = input.value; } });
    box.append(el('p', { class: 'hint' }, 'Your Pirate Face seeding tracker (optional: seeding counts for you). Copy it from your Pirate Face account. ', input, ' ',
      // The button is kept before the await: e.currentTarget is null once the answer comes, and the refusal was lost.
      el('button', { class: 'btn quiet', type: 'button', text: 'Save', onclick: async e => { const b = /** @type {HTMLElement} */ (e.currentTarget); try { await api('/api/torrents/tracker', { url: input.value }); delete tor.tracker[repo]; torSet(await api('/api/torrents')); } catch (error) { b.replaceWith(el('span', { class: 'fault-line', text: error.message })); } } })));
  }
  if (!l || l.busy) return box.append(el('p', { class: 'hint', text: 'Asking Pirate Face…' })), box;
  if (l.error) return box.append(el('p', { class: 'fault-line', text: l.error })), box;
  if (!l.listed) return box.append(el('p', { class: 'hint', text: 'Pirate Face has no torrent for this model. Use Download (Hugging Face).' })), box;
  box.append(el('p', { class: 'hint', text: `Pirate Face: ${l.seeders} seeds, ${l.leechers} downloading. Each file is checked against Pirate Face's SHA-256 when it is whole.` }));
  const sizes = mp.sizes[repo]?.models ?? [];
  for (const name of l.models) box.append(torLine(repo, name, sizes.find(m => m.name === name)?.bytes ?? 0));
  return box;
}

/**
 * All of a repo's sizes, smallest first ("Qwen3.5 0.8B Q4_K_M 0.5 GB - recommended"): each with whether it fits and its own
 * Download. `rec`: the size marked recommended (a recommended row's own file; else the usual one).
 */
function mpSizes(repo, name, rec = mp.sizes[repo].usual) {
  const s = mp.sizes[repo];
  const box = el('div', { class: 'mp-files' }, el('p', { class: 'hint', text: 'Smaller sizes lose more; bigger ones need more memory.' }));
  for (const m of s.models) {
    box.append(el('div', { class: `job-remote${m.name === rec ? ' mp-pick' : ''}` },
      el('div', { class: 'mp-size-text' }, el('span', { text: `${name} ${shortQuant(m.name)} ${MP_GB(m.bytes)}${m.name === rec ? ' - recommended' : ''}` }),
        el('span', { class: 'hint', text: [fitsText(m.fits), cardText(m), thereText(m)].filter(Boolean).join(' · ') })),
      sizeAction(repo, s.rev, m, false)));
  }
  return box;
}

/** The tool test (Test its tools, src/server/tooltest.ts): the one running or last run here, asked every 2 s while it runs. */
const mpTest = { job: /** @type {any} */ (null), timer: 0, said: '' };
async function mpTestPoll() {
  clearTimeout(mpTest.timer);
  // Away from the Models page: not asked (mpLoad follows a running test again on the way back).
  if (homeUi.view !== 'models') return;
  try {
    mpTest.job = (await api('/api/tool-test')).job;
  } catch (e) {
    mpTest.said = e.message;
  }
  if (mpTest.job?.state === 'running') mpTest.timer = setTimeout(mpTestPoll, 2000);
  // Done: the model's new tool mark comes with the model list.
  else if (mpTest.job) await mpLoad();
  mpDraw();
}
async function mpTestStart(id) {
  mpTest.said = '';
  try {
    mpTest.job = (await api('/api/tool-test/start', { id })).job;
  } catch (e) {
    mpTest.said = e.message;
  }
  void mpTestPoll();
}
/** Under a chat model on this PC: Test its tools, and how the test is going or what it found. */
function mpTestLine(x) {
  const id = x.id.slice('chat:'.length);
  const j = mpTest.job;
  const mine = j?.model === id;
  const running = j?.state === 'running';
  const parts = mine && j.results?.length ? el('ul', { class: 'mp-test-parts' }, ...j.results.map(r => el('li', { class: r.passed ? 'ok' : 'warn-line', text: `${r.passed ? '✓' : '✕'} ${r.name}${r.passed ? '' : `: ${r.why}`}` }))) : null;
  return el('div', { class: 'mp-test' },
    mine && running ? el('button', { class: 'link', type: 'button', text: 'Stop the test', onclick: async () => { await api('/api/tool-test/stop', {}).catch(() => {}); void mpTestPoll(); } })
      : el('button', { class: 'link', type: 'button', disabled: running, title: 'Asks it eight short tasks with made-up files, a made-up web page, a command and a screen (nothing on this PC is changed), and marks it Basic tools, Full tools or No tools from what it does. A ninth task is handed over as a lead model hands one to a helper, and marks it Good helper or Not a helper; how often its tool calls broke is kept too. A few minutes; it loads the model if it is not loaded, then puts this PC back as it was.', text: 'Test its tools', onclick: () => mpTestStart(id) }),
    mine ? el('span', { class: 'hint', role: 'status', text: running ? j.now : j.said }) : null,
    mine && !running && mpTest.said ? el('span', { class: 'warn-line', text: mpTest.said }) : null,
    parts);
}

/**
 * Recommended for this PC: up to three chat models picked for this PC's card and RAM (src/recommend.ts). Over the list,
 * while nothing is searched or filtered, a See recommendations button with the line about this PC beside it; it opens
 * the Recommended for this PC window, where each pick is a Hugging Face row with its Download, as in the list. The
 * window is drawn again with the page (sizes read, a download started) while it is open.
 */
function mpRecDraw(show) {
  const box = $('#mp-rec');
  const r = mp.rec;
  const has = !!r?.picks?.length;
  box.hidden = !show || !has;
  if (box.hidden) box.replaceChildren();
  else {
    // The button is made once and kept, so the keyboard stays on it while the page is drawn again.
    if (!box.querySelector('.mp-rec-open')) {
      box.replaceChildren(
        el('button', { class: 'btn mp-rec-open', id: 'mp-rec-open', type: 'button', 'aria-haspopup': 'dialog', text: 'See recommendations', title: 'Opens the models picked for this PC\'s graphics card and memory', onclick: mpRecOpen }),
        el('span', { class: 'hint mp-rec-line' }));
    }
    /** @type {HTMLElement} */ (box.querySelector('.mp-rec-line')).textContent = r.line;
  }
  const dlg = /** @type {HTMLDialogElement | null} */ ($('#mp-rec-dlg'));
  if (dlg?.open && has) keepPlace(dlg, () => mpRecFill(dlg));
}

/** The inside of the Recommended for this PC window: the line about this PC, the picks' rows, and Close. */
function mpRecFill(dlg) {
  const r = mp.rec;
  dlg.replaceChildren(el('div', { class: 'help-body finder mp-rec-body' },
    el('h2', { id: 'mp-rec-title', text: 'Recommended for this PC' }),
    el('p', { class: 'hint', text: r.line }),
    ...r.picks.flatMap(p => hfRow({ id: `rec:${p.repo}`, kind: 'popular', name: p.name, tag: p.label, about: `${p.line} ${p.about}`, more: [], repo: p.repo, file: p.file })),
    el('div', { class: 'team-actions' }, el('button', { class: 'btn', type: 'button', text: 'Close', onclick: () => dlg.close() }))));
}

/** See recommendations: the window opens over the page; Close or Esc shuts it, and the keyboard goes back to the button. */
function mpRecOpen() {
  const dlg = /** @type {HTMLDialogElement | null} */ ($('#mp-rec-dlg'));
  if (!dlg || !mp.rec?.picks?.length) return;
  mpRecFill(dlg);
  dlg.onclose = () => $('#mp-rec-open')?.focus();
  if (!dlg.open) dlg.showModal();
}

/** Whether Recommended for this PC shows over the list: nothing searched, filtered or ticked that narrows the list. */
function mpRecWanted() {
  return !mp.importing && !mp.q.trim() && noFilter() && !mp.terms.size && !mp.moe && !mp.caps.size && !mp.torOnly && mp.show !== 'only' && mp.tools === 'any' && hfInCats();
}

/** The page drawn again once it has been read; before that, only Recommended for this PC (it is asked for first). */
function mpDrawReady() {
  if (mp.ready) mpDraw();
  else mpRecDraw(mpRecWanted());
}

function mpRow(x) {
  if (x.repo) return hfRow(x);
  const open = mp.open.has(x.id);
  const moreId = `mp-more-${x.id.replace(/[^a-z0-9]/gi, '-')}`;
  const full = [x.about, ...x.more].filter(Boolean).join('\n');
  const toggle = x.more.length || x.about.length > 140
    ? el('button', { class: 'link mp-more-btn', type: 'button', 'aria-expanded': String(open), 'aria-controls': moreId, 'data-key': `mp-more|${x.id}`, title: full, onclick: () => { if (open) mp.open.delete(x.id); else mp.open.add(x.id); mpDrawKeep(); } }, el('span', { class: 'mp-i', 'aria-hidden': 'true', text: 'i' }), open ? ' See less' : ' See more')
    : null;
  const row = el('article', { class: `model-row mp-row${x.warn ? ' wont-fit' : ''}` },
    el('div', { class: 'mp-text' },
      el('div', { class: 'mp-name' }, el('b', { text: x.name }), x.tag ? el('span', { class: 'mp-tag', text: x.tag }) : null, ...(x.kind === 'chat' || x.kind === 'popular' ? toolMarks({ ...x, caps: capsOfItem(x) }) : [])),
      el('p', { class: `mp-about${open ? ' open' : ''}`, text: x.about, title: open ? '' : full }),
      open ? el('div', { class: 'mp-more', id: moreId }, ...x.more.map(t => el('p', { class: t.startsWith('▲') || t.startsWith('✕') ? 'warn-line' : 'hint', text: t }))) : null,
      x.left ? el('div', { class: 'mp-left-line' }, toggle, x.left) : toggle,
      // A picture, helper or video model not here yet: its files may be on Pirate Face (each matched by checksum).
      x.kind === 'chat' && x.id.startsWith('chat:') ? mpTestLine(x) : null),
    el('div', { class: 'model-side' }, x.state ? el('span', { class: 'hint', text: x.state }) : null,
      // A picture, helper or video model not here yet: Torrent beside its Download (its files are matched by checksum).
      withTorrent(x.button, torKind(x) ? el('button',{ class: 'btn quiet', type: 'button', 'aria-expanded': String(tor.open.has(x.id)), text: tor.open.has(x.id) ? 'Hide torrent' : 'Torrent', title: 'Asks Pirate Face whether this model\'s files can be fetched by torrent, with the qBittorrent app on this PC', onclick: () => torModelToggle(x.id) }) : null)));
  return torKind(x) && tor.open.has(x.id) ? [row, torModelBox(x.id)] : [row];
}

/**
 * Torrents ticked with nothing typed: a picked list, as Suggested is for Hugging Face. Repo names are from TOMLIN's
 * Hugging Face list (9 Dec 2026); whether Pirate Face has each, and its seeds, is asked only when its button is pressed.
 * `image`: a picture model of TOMLIN's own list (its files are matched to torrents one by one).
 */
const TOR_PICKS = /** @type {[string, [string, string][]][]} */ ([
  ['Coding', [
    ['unsloth/Qwen3-Coder-30B-A3B-Instruct-GGUF', 'Qwen3 Coder 30B-A3B: the steady coder, fast for its size.'],
    ['unsloth/GLM-4.7-Flash-GGUF', 'GLM-4.7 Flash: strong at code and tools.'],
    ['unsloth/Qwen3.8-27B-GGUF', 'Qwen3.8 27B: the most downloaded new Qwen; code and writing.'],
    ['unsloth/gpt-oss-20b-GGUF', 'gpt-oss 20B: OpenAI\'s open model; good tools, small.'],
    ['ISTA-DASLab/Qwen3.8-Flash-Next-GSQ-RCO-Coder-GGUF', 'Qwen3.8 Flash Next Coder: large, for a big-memory PC.'],
  ]],
  ['Writing', [
    ['unsloth/Mistral-Small-3.2-24B-Instruct-2506-GGUF', 'Mistral Small 3.2 24B: clear, natural writing.'],
    ['unsloth/gemma-4-12b-it-GGUF', 'Gemma 4 12B: warm writer, fits most PCs.'],
    ['unsloth/gemma-4-26B-A4B-it-GGUF', 'Gemma 4 26B-A4B: the larger Gemma 4, a mixture of experts.'],
  ]],
  ['Mixture of experts', [
    ['unsloth/Qwen4-35B-A3B-GGUF', 'Qwen 4 35B-A3B: the newest Qwen (needs the llama.cpp b12977 runner).'],
    ['unsloth/Qwen3.6-35B-A3B-GGUF', 'Qwen3.6 35B-A3B: big knowledge, fast for its size.'],
    ['unsloth/Qwen3-Next-80B-A3B-Instruct-GGUF', 'Qwen3 Next 80B-A3B: wants a lot of RAM.'],
    ['unsloth/LFM2.5-24B-A2B-GGUF', 'LFM2.5 24B-A2B: Liquid\'s quick mixture of experts.'],
    ['unsloth/DeepSeek-V4.1-Flash-1017-GGUF', 'DeepSeek V4.1 Flash: very large; for the cluster.'],
  ]],
  ['Pictures', [
    ['image:realvisxl-v5-lightning', 'RealVisXL V5 Lightning: photoreal SDXL, 1024 px in 5 steps.'],
    ['image:flux2-klein-4b', 'FLUX.2 Klein 4B: fast, takes reference pictures.'],
    ['image:qwen-image-2.1-turbo', 'Qwen-Image 2.1 Turbo: readable text in pictures, 8 steps.'],
  ]],
  ['Abliterated (refusals taken out)', [
    ['huihui-ai/Huihui-Qwen3.6-35B-A3B-abliterated-MTP-GGUF', 'Qwen3.6 35B-A3B, abliterated.'],
    ['huihui-ai/Huihui-Qwen3.8-27B-abliterated-GGUF', 'Qwen3.8 27B, abliterated.'],
    ['mradermacher/Huihui-GLM-4.7-Flash-abliterated-GGUF', 'GLM-4.7 Flash, abliterated.'],
  ]],
]);

/** The picked list's rows: each with Get by torrent (Pirate Face is asked when it is pressed). */
function torPickRows() {
  const out = /** @type {HTMLElement[]} */ ([el('p', { class: 'hint', text: 'A picked list. Pirate Face is asked about a model only when you press its button; to look for any other model, type its name in Search models and press Search.' })]);
  for (const [group, picks] of TOR_PICKS) {
    out.push(el('h3', { class: 'mp-hf-head', text: group }));
    for (const [ref, about] of picks) {
      const image = ref.startsWith('image:');
      const m = image ? (mp.data?.image ?? []).find(x => `image:${x.id}` === ref) : null;
      if (image && !m) continue;
      const have = image && m.installed;
      const open = tor.open.has(ref);
      out.push(el('article', { class: 'model-row mp-row' },
        el('div', { class: 'mp-text' },
          el('div', { class: 'mp-name' }, el('b', { text: image ? m.name.replace(/\s*\(.*\)$/, '') : ref.split('/')[1].replace(/-GGUF$/i, '') }), el('span', { class: 'mp-tag', text: image ? 'Picture model' : ref.split('/')[0] })),
          el('p', { class: 'mp-about', text: about })),
        el('div', { class: 'model-side' },
          have ? el('span', { class: 'hint ok', text: '✓ On this PC' })
            : el('button', { class: `btn${open ? ' quiet' : ''}`, type: 'button', 'aria-expanded': String(open), text: open ? 'Hide' : 'Get by torrent…', onclick: () => (image ? torModelToggle(ref) : torToggle(ref)) }))));
      if (open && !have) out.push(image ? torModelBox(ref) : torBox(ref));
    }
  }
  return out;
}

/** Torrents ticked: Pirate Face's search for the words typed (one ask per search), with seeds and Get by torrent. */
const torFind = { key: '', busy: false, found: /** @type {any[]} */ ([]), error: '' };
/** Asks Pirate Face for the words typed, once per search (Torrents ticked, or Available as torrent); redraws when it answers. */
function torAsk(q) {
  const key = JSON.stringify([q.toLowerCase(), [...mp.terms].sort()]);
  if (torFind.key === key) return;
  Object.assign(torFind, { key, busy: true, found: [], error: '' });
  api('/api/torrents/search', { q, terms: [...mp.terms] })
    .then(r => { if (torFind.key === key) Object.assign(torFind, { busy: false, found: r.found ?? [] }); })
    .catch(e => { if (torFind.key === key) Object.assign(torFind, { busy: false, error: e.message }); })
    .finally(() => { if (torFind.key === key && (mp.cats.has('torrents') || mp.torOnly)) mpDraw(); });
  if (!tor.data) api('/api/torrents').then(d => { tor.data = d; }).catch(() => undefined);
}
function torSearchRows() {
  const q = mp.q.trim();
  const out = /** @type {HTMLElement[]} */ ([el('h3', { class: 'mp-hf-head', text: 'Torrents on Pirate Face' })]);
  if (!q) return [...out, ...torPickRows()];
  torAsk(q);
  if (torFind.busy) return [...out, el('p', { class: 'hint', text: 'Asking Pirate Face…' })];
  if (torFind.error) return [...out, el('p', { class: 'fault-line', text: torFind.error })];
  if (!torFind.found.length) return [...out, el('p', { class: 'hint', text: `Pirate Face has no torrent matching "${q}".` })];
  for (const f of torFind.found) {
    const gguf = f.format === 'gguf';
    const open = tor.open.has(f.repo);
    out.push(el('article', { class: 'model-row mp-row' },
      el('div', { class: 'mp-text' },
        el('div', { class: 'mp-name' }, el('b', { text: f.repo.split('/')[1] }), el('span', { class: 'mp-tag', text: f.repo.split('/')[0] })),
        el('p', { class: 'mp-size', text: `${f.seeders} seeds · ${f.format.toUpperCase() || 'files'}${f.kind ? ` · ${f.kind}` : ''}` }),
        gguf ? null : el('p', { class: 'hint', text: 'Not a GGUF chat model: TOMLIN runs picture and video models from its own list (Picture models, Video models), where each has its own Get by torrent.' })),
      el('div', { class: 'model-side' },
        gguf ? el('button', { class: `btn${open ? ' quiet' : ''}`, type: 'button', 'aria-expanded': String(open), text: open ? 'Hide' : 'Get by torrent…', onclick: () => torToggle(f.repo) }) : null,
        el('a', { class: 'btn quiet', href: `https://pirateface.co/${f.repo}`, target: '_blank', rel: 'noopener noreferrer', text: 'Open on Pirate Face' }))));
    if (open) out.push(torBox(f.repo));
  }
  return out;
}

/** A picture, helper or video model that is not on this PC yet. */
const torKind = x => ['image', 'helper', 'video'].includes(x.kind) && !/^✓/.test(x.state ?? '');
/** The model's id in TOMLIN's list, from its row's id ("image:flux2-klein-4b"). */
const regIdOf = rowId => rowId.slice(rowId.indexOf(':') + 1);

async function torModelToggle(rowId) {
  if (tor.open.has(rowId)) {
    tor.open.delete(rowId);
    return mpDraw();
  }
  tor.open.add(rowId);
  if (!tor.look[rowId] || tor.look[rowId].error) tor.look[rowId] = { busy: true };
  mpDraw();
  const [look, data] = await Promise.all([
    tor.look[rowId].busy ? api('/api/torrents/model-look', { id: regIdOf(rowId) }).catch(e => ({ error: e.message })) : tor.look[rowId],
    api('/api/torrents').catch(() => tor.data),
  ]);
  tor.look[rowId] = look;
  torSet(data);
}

/** The torrent box under a picture or video model: what Pirate Face has of its files, and Get by torrent or its progress. */
function torModelBox(rowId) {
  const box = el('div', { class: 'mp-files', 'data-tor': rowId });
  const d = tor.data;
  const l = tor.look[rowId];
  if (d?.qb && d.qb.state !== 'ok') box.append(el('p', { class: 'fault-line', text: `Torrents need the qBittorrent app with its Web UI on. ${d.qb.words}` }));
  if (!l || l.busy) return box.append(el('p', { class: 'hint', text: 'Asking Pirate Face about each of its files…' })), box;
  if (l.error) return box.append(el('p', { class: 'fault-line', text: l.error })), box;
  const lines = (d?.list ?? []).filter(y => y.model === regIdOf(rowId));
  const open = lines.filter(y => ['adding', 'downloading', 'checking'].includes(y.state));
  if (lines.length) {
    for (const y of lines) {
      const pc = Math.floor((y.progress ?? 0) * 100);
      const said = y.state === 'done' ? '✓ Downloaded by torrent and checked.' : y.state === 'failed' ? `It failed: ${y.error}` : y.state === 'checking' ? 'Checking against Pirate Face…' : y.state === 'adding' ? 'Getting the file list from the swarm…' : `Downloading ${pc}%${y.bytes ? ` of ${MP_GB(y.bytes)}` : ''} · ${y.seeds} seeds`;
      box.append(el('div', { class: 'job-remote' }, el('span', { text: y.repo }), el('span', { class: y.state === 'failed' ? 'fault-line' : 'hint', text: said })));
    }
  }
  if (open.length) return box;
  if (!l.found) return box.append(el('p', { class: 'hint', text: 'Pirate Face has none of its files. Use Download (Hugging Face).' })), box;
  box.append(el('p', { class: 'hint', text: `Pirate Face has ${l.found} of the ${l.missing} files it still needs (${MP_GB(l.bytes)}): ${l.seeds.map(s => `${s.repo} ${s.seeders} seeds`).join(', ')}. Each file is saved where TOMLIN looks for it and checked against its SHA-256.` }));
  if (l.not.length) return box.append(el('p', { class: 'hint', text: `Not on Pirate Face: ${l.not.join(', ')}. Use Download for this model.` })), box;
  box.append(el('button', { class: 'btn', type: 'button', text: 'Get by torrent', disabled: d?.qb?.state !== 'ok', title: 'qBittorrent downloads only this model\'s files; pause, stop or slow it in qBittorrent at any time', onclick: async e => {
    const b = e.currentTarget;
    b.disabled = true;
    b.textContent = 'Adding to qBittorrent…';
    try {
      torSet(await api('/api/torrents/model-get', { id: regIdOf(rowId) }));
    } catch (error) {
      b.replaceWith(el('span', { class: 'fault-line', text: error.message }));
    }
  } }));
  return box;
}

/**
 * Every typed word at the start of a word in the row, in any order: "all" does not find "small" or "Installed", and
 * "llama 3b" finds Llama 3.2 3B. A number may start a word straight after letters ("3.5" finds Qwen3.5).
 */
function mpMatches(x, q) {
  const text = `${x.name} ${x.tag} ${x.about} ${x.more.join(' ')}`.toLowerCase();
  return q.split(/\s+/).every(w => new RegExp(`(?:^|[^a-z0-9]|(?<=[a-z])(?=\\d))${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(text));
}

/** The list's heading: the words or the ticked categories, then each other filter ("Chat models, up to 2B, Abliterated"). */
function mpTitle(q, filtering) {
  const cats = [...mp.cats].map(c => CAT_NAME[c]).join(' + ');
  return [
    q ? `Search: "${mp.q.trim()}"` : cats || (filtering || mp.caps.size || mp.tools !== 'any' ? 'Chat models' : 'All models'),
    q ? cats : '',
    filtering ? filterText() : '',
    [...mp.terms].map(t => TERM_NAME[t]).join(' or '),
    mp.moe ? "Mixture-of-experts" : '',
    mp.torOnly ? 'Available as torrent' : '',
    [...mp.caps].filter(c => c !== 'tools' || mp.tools !== 'file').map(c => CAP_NAME[c]).join(' or '),
    mp.tools !== 'any' ? `Tools: ${toolLevelText(mp.tools)}` : '',
    { only: 'installed only', hide: 'not installed yet' }[mp.show] ?? '',
  ].filter(Boolean).join(', ');
}

/** What Size orders by: the download (a suggestion: its recommended size, once read); unknown goes last. */
const sizeOf = x => (x.kind === 'popular' ? (s => (s?.models?.length ? shownSize(s).bytes : null))(mp.sizes[x.repo]) : x.bytes) ?? null;
/** The list in the order picked (as it comes when none is). */
function mpOrdered(items) {
  const [by, dir] = mp.order.split('-');
  if (!by) return items;
  const k = dir === 'desc' ? -1 : 1;
  return [...items].sort((a, b) => {
    if (by === 'name') return k * a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
    const x = sizeOf(a);
    const y = sizeOf(b);
    return Number(x == null) - Number(y == null) || k * ((x ?? 0) - (y ?? 0));
  });
}
const ORDER_WORDS = { 'size-asc': 'smallest first', 'size-desc': 'largest first', 'name-asc': 'A to Z', 'name-desc': 'Z to A' };
/** The two order buttons: pressed shows which way it runs now; pressed again, the other way. */
function mpOrderButtons(importing) {
  $('#mp-order').hidden = importing;
  const [by, dir] = mp.order.split('-');
  for (const b of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('#mp-order [data-order]'))) {
    const on = b.dataset.order === by;
    b.setAttribute('aria-pressed', String(on));
    b.textContent = b.dataset.order === 'size' ? (on ? (dir === 'desc' ? 'Size: largest first' : 'Size: smallest first') : 'Size') : on && dir === 'desc' ? 'Z to A' : 'A to Z';
    b.title = b.dataset.order === 'size'
      ? `Order by size${on ? `: ${dir === 'desc' ? 'largest' : 'smallest'} first now. Press again for ${dir === 'desc' ? 'smallest' : 'largest'} first` : ', smallest first (press again for largest first)'}`
      : `Order by name${on ? `: ${dir === 'desc' ? 'Z to A' : 'A to Z'} now. Press again for ${dir === 'desc' ? 'A to Z' : 'Z to A'}` : ', A to Z (press again for Z to A)'}`;
  }
}

/** mpDraw after a press in the list: the keyboard goes back to the new copy of the button pressed (by its data-key). */
function mpDrawKeep() {
  // A press in the Recommended for this PC window: its own copy of the button (a Suggested row of the same repo has the
  // same data-key in the list behind it).
  const dlg = /** @type {HTMLDialogElement | null} */ ($('#mp-rec-dlg'));
  keepPlace(dlg?.open ? dlg : document.body, mpDraw);
}

function mpDraw() {
  mp.shape = mpShape();
  mpNav();
  const q = mp.q.trim().toLowerCase();
  // "all": every model here, whatever the category, and every chat model on Hugging Face below them.
  const every = q === 'all';
  const filtering = !noFilter();
  // A size filter is about chat models: picture models, helpers and runners have no "B".
  const items = mpOrdered(mpItems().filter(x => {
    if ((filtering || mp.caps.size || mp.tools !== 'any') && x.kind !== 'chat' && x.kind !== 'popular') return false;
    if (!toolLevelPass({ ...x, caps: capsOfItem(x) }, mp.tools)) return false;
    if (mp.moe && !isMoeItem(x)) return false;
    if (!capsPass(capsOfItem(x))) return false;
    if (q && !every && !mpMatches(x, q)) return false;
    if (!inCats(x)) return false;
    if (mp.terms.size && ![...mp.terms].some(t => mpMatches(x, t))) return false;
    if (mp.show !== 'all' && (mp.show === 'only') !== onThisPc(x)) return false;
    if (!filtering) return true;
    if (x.kind === 'popular') {
      const s = mp.sizes[x.repo];
      return passes(s?.params ?? paramsFromName(x.name), s?.models);
    }
    return passes(x.params, [x]);
  }));
  // Import models: the page is the two tiles (Download, Connect), not a list.
  const importing = mp.importing && !q && !filtering && !mp.terms.size && !mp.moe && !mp.caps.size;
  mpOrderButtons(importing);
  $('#mp-import').setAttribute('aria-current', String(importing));
  for (const b of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('#mp-show [data-show]'))) b.setAttribute('aria-pressed', String(b.dataset.show === mp.show));
  $('#mp-heading').textContent = importing ? 'Import from another folder' : mpTitle(q, filtering);
  // Also shown while a box holds a size that is not used (the message is up), so there is a way out.
  $('#mp-filter-clear').hidden = !filtering && !mp.fBad;
  $('#mp-folder-box').hidden = !importing;
  const list = $('#mp-list');
  list.hidden = importing;
  mpRecDraw(mpRecWanted());
  // Torrents ticked: Pirate Face's models matching the search, each with its seeds and Get by torrent.
  if (mp.cats.has('torrents') && !importing) return void list.replaceChildren(...torSearchRows());
  // Available as torrent: what Pirate Face has for the words typed (the picked list with nothing typed).
  if (mp.torOnly && !importing) {
    const typed = mp.q.trim();
    if (!typed || every) return void list.replaceChildren(el('h3', { class: 'mp-hf-head', text: 'Available as torrent' }), ...torPickRows());
    torAsk(typed);
    if (torFind.busy) return void list.replaceChildren(el('p', { class: 'hint', text: 'Asking Pirate Face which of these have a torrent…' }));
    if (torFind.error) return void list.replaceChildren(el('p', { class: 'fault-line', text: torFind.error }));
  }
  const torRepos = mp.torOnly ? new Set(torFind.found.map(f => f.repo.toLowerCase())) : null;
  const torHas = repo => !torRepos || (!!repo && torRepos.has(String(repo).toLowerCase()));
  const parts = [];
  if (torRepos && !torRepos.size) parts.push(el('p', { class: 'hint', text: `Pirate Face has no torrent matching "${mp.q.trim()}". Untick Available as torrent to see every model.` }));
  // Tools on Basic or Full lists only models a tools test (or a published score) put there: with none, say so and offer them all.
  const showAll = () => {
    mp.tools = 'any';
    mpDraw();
  };
  if (!items.length && !importing && (mp.tools === 'basic' || mp.tools === 'full')) {
    parts.push(el('p', { class: 'hint' }, `None of these has passed a tools test yet (Tools: ${toolLevelText(mp.tools)} lists only those). `,
      el('button', { class: 'link', type: 'button', text: 'Show all', onclick: showAll }), ', then press Test its tools on one.'));
  } else if (!items.length && !importing) parts.push(el('p', { class: 'hint', text: q || filtering || mp.terms.size || mp.moe || mp.caps.size || mp.cats.size ? 'Nothing on this PC or in the suggestions matches.' : mp.show === 'only' ? 'None of these is on this PC.' : mp.show === 'hide' ? 'Every one of these is on this PC already.' : 'Nothing here yet.' }));
  for (const x of items) if (torHas(x.repo)) parts.push(...mpRow(x));
  // Hugging Face rows have no test or score behind them (Not tested at best), so a Basic or Full filter leaves them out.
  if ((q || filtering || mp.terms.size || mp.moe || mp.caps.size) && (mp.tools === 'any' || mp.tools === 'file') && hfInCats()) parts.push(...mpHfRows(items, torHas));
  list.replaceChildren(...parts);
  for (const f of /** @type {NodeListOf<HTMLElement>} */ (list.querySelectorAll('.dl-fill[data-w]'))) f.style.width = `${f.dataset.w}%`;
  mpPaintJob();
}

// ---- Hugging Face: every GGUF chat model matching the words and sizes, a page at a time ----

const hfKey = () => JSON.stringify([mp.q.trim(), mp.f, [...mp.terms].sort(), mp.moe, [...mp.caps].sort(), mp.card, fitAsk(), mp.order, mp.list?.scannedAt ?? null]);
/** Fits as the search asks it: 'here', or the linked PC's memory (the server judges each size with the same sum). */
const fitAsk = () => (mp.fitOn === 'here' ? 'here' : (p => (p ? { ram: p.ram, vram: p.vram ?? 0 } : undefined))(fitPc()));

const MP_DAY = iso => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const MP_WHEN = iso => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

/** The line under the search: "File list from 5 Oct 2026." with Rescan Hugging Face (or the scan's progress and Stop). */
function mpListLine() {
  const l = mp.list;
  const line = $('#mp-hf-list');
  if (!l) return line.replaceChildren();
  const btn = (text, path) => el('button', { class: 'link', type: 'button', text, onclick: async () => { mp.list = await api(path, {}).catch(e => ({ ...mp.list, error: e.message })); mpListLine(); mpListWatch(); } });
  if (l.scanning) {
    return line.replaceChildren(`Scanning Hugging Face: ${l.scanning.read.toLocaleString()} models read, ${l.scanning.kept.toLocaleString()} chat models kept so far… `, btn('Stop', '/api/hflist/stop'));
  }
  line.title = l.scannedAt ? `${l.count.toLocaleString()} chat models on Hugging Face, scanned ${MP_WHEN(l.scannedAt)}` : '';
  if (l.scannedAt) line.replaceChildren(`File list from ${MP_DAY(l.scannedAt)}. `, btn('Rescan Hugging Face', '/api/hflist/scan'));
  else line.replaceChildren('No Hugging Face list on this PC yet: each search asks Hugging Face. ', btn('Scan Hugging Face', '/api/hflist/scan'), ' (about 70 MB, a minute or two).');
  if (l.error) line.append(el('span', { class: 'fault-line mp-list-fault', text: ` ${l.error}` }));
}

/** While a scan runs, its progress is asked for each second; when it ends, the search is asked again on the new list. */
function mpListWatch() {
  clearTimeout(mp.listTimer);
  if (!mp.list?.scanning) return;
  mp.listTimer = setTimeout(async () => {
    const was = mp.list.scannedAt;
    mp.list = await api('/api/hflist').catch(() => mp.list);
    mpListLine();
    if (mp.list.scanning) return mpListWatch();
    if (mp.list.scannedAt !== was) {
      mpDraw();
      mpHfSearch(true);
    }
  }, 1000);
}

/** A search also asks Hugging Face: GGUF chat models matching the words and sizes, not only the suggestions. */
/** @param {any[]} shown @param {(repo: string) => boolean} [torHas] */
function mpHfRows(shown, torHas = _repo => true) {
  const hf = mp.hf;
  const every = /^all$/i.test(mp.q.trim());
  const total = hf.key === hfKey() && hf.total != null ? `: ${hf.total.toLocaleString()} chat model${hf.total === 1 ? '' : 's'} on the list match` : '';
  /** @type {HTMLElement[]} */
  const out = [el('h3', { class: 'mp-hf-head', id: 'mp-hf-head', tabindex: '-1', text: `On Hugging Face${total || ` (${every ? 'every chat model' : 'chat models'})`}, ${mp.order ? `${hf.pageOrder ? 'each page ' : ''}${ORDER_WORDS[mp.order]}` : 'most downloaded first'}${hf.key === hfKey() && hf.page ? `, page ${hf.page + 1}` : ''}` })];
  if (hf.key !== hfKey() || hf.busy) return [...out, el('p', { class: 'hint', text: 'Searching Hugging Face and reading each model\'s sizes…' })];
  if (hf.error) return [...out, el('p', { class: 'fault-line', text: hf.error }), mpPager()].filter(Boolean);
  const have = new Set(shown.map(x => x.repo).filter(Boolean));
  const found = hf.found.filter(f => !have.has(f.repo) && torHas(f.repo) && (mp.show === 'all' || (mp.show === 'only') === onThisPc({ kind: 'popular', repo: f.repo })));
  const tips = `${mp.q.trim() && !every ? ' Try fewer or other words (for example llama 3b, or mistral)' : ''}${!noFilter() ? `${mp.q.trim() && !every ? ', or' : ' Try'} a wider size` : ''}${(mp.q.trim() && !every) || !noFilter() ? '.' : ''}`;
  if (!found.length && !hf.note) out.push(el('p', { class: 'hint', text: hf.next ? 'Nothing to show on this page. Next has more.' : hf.page ? `No more on Hugging Face.${tips}` : `Nothing on Hugging Face matches.${tips}` }));
  for (const f of found) {
    out.push(...hfRow({ id: `hf:${f.repo}`, name: f.repo.split('/')[1].replace(/-GGUF$/i, ''), tag: f.repo.split('/')[0], about: `${f.downloads.toLocaleString()} downloads on Hugging Face. Not checked by TOMLIN: read the licence before using it for work.`, more: [`From huggingface.co/${f.repo}.`], repo: f.repo, params: f.params }));
  }
  // Hugging Face turned this PC away part-way (429): the page says so, and Next carries on from there.
  if (hf.note) out.push(el('p', { class: 'fault-line', text: hf.note }));
  return [...out, mpPager()].filter(Boolean);
}

/**
 * Previous, the page numbers reached so far, Next. Hugging Face hands out the next page only from the one before it,
 * so a page is reached by walking to it; the numbers already walked go straight back.
 */
function mpPager() {
  const hf = mp.hf;
  if (!hf.page && !hf.next) return null;
  const go = i => () => mpHfAsk(hf.key, i, true);
  return el('nav', { class: 'g-shelves mp-pager', 'aria-label': 'Hugging Face pages' },
    hf.page ? el('button', { class: 'g-shelf', type: 'button', text: '‹ Previous', onclick: go(hf.page - 1) }) : null,
    ...hf.cursors.map((_, i) => el('button', { class: 'g-shelf', type: 'button', text: String(i + 1), 'aria-current': i === hf.page ? 'page' : null, 'aria-label': `Page ${i + 1}`, onclick: go(i) })),
    hf.next ? el('button', { class: 'g-shelf', type: 'button', text: 'Next ›', onclick: go(hf.page + 1) }) : hf.error ? null : el('span', { class: 'hint mp-pager-end', text: 'Last page' }));
}

/** Asks Hugging Face for page `i` of the answer to `key`; `paged` (a pager button) brings the page's heading into view. */
async function mpHfAsk(key, i, paged = false) {
  const cursors = mp.hf.key === key ? mp.hf.cursors : [null];
  // seen[i]: the repos page i showed. Two ticked terms are two searches, so a model named with both can come again later.
  const seen = mp.hf.key === key ? mp.hf.seen : [];
  if (i < 0 || i >= cursors.length) return;
  mp.hf = { key, busy: true, found: [], error: '', page: i, cursors, next: false, seen };
  mpDraw();
  if (paged) $('#mp-hf-head')?.focus();
  try {
    const r = await api('/api/chatmodels/search', { q: mp.q.trim(), ...mp.f, terms: [...mp.terms], moe: mp.moe, caps: [...mp.caps], card: mp.card, fitOn: fitAsk(), order: mp.order, cursor: cursors[i] });
    for (const f of r.found) mp.sizes[f.repo] = f;
    const before = new Set(seen.slice(0, i).flat());
    // Hugging Face's own search (no list on this PC) comes most downloaded first: Size and A to Z order each page here.
    const pageItem = f => ({ kind: 'hf', name: f.repo.split('/')[1], bytes: f.models?.length ? shownSize(f).bytes : null });
    const found = r.pageOrder ? mpOrdered(r.found.filter(f => !before.has(f.repo)).map(f => ({ ...pageItem(f), f }))).map(x => x.f) : r.found.filter(f => !before.has(f.repo));
    const shown = [...seen];
    shown[i] = found.map(f => f.repo);
    // The page after this one is now known; a walk that went further keeps its numbers when it is the same page.
    const kept = cursors.slice(0, i + 1);
    if (r.next != null) kept.push(r.next, ...(JSON.stringify(cursors[i + 1]) === JSON.stringify(r.next) ? cursors.slice(i + 2) : []));
    if (hfKey() === key) mp.hf = { key, busy: false, found, error: '', page: i, cursors: kept, next: r.next != null, seen: shown, total: r.total ?? null, note: r.note ?? '', pageOrder: !!r.pageOrder };
  } catch (e) {
    if (hfKey() === key) mp.hf = { key, busy: false, found: [], error: e.message, page: i, cursors, next: false, seen };
  }
  if (hfKey() === key) {
    mpDraw();
    if (paged) $('#mp-hf-head')?.focus();
  }
}

function mpHfSearch(now = false) {
  clearTimeout(mp.hfTimer);
  const q = mp.q.trim();
  if (q.length < 2 && noFilter() && !mp.terms.size && !mp.moe && !mp.caps.size) return;
  const key = hfKey();
  // Asked again with the same words and sizes (Search pressed after typing): the answer already here or coming stands,
  // unless it was a fault.
  if (now && mp.hf.key === key && !mp.hf.error) return;
  mp.hfTimer = setTimeout(() => mpHfAsk(key, 0), now ? 0 : 700);
}

/** The suggested chat models' sizes, read from Hugging Face once while the page is open. */
async function mpPopularSizes() {
  const want = [...new Set([...POPULAR.map(p => p.repo), ...(mp.rec?.picks ?? []).map(p => p.repo)])].filter(r => !mp.sizes[r] || mp.sizes[r].error);
  if (!want.length) return;
  for (const r of want) mp.sizes[r] = { busy: true };
  try {
    const { sizes } = await api('/api/chatmodels/sizes', { repos: want });
    for (const s of sizes) mp.sizes[s.repo] = s.error ? { error: s.error } : s;
  } catch (e) {
    for (const r of want) mp.sizes[r] = { error: e.message };
  }
  mpDrawReady();
}

/** The Models page read again (after Fix now changed a download or a model file). */
app.refreshModelsPage = () => void mpLoad();
async function mpLoad(poll = false) {
  // Each second while a picture, video, helper or runner download goes: only what it changes is read, and the list is
  // drawn again only when its rows change (one starts, ends or fails); otherwise only the bars move.
  if (poll) {
    const [d, m, rt, v] = await Promise.all([api('/api/downloads').catch(() => null), api('/api/models').catch(() => null), api('/api/runtimes').catch(() => null), api('/api/videomodels').catch(() => null)]);
    if (d && m) mp.data = { image: d.image, helpers: d.helpers, video: v?.models ?? [], chat: m.chat, runtimes: m.runtimes };
    if (rt) mp.runners = rt.runtimes;
    if (m) mp.cards = m.cards ?? null;
    if (homeUi.view !== 'models') return;
    // A row changed (a download started, ended or failed): the whole page is read and drawn again, as before.
    if (mpShape() !== mp.shape) return mpLoad();
    mpPaintDownloads();
    return mpDownloadWatch(d, rt, v);
  }
  // Recommended for this PC is asked for first and drawn as soon as it answers (it is read from this PC alone): it does
  // not wait for the rest, above all the Hugging Face list, which takes long to read the first time.
  api('/api/recommend').then(r => { mp.rec = r; mpPopularSizes(); mpDrawReady(); }).catch(() => undefined);
  const [d, m, j, l, rt, v] = await Promise.all([api('/api/downloads').catch(() => null), api('/api/models').catch(() => null), api('/api/chatmodels/get').catch(() => null), api('/api/hflist').catch(() => null), api('/api/runtimes').catch(() => null), api('/api/videomodels').catch(() => null)]);
  if (d && m) mp.data = { image: d.image, helpers: d.helpers, video: v?.models ?? [], chat: m.chat, runtimes: m.runtimes };
  if (rt) mp.runners = rt.runtimes;
  if (m) mp.cards = m.cards ?? null;
  if (m) mpFolderLine(m.folder, m.copies ?? [], m.ownFolder, m.folderMissing);
  mpWhereLoad();
  if (l) {
    mp.list = l;
    mpListLine();
    mpListWatch();
  }
  // The list on this PC can be newer than the open search's answer (a scan finished while the page was away).
  mpHfSearch(true);
  mpSetJob(j);
  mp.ready = true;
  mpDraw();
  mpPopularSizes();
  // A tool test running (started here before, or still going): followed again.
  api('/api/tool-test').then(r => {
    mpTest.job = r.job;
    if (r.job?.state === 'running') {
      clearTimeout(mpTest.timer);
      mpTest.timer = setTimeout(mpTestPoll, 2000);
    }
    mpDraw();
  }).catch(() => undefined);
  // A torrent box open: asked again, and followed every 2 s if one fetches (that stops while the page is away).
  if (tor.open.size) api('/api/torrents').then(t => { torSet(t); }).catch(() => undefined);
  // The To list asks each linked PC how it is (a PC that is off takes a few seconds): drawn again once it answers.
  api('/api/network').then(v => {
    mp.net = v.pcs ?? [];
    mpDraw();
  }).catch(() => undefined);
  // The Model store as one more place in the To list, once it has a drive ('spread' or 'mirror').
  api('/api/network/storage').then(v => {
    const pool = (v.pools ?? []).find(p => p.job === 'store');
    mp.store = pool?.drives?.length ? pool.mode : '';
    mpDraw();
  }).catch(() => undefined);
  mpDownloadWatch(d, rt, v);
}

/** A picture-model (or video, helper, runner) download running: asked again each second while the page is open, by one timer. */
function mpDownloadWatch(d, rt, v) {
  clearTimeout(mp.dlTimer);
  const runnerGetting = (rt?.runtimes ?? []).some(r => r.getting && !r.getting.done && !r.getting.error);
  if (d && ([...d.image, ...d.helpers, ...(v?.models ?? [])].some(x => x.download && !x.download.done && !x.download.error) || runnerGetting) && homeUi.view === 'models') mp.dlTimer = setTimeout(() => mpLoad(true), 1000);
}

/** Which folders besides this copy's own are used: the chosen one, and older copies of TOMLIN beside this one. */
function mpFolderLine(folder, copies, own, missing) {
  // The folders outside TOMLIN (and one not there now) are each in the list above (outside.js); this line has the rest.
  void folder;
  void missing;
  const parts = [];
  if (copies.length) parts.push(`Also using models already in ${copies.length === 1 ? 'an older copy' : `${copies.length} older copies`} of TOMLIN beside this one (${copies.join(', ')}), so they are not downloaded again.`);
  $('#mp-folder-line').textContent = parts.join(' ');
  if (own) $('#mp-own-folder').textContent = own;
}
// Connect: the folders outside TOMLIN, the same list as Settings, Model storage (outside.js).
app.outsideFolders?.($('#mp-outside-box'));
// ---- Where models are kept: the folder downloads go to, the models on this PC by drive, and Move ----
const mpWhere = { said: '', timer: 0, wasMoving: false };
async function mpWhereLoad() {
  const w = await api('/api/models/where').catch(() => null);
  if (w) mpWhereDraw(w);
}
function mpWhereDraw(w) {
  $('#mp-where-now').textContent = w.missing ? `${w.dir} (not there now)` : `${w.dir}${w.free !== null ? `, ${MP_GB(w.free)} free on ${w.drive}` : ''}`;
  $('#mp-where-usual').hidden = w.isUsual;
  // Which disk that is, so a drive swapped under the same letter is plain (src/diskid.ts).
  $('#mp-where-disk').hidden = !w.disk || !!w.missing;
  $('#mp-where-disk').textContent = w.disk ? `On ${w.drive}: ${w.disk}${w.vol ? `, ${w.vol}` : ''}.` : '';
  $('#mp-where-swap').hidden = !w.swapped || !!w.missing;
  $('#mp-where-swap-line').textContent = w.swapped ?? '';
  // The chosen folder's drive is unplugged: said here, where an empty list would give no reason.
  $('#mp-where-line').textContent = w.missing ? `The folder your models are kept in, ${w.missing}, is not there now. Plug its drive in, or choose another folder. Nothing can be downloaded until then.` : [mpWhere.said, w.advice].filter(Boolean).join(' ');
  const moving = w.move.state === 'moving';
  $('#mp-move-box').hidden = !moving && !w.toMove.files;
  $('#mp-move-what').textContent = w.toMove.files ? `${w.toMove.files} model file${w.toMove.files === 1 ? ' is' : 's are'} still in ${w.toMove.from.join(' and ')} (${MP_GB(w.toMove.bytes)}). ${w.toMove.files === 1 ? 'It is' : 'They are'} used from there until moved. A model that is loaded is left where it is.` : '';
  $('#mp-move-go').hidden = moving;
  $('#mp-move-stop').hidden = !moving;
  $('#mp-move-line').textContent = moving ? `Moving ${w.move.now || 'the models'}: ${MP_GB(w.move.got)} of ${MP_GB(w.move.bytes)}.` : w.move.said;
  const rows = w.byDrive.map(d => ({ ...d, models: d.models }));
  // A drive with no model on it is listed too, so it is plain where there is room.
  for (const d of w.drives) if (!rows.some(r => r.drive === d.drive)) rows.push({ drive: d.drive, label: d.label, removable: d.removable, free: d.free, bytes: 0, models: [] });
  rows.sort((a, b) => a.drive.localeCompare(b.drive));
  $('#mp-drives').replaceChildren(...rows.map(d => el('div', { class: `mp-drive${d.drive === w.drive ? ' mp-drive-now' : ''}` },
    el('b', { text: `${d.drive}${d.label ? ` (${d.label})` : ''}${d.removable ? ', USB drive' : ''}` }),
    el('span', { text: ` ${d.models.length ? `${d.models.length} model${d.models.length === 1 ? '' : 's'}, ${MP_GB(d.bytes)}` : 'no models'}${d.free !== null ? `; ${MP_GB(d.free)} free` : ''}${d.drive === w.drive ? '; new downloads go here' : ''}` }),
    d.models.length ? el('ul', {}, ...d.models.map(m => el('li', { text: `${m.name}, ${MP_GB(m.bytes)}` }))) : null)));
  clearTimeout(mpWhere.timer);
  if (moving) mpWhere.timer = setTimeout(mpWhereLoad, 1000);
  else if (mpWhere.wasMoving) {
    // The move ended: the lists show each model in its new place.
    mpLoad();
    loadModels();
  }
  mpWhere.wasMoving = moving;
}
async function mpWhereAsk(path, body) {
  try {
    const w = await api(path, body);
    mpWhere.said = w.said ?? '';
    mpWhereDraw(w);
    return true;
  } catch (error) {
    $('#mp-where-line').textContent = error.message;
    return false;
  }
}
$('#mp-where-form').addEventListener('submit', async e => {
  e.preventDefault();
  if (await mpWhereAsk('/api/models/where', { dir: $('#mp-where').value })) {
    $('#mp-where').value = '';
    await mpLoad();
    loadModels();
  }
});
$('#mp-where-usual').addEventListener('click', async () => {
  if (await mpWhereAsk('/api/models/where', { dir: null })) {
    await mpLoad();
    loadModels();
  }
});
$('#mp-move-go').addEventListener('click', () => {
  mpWhere.wasMoving = true;
  mpWhereAsk('/api/models/move', {});
});
$('#mp-move-stop').addEventListener('click', () => mpWhereAsk('/api/models/move/stop', {}));
$('#mp-where-swap-ok').addEventListener('click', () => mpWhereAsk('/api/models/drive-ok', {}));


// cat: a category to show alone ('all': every one), or 'import': Import models opened (a file you already have).
app.openModels = (cat = null) => {
  if (cat === 'import') {
    mp.importing = true;
  } else if (cat) {
    mp.cats = new Set(cat === 'all' ? [] : [cat]);
    mp.importing = false;
  }
  setView('models');
  $('#models-page').scrollTop = 0;
  mpLoad();
};
$('#mp-search').addEventListener('input', e => {
  mp.q = /** @type {HTMLInputElement} */ (e.target).value;
  mpDraw();
  mpHfSearch();
});
// Search (or Enter in the box): the list as typed, and Hugging Face asked now rather than after the pause in typing.
$('#mp-search-form').addEventListener('submit', e => {
  e.preventDefault();
  mp.q = $('#mp-search').value;
  mpDraw();
  mpHfSearch(true);
});

// Size filters: from / to, in billions of parameters and in GB. Empty = any.
const filterBoxes = { minB: '#mp-min-b', maxB: '#mp-max-b', minGB: '#mp-min-gb', maxGB: '#mp-max-gb' };
const filterSaid = el('p', { class: 'fault-line', role: 'status', hidden: true });
$('#mp-filter-clear').after(filterSaid);
/** Why a box is not used, said beside the boxes: a negative size, or a smallest above the largest. */
function mpFilterRead() {
  const why = [];
  mp.fBad = false;
  for (const [k, sel] of Object.entries(filterBoxes)) {
    const box = /** @type {HTMLInputElement} */ ($(sel));
    const text = box.value.trim();
    const v = Number(text);
    let bad = '';
    if (text && (!Number.isFinite(v) || v < 0)) bad = 'Sizes cannot be negative: type 0 or more, or leave it empty for any.';
    mp.f[k] = text && !bad && v > 0 ? v : null;
    box.setAttribute('aria-invalid', bad ? 'true' : 'false');
    if (bad) why.push(bad);
  }
  for (const [lo, hi, unit] of [['minB', 'maxB', 'billions'], ['minGB', 'maxGB', 'GB']]) {
    const bad = mp.f[lo] != null && mp.f[hi] != null && mp.f[lo] > mp.f[hi];
    for (const k of [lo, hi]) if (bad) $(filterBoxes[k]).setAttribute('aria-invalid', 'true');
    if (bad) {
      why.push(`The smallest (${mp.f[lo]}) is more than the largest (${mp.f[hi]}) in ${unit}, so these two sizes are not used: lower the smallest or raise the largest.`);
      mp.f[lo] = mp.f[hi] = null;
    }
  }
  mp.fBad = why.length > 0;
  filterSaid.textContent = [...new Set(why)].join(' ');
  filterSaid.hidden = !why.length;
}
for (const sel of Object.values(filterBoxes)) {
  $(sel).addEventListener('input', () => {
    mpFilterRead();
    mpDraw();
    mpHfSearch();
  });
}
function mpClearFilter() {
  for (const [k, sel] of Object.entries(filterBoxes)) {
    mp.f[k] = null;
    /** @type {HTMLInputElement} */ ($(sel)).value = '';
    $(sel).setAttribute('aria-invalid', 'false');
  }
  filterSaid.hidden = true;
  mp.fBad = false;
  // Fits my card and Fits are filters too (they count in the list's heading): cleared with the sizes.
  mp.card = false;
  mp.fitOn = '';
  mpDraw();
}
$('#mp-filter-clear').addEventListener('click', () => {
  mpClearFilter();
  mpHfSearch();
});

$('#mp-stop').addEventListener('click', mpStop);
$('#mp-order').addEventListener('click', e => {
  const b = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest('[data-order]'));
  if (!b) return;
  // Pressed once: smallest first (A to Z); pressed again: the other way round.
  const by = b.dataset.order;
  mp.order = mp.order === `${by}-asc` ? `${by}-desc` : `${by}-asc`;
  mpDraw();
  mpHfSearch(true);
});
$('#mp-show').addEventListener('click', e => {
  const b = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest('[data-show]'));
  if (!b) return;
  mp.show = /** @type {string} */ (b.dataset.show);
  mpDraw();
});
