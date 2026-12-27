// Recommended for this PC (Models page, Download): this PC's RAM, its chat card and the speeds measured here, handed
// to the picks in src/recommend.ts.
import { CARDS, CPU_SPEED } from '../calc.ts';
import { cardRate } from '../quantfit.ts';
import * as R from '../recommend.ts';
import { hereKey } from '../speed.ts';
import { type Routes, chatModels, hardware, json, speeds } from './core.ts';
import { chatCards, idleCard } from './panes.ts';
import { helpOffer, STARTER_NOTE } from '../helpoffer.ts';
import { setStarterView } from './runnercheck.ts';

/** This PC as the picks read it: the biggest card chat can use (none: the processor). */
export function pcFacts(): R.PcFacts {
  const card = chatCards().sort((a, b) => (b.total ?? 0) - (a.total ?? 0))[0];
  const idle = card ? null : idleCard('llama');
  return {
    ram: hardware.ram,
    card: card ? { name: card.name, total: card.total ?? 0 } : null,
    idle: idle ? { name: idle.name, total: idle.total ?? 0 } : null,
    cardRate: card ? cardRate(card.name, CARDS) : 0,
    ramRate: CPU_SPEED.mid,
  };
}

/**
 * The starter file for this PC (Help's offer, from this PC's card and RAM) with what it is for: Help, the runner test
 * and Connect offer it. It is handed to the runner test (setStarterView) rather than imported there: that file sits on
 * the src/server/ import cycle, and importing Help or this file from it would grow the cycle.
 */
export const starterView = () => ({ ...helpOffer(pcFacts()), note: STARTER_NOTE });
setStarterView(starterView);

export function recommendView() {
  const pc = pcFacts();
  const here: R.HereFile[] = chatModels.list().filter(m => !m.id.startsWith('ollama:')).map(m => ({ id: m.id, tps: speeds.expect(hereKey(m.id)) }));
  const picks = R.picks(pc, here).map(p => ({ label: p.label, repo: p.placed.rec.repo, file: p.placed.rec.file, name: p.placed.rec.name, about: p.placed.rec.about, line: R.pickLine(p.placed, pc) }));
  // The Getting started guide asks for the runners first when a card is here without them (public/startguide.js).
  const pictures = idleCard('sd');
  return { line: R.factsLine(pc), picks, idle: pc.idle ?? null, idlePictures: pictures ? { name: pictures.name, total: pictures.total ?? 0 } : null };
}

export const recommendGet: Routes = {
  '/api/recommend': async ({ res }) => json(res, 200, recommendView()),
};
