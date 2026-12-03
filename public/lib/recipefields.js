// @ts-check
// An agent's recipe as text: reading one field of it and setting one (the short form of agents.js: Name, Agent,
// When and Task). The rest of the recipe stays as it is.
// A plain script for the page, which Node can import too: its names are put on globalThis at the end.
'use strict';

/** A line that starts a field of the recipe (the words of src/recipe.ts FIELDS); other lines carry on the one above. */
const FIELD_WORDS = /^\s*(name|title|agent|who|runs on|run on|pc|computer|when|schedule|trigger|triggers|task|job|what|instructions|pages|sites|urls|addresses|tools|must hold|hold|results|output|stop after|stop|limits|budget|memory|wait at most|wait|watch for|reads)\s*:/i;
const FORM_FIELDS = { Name: /^(name|title)$/i, Agent: /^(agent|who)$/i, When: /^(when|schedule|triggers?)$/i, Task: /^(task|job|what|instructions)$/i, Tools: /^tools$/i };
const FORM_ORDER = ['Name', 'Agent', 'When', 'Task'];

const linesOf = text => String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
/** Where a field is: [its first line, the line after its last], or null. */
function fieldAt(lines, field) {
  const i = lines.findIndex(l => FORM_FIELDS[field].test(FIELD_WORDS.exec(l)?.[1].trim() ?? ''));
  if (i < 0) return null;
  let j = i + 1;
  while (j < lines.length && !FIELD_WORDS.test(lines[j])) j++;
  while (j > i + 1 && !lines[j - 1].trim()) j--;
  return [i, j];
}
function fieldGet(text, field) {
  const lines = linesOf(text);
  const at = fieldAt(lines, field);
  return at ? [lines[at[0]].replace(FIELD_WORDS, ''), ...lines.slice(at[0] + 1, at[1])].map(l => l.trim()).join('\n').trim() : '';
}
/** The recipe with one field set to `value` (several lines for a long task); a field not there yet goes in the usual order. */
function fieldSet(text, field, value) {
  const lines = linesOf(text);
  const said = String(value ?? '').replace(/\r\n?/g, '\n').split('\n').map(l => l.trim()).filter(Boolean);
  // A task line that would read as a field of its own ("What: ...") is kept as task words.
  const mine = [`${field}: ${said[0] ?? ''}`, ...said.slice(1).map(l => (FIELD_WORDS.test(l) ? `- ${l}` : l))];
  const at = fieldAt(lines, field);
  if (at) lines.splice(at[0], at[1] - at[0], ...mine);
  else lines.splice(Math.max(0, ...FORM_ORDER.slice(0, FORM_ORDER.indexOf(field)).map(f => fieldAt(lines, f)?.[1] ?? 0)), 0, ...mine);
  return lines.join('\n');
}

if (typeof globalThis !== 'undefined') Object.assign(globalThis, { FIELD_WORDS, FORM_FIELDS, FORM_ORDER, linesOf, fieldAt, fieldGet, fieldSet });
