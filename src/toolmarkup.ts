// The forms a model writes a tool call in as text, kept once: src/engine.ts takes them out of a last-round answer
// (TOOL_MARKUP) and finds them (hasToolMarkup); src/filetools.ts finds them inside a code block (CALL_INSIDE).
// `open`: how the call starts; `rest`: what is taken out after it; `lead`: what may come before it and is taken out with
// it; `word`: found only at the start of a word; `inBlock`: also looked for inside a code block (filetools endsInUnrunCall).
// The order is the order they are tried in.
interface CallForm {
  open: string;
  rest: string;
  lead?: string;
  word?: boolean;
  inBlock: boolean;
}

export const CALL_FORMS: readonly CallForm[] = [
  // DeepSeek's DSML block.
  { open: String.raw`<[｜|]DSML[｜|](?:function_calls|tool_calls)>`, rest: String.raw`[\s\S]*?(?:<\/[｜|]DSML[｜|](?:function_calls|tool_calls)>|$)`, inBlock: false },
  // The <|tool_call> … <tool_call|> form.
  { open: String.raw`<\|tool_call>`, rest: String.raw`[\s\S]*?(?:<tool_call\|>|$)`, inBlock: true },
  // Qwen's <tool_call>.
  { open: '<tool_call>', rest: String.raw`[\s\S]*?(?:<\/tool_call>|$)`, inBlock: true },
  // Qwen3-Coder's <function=…>.
  { open: String.raw`<function=[\w.-]+>`, rest: String.raw`[\s\S]*?(?:<\/function>|$)`, inBlock: true },
  // Mistral's [TOOL_CALLS], and what is left of it when the runner swallows that marker: name[ARGS]{…}.
  { open: String.raw`\[TOOL_CALLS\]`, rest: String.raw`[\s\S]*$`, inBlock: true },
  { open: String.raw`[\w.-]+(?:\[CALL_ID\]\w*)?\[ARGS\]\s*\{`, rest: String.raw`[\s\S]*$`, inBlock: true },
  // Llama 3's <|python_tag|>.
  { open: String.raw`<\|python_tag\|>`, rest: String.raw`[\s\S]*$`, inBlock: true },
  // A whole answer that is only {"name": …, "parameters"/"arguments": …}.
  { open: String.raw`^\s*\{\s*"name"\s*:\s*"[\w.-]+"\s*,\s*"(?:parameters|arguments)"\s*:`, rest: String.raw`[\s\S]*$`, inBlock: false },
  // Gemma's ```tool_code block.
  { open: '```tool_code', rest: '[\\s\\S]*?(?:```|$)', inBlock: false },
  // GPT-OSS's to=functions.name call, with its channel words before it.
  { open: String.raw`to=functions\.[\w.-]+`, lead: String.raw`(?:<\|start\|>assistant)?(?:<\|channel\|>)?(?:commentary\s+)?`, word: true, rest: String.raw`[\s\S]*?(?:<\|call\|>|$)`, inBlock: true },
];

const start = (f: CallForm) => (f.word ? String.raw`\b` : '') + f.open;
/** Every form with what follows it, to take out. */
export const TOOL_MARKUP = new RegExp(CALL_FORMS.map(f => (f.lead ?? '') + f.open + f.rest).join('|'), 'g');
/** Whether a text holds the start of any form. */
export const ANY_CALL = new RegExp(CALL_FORMS.map(start).join('|'));
/** The start of a form inside a code block. */
export const CALL_INSIDE = new RegExp(CALL_FORMS.filter(f => f.inBlock).map(start).join('|'));
