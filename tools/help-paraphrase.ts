// Chat help's search, tried on the same subject asked many ways (benchmarks/help-audit/paraphrase.json): a question
// passes when one of its subject's cards or Help pages is in the top 3 passages. No model: the search only.
//
//   node tools/help-paraphrase.ts [--file benchmarks/help-audit/paraphrase.json] [--top 3]
import { readFileSync } from 'node:fs';
import { findPassages } from '../src/helpsearch.ts';

const arg = (name: string, def: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] ?? def : def;
};

export interface Subject { subject: string; expect: string[]; qs: string[] }

/** Each question's top `top` passages, and whether one is from its subject's cards or pages. */
export function tryParaphrases(subjects: Subject[], top = 3) {
  return subjects.flatMap(s => s.qs.map(q => {
    const got = findPassages(q, 6).slice(0, top);
    return { subject: s.subject, q, pass: got.some(p => s.expect.includes(p.source)), got: got.map(p => `${p.source} (${p.title})`) };
  }));
}

if (import.meta.main) {
  const subjects: Subject[] = JSON.parse(readFileSync(arg('file', 'benchmarks/help-audit/paraphrase.json'), 'utf8'));
  const rows = tryParaphrases(subjects, Number(arg('top', '3')));
  const bad = rows.filter(r => !r.pass);
  for (const r of bad) console.log(`MISS [${r.subject}] ${r.q}\n   ${r.got.join('\n   ') || '(nothing)'}`);
  console.log(`\n${rows.length - bad.length} of ${rows.length} find their subject in the top 3.`);
}
