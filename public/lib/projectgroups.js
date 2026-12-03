// @ts-check
// The Project tab's lists (projecttab.js): a project's chats by kind of work and person, and the short word beside
// a chat.
// A plain script for the page, which Node can import too: its names are put on globalThis at the end.
'use strict';

/**
 * The chats of `project` grouped by kind of work, then by person: [{ id, name, people: [{ who, name, roleId, role,
 * chats }] }], kinds in a fixed order and only those with a chat; people by name; each person's chats pinned first,
 * then newest first. A role not listed (Default, Writer, the host, a linked PC's hire) is Writing.
 */
function projectGroups(chats, project) {
  const KINDS = [['writing', 'Writing'], ['code', 'Code'], ['pictures', 'Pictures'], ['videos', 'Videos'], ['agents', 'Agents']];
  const kindOf = c => (c.roleId === 'coder' ? 'code'
    : c.roleId === 'artist' || c.roleId === 'designer' || c.roleKind === 'image' ? 'pictures'
      : c.roleId === 'videographer' || c.roleKind === 'video' ? 'videos'
        : c.roleId === 'agent' ? 'agents' : 'writing');
  const mine = project ? chats.filter(c => c.project === project) : [];
  return KINDS.map(([id, name]) => {
    const people = new Map();
    for (const c of mine) {
      if (kindOf(c) !== id) continue;
      if (!people.has(c.who)) people.set(c.who, { who: c.who, name: c.name, roleId: c.roleId ?? '', role: String(c.role ?? '').split(' · ')[0], chats: [] });
      people.get(c.who).chats.push(c);
    }
    const list = [...people.values()].sort((a, b) => String(a.name).localeCompare(String(b.name)));
    for (const p of list) p.chats.sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || String(b.updated ?? '').localeCompare(String(a.updated ?? '')));
    return { id, name, people: list };
  }).filter(k => k.people.length);
}

/**
 * One short word for chat `id`, or '' when nothing is known: `shots` its shot list ({ run, shots }), `answering`
 * Home's answers coming now ({ chat, what }), `waiting` Home's lines waiting for you ({ chat }).
 * @param {string} id
 * @param {{ shots?: { run?: string, shots?: { state: string, n: number }[] } | null, answering?: { chat: string, what?: string }[], waiting?: { chat: string }[] }} [o]
 */
function chatStateWord(id, { shots = null, answering = [], waiting = [] } = {}) {
  const making = shots?.shots?.find(s => s.state === 'making');
  if (making) return `making shot ${making.n} of ${shots?.shots?.length ?? 0}`;
  const a = answering.find(x => x.chat === id);
  if (a) return a.what === 'picture' ? 'drawing a picture' : 'answering';
  if (waiting.some(x => x.chat === id)) return 'waiting for you';
  if (shots?.run === 'paused') return 'shot list paused';
  if (shots?.run === 'held') return 'shot list held';
  if (shots?.run === 'scheduled') return 'shot list starts later';
  return '';
}

if (typeof globalThis !== 'undefined') Object.assign(globalThis, { projectGroups, chatStateWord });
