// Recommended for this PC (Models page, Download): this PC's RAM, its chat card and the speeds measured here, handed
// to the picks in src/recommend.ts.
import { CARDS, CPU_SPEED } from '../calc.ts';
import { cardRate } from '../quantfit.ts';
import * as R from '../recommend.ts';
import { hereKey } from '../speed.ts';
import { type Routes, chatModels, hardware, json, speeds } from './core.ts';
import { chatCards } from './panes.ts';

/** This PC as the picks read it: the biggest card chat can use (none: the processor). */
export function pcFacts(): R.PcFacts {
  const card = chatCards().sort((a, b) => (b.total ?? 0) - (a.total ?? 0))[0];
  return {
    ram: hardware.ram,
    card: card ? { name: card.name, total: card.total ?? 0 } : null,
    cardRate: card ? cardRate(card.name, CARDS) : 0,
    ramRate: CPU_SPEED.mid,
  };
}

export function recommendView() {
  const pc = pcFacts();
  const here: R.HereFile[] = chatModels.list().filter(m => !m.id.startsWith('ollama:')).map(m => ({ id: m.id, tps: speeds.expect(hereKey(m.id)) }));
  const picks = R.picks(pc, here).map(p => ({ label: p.label, repo: p.placed.rec.repo, name: p.placed.rec.name, about: p.placed.rec.about, line: R.pickLine(p.placed, pc) }));
  return { line: R.factsLine(pc), picks };
}

export const recommendGet: Routes = {
  '/api/recommend': async ({ res }) => json(res, 200, recommendView()),
};
