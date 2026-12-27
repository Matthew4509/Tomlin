// @ts-check
// Models stored outside TOMLIN: the folders whose models TOMLIN uses where they are (nothing is copied or moved), the
// same list in two places: Models, Import models, Connect; and Settings, Model storage (folded). One setting on the
// server (/api/models/folder, models-folder.txt): adding or stopping a folder in one place shows in the other.
// - Each folder: its path, how many chat models it gave (or that it is not there now), Stop using.
// - Select folder… opens Windows' folder picker on this PC; or type a path and press Use this folder.
// - Look for models on this PC: where LM Studio, Jan and GPT4All keep them, the Hugging Face cache, the user folder's
//   models and Downloads, then the drives; each folder found says where it came from and has Use.
// - Ollama's models are used on their own (no folder to connect): a line says how many there are.
// Uses app.js's helpers ($, el, api, app, loadModels).
'use strict';

const outGB = n => (n >= 2 ** 30 ? `${(n / 2 ** 30).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 2 ** 20))} MB`);
/** Shared between the two places: the folders as last read, what was said, and the look's results. */
const outSt = { folders: /** @type {any[]} */ ([]), said: '', fault: false, busy: false, finding: false, found: /** @type {any[] | null} */ (null), timedOut: false, ollama: 0, foundOllama: /** @type {any} */ (null) };
/** Every box drawn (Connect's and Model storage's), drawn again together. */
const outBoxes = new Set();

async function outRead() {
  const m = await api('/api/models').catch(() => null);
  if (m?.folders) outSt.folders = m.folders;
  if (Array.isArray(m?.chat)) outSt.ollama = m.chat.filter(c => c.where === 'ollama').length;
  outDraw();
}

async function outAsk(body) {
  outSt.busy = true;
  outDraw();
  try {
    const r = await api('/api/models/folder', body);
    outSt.folders = r.folders ?? outSt.folders;
    outSt.said = r.said ?? '';
    outSt.fault = false;
    if (outSt.found) outSt.found = outSt.found.filter(f => !outSt.folders.some(x => x.dir.toLowerCase() === f.dir.toLowerCase()));
    loadModels?.();
    app.refreshModelsPage?.();
  } catch (e) {
    outSt.said = e.message;
    outSt.fault = true;
  }
  outSt.busy = false;
  outDraw();
}

async function outPick() {
  outSt.busy = true;
  outSt.said = 'Pick the folder in the window that opened (it may be behind this one).';
  outSt.fault = false;
  outDraw();
  try {
    const r = await api('/api/models/pick-folder', {});
    outSt.busy = false;
    if (r.dir) return void outAsk({ dir: r.dir });
    outSt.said = '';
  } catch (e) {
    outSt.said = e.message;
    outSt.fault = true;
  }
  outSt.busy = false;
  outDraw();
}

async function outFind() {
  outSt.finding = true;
  outSt.found = null;
  outDraw();
  try {
    const r = await api('/api/models/find', {});
    outSt.found = r.found;
    outSt.timedOut = r.timedOut;
    outSt.foundOllama = r.ollama ?? null;
  } catch (e) {
    outSt.said = e.message;
    outSt.fault = true;
  }
  outSt.finding = false;
  outDraw();
}

function outBox(box) {
  const typed = el('input', { type: 'text', autocomplete: 'off', placeholder: 'D:\\AI models', 'aria-label': 'The folder that holds the model files' });
  const kept = box.querySelector('input');
  if (kept) typed.value = kept.value;
  const list = outSt.folders.length
    ? el('ul', { class: 'out-list' }, ...outSt.folders.map(f => el('li', { class: 'out-row' },
      el('span', { class: 'out-dir', text: f.dir }),
      el('span', { class: f.missing ? 'fault-line' : 'hint', text: f.missing ? 'not there now: plug its drive in' : `${f.from ? `${f.from}: ` : ''}${f.chat} chat model${f.chat === 1 ? '' : 's'}` }),
      el('button', { class: 'btn quiet', type: 'button', text: 'Stop using', disabled: outSt.busy, title: 'TOMLIN stops listing its models. The files stay where they are.', onclick: () => outAsk({ remove: f.dir }) }))))
    : el('p', { class: 'hint', text: 'No folder outside TOMLIN is in use.' });
  // Ollama's models: found and used on their own, so there is nothing to connect or stop.
  const ollama = outSt.ollama ? el('p', { class: 'hint', text: `Ollama: ${outSt.ollama} chat model${outSt.ollama === 1 ? '' : 's'}, used where Ollama keeps ${outSt.ollama === 1 ? 'it' : 'them'}. TOMLIN finds them on its own.` }) : null;
  const form = el('form', { class: 'team-hire out-form', onsubmit: e => { e.preventDefault(); if (typed.value.trim()) outAsk({ dir: typed.value }); } },
    el('label', { class: 'field grow' }, el('span', { class: 'sr-only', text: 'The folder that holds the model files' }), typed),
    el('button', { class: 'btn', type: 'submit', text: 'Use this folder', disabled: outSt.busy }),
    el('button', { class: 'btn', type: 'button', text: 'Select folder…', disabled: outSt.busy, title: 'Opens Windows\' folder picker on this PC.', onclick: outPick }));
  const look = el('p', {}, el('button', { class: 'btn quiet', type: 'button', text: outSt.finding ? 'Looking…' : 'Look for models on this PC', disabled: outSt.finding, title: 'Looks where LM Studio, Ollama, Jan and GPT4All keep models, the Hugging Face download folder, your models and Downloads folders, then each drive (up to a minute).', onclick: outFind }));
  const fo = outSt.foundOllama;
  const foundOllama = outSt.found !== null && fo?.models ? el('p', { class: 'hint', text: `Ollama: ${fo.models} model${fo.models === 1 ? '' : 's'}, ${outGB(fo.bytes)}, in ${fo.dir}. Already listed: TOMLIN uses Ollama's models where they are.` }) : null;
  const found = outSt.found === null ? null
    : !outSt.found.length ? el('p', { class: 'hint', text: `No other folders of models found${outSt.timedOut ? ' (the drive search stopped after its time; type a folder above if you know one)' : ''}.` })
    : el('ul', { class: 'out-list out-found' }, ...outSt.found.map(f => el('li', { class: 'out-row' },
      el('span', { class: 'out-dir', text: f.dir }),
      el('span', { class: 'hint', text: `${f.from ? `From ${f.from}: ` : ''}${f.models} model${f.models === 1 ? '' : 's'}, ${outGB(f.bytes)}` }),
      el('button', { class: 'btn', type: 'button', text: 'Use', disabled: outSt.busy, onclick: () => outAsk({ dir: f.dir }) }))));
  const said = outSt.said ? el('p', { class: outSt.fault ? 'fault-line' : 'hint', role: outSt.fault ? 'alert' : 'status', text: outSt.said }) : null;
  box.replaceChildren(list, ollama ?? '', form, look, found ?? '', foundOllama ?? '', said ?? '');
}

function outDraw() {
  for (const box of outBoxes) if (box.isConnected) outBox(box);
}

/** Draws the outside folders into `box` (and keeps it drawn with the other place), then reads the list afresh. */
app.outsideFolders = box => {
  outBoxes.add(box);
  outBox(box);
  void outRead();
};
