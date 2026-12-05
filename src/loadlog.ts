// Who made this PC load a chat model: the last few loads, each with the one that asked (a linked PC by name and link, a
// job, or this PC's own owner) and, when the file differs from the one asked for, both. A benchmark on a node read an
// unexplained second load as a spoiled run (10 Nov); this says who caused it. A load that failed says so, and why.
// Shown in the hello's runner part.

export interface LoadLine { at: string; line: string; model?: string }

/** Whose work a load is: from the meter's scope (forPc is set for work a linked PC sent), else this PC's owner. */
export function askerWords(sc: { forPc?: string; forLink?: string; forProject?: string } | undefined): string {
  if (!sc?.forPc) return 'its own owner';
  return `linked PC "${sc.forPc}"${sc.forLink ? ` (link ${sc.forLink.slice(0, 8)})` : ''}${sc.forProject ? `, for ${sc.forProject}` : ''}`;
}

export class LoadLog {
  private rows: LoadLine[] = [];
  private readonly max: number;
  constructor(max = 20) {
    this.max = max;
  }
  /** `wanted`: the file the asker named, when what loaded is another one. */
  add(o: { model: string; asker: string; wanted?: string }): LoadLine {
    const line = `Loaded ${o.model}${o.wanted && o.wanted !== o.model ? ` (asked for ${o.wanted}, not on this PC)` : ''} for ${o.asker}.`;
    const row: LoadLine = { at: new Date().toISOString(), line, model: o.model };
    this.rows.push(row);
    if (this.rows.length > this.max) this.rows.splice(0, this.rows.length - this.max);
    return row;
  }
  /**
   * The load noted as `row` (add is called as a load starts) did not finish: its line says so, with why in short, so a
   * model that never loaded is not listed as loaded (a file its runner could not read was, twice).
   */
  failed(row: LoadLine, why = ''): void {
    const short = why.replace(/\s+/g, ' ').trim().replace(/\.$/, '');
    row.line = `${row.line.replace(/^Loaded /, 'Did not load ').replace(/\.$/, '')}${short ? `: ${short.length > 160 ? `${short.slice(0, 159)}…` : short}` : ''}.`;
  }
  recent(n = 5): LoadLine[] {
    return this.rows.slice(-n);
  }
}

/** This PC's own log. */
export const loads = new LoadLog();
