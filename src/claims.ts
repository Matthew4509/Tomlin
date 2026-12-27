// What an answer says it did, read from its words (no tools needed): here so the engine's tool box on a linked PC can ask
// a model again that said it changed a program's scene with no call (src/jobrun/tooltalk.ts nodeBox), as this PC does
// (src/server/chat.ts). src/filetools.ts uses the same words for its own notes. Tested in test/claims.test.ts.

/** A sentence that says nothing was changed: "no files were changed", "I could not save", "I ran out of tool calls". */
export const SAYS_NONE = /\b(?:no|nothing|none|not|never|unable|without|instead)\b|n't\b|\bran out\b|\bwould\b|\bcould\b|\bshould\b|\bif\b|\bwill\b|\bcan\b|\bplan\b/i;

/**
 * Whether an answer says it did something in a program (an MCP server such as Blender): "I've added a cube", "The
 * three objects are added", "Fixed.", not "I will add" or "I could not". The Blender tests of 27 Dec 2026: Qwen 4 and
 * Qwen3-4B both said they had added objects or made a sphere blue with no call at all, and Blender's scene had nothing.
 */
const ACT_VERBS = 'added|created|made|built|modell?ed|updated|changed|set|rendered|applied|fixed|moved|placed|positioned|colou?red|replaced|removed|deleted';
const DID_ACT = new RegExp([
  `\\b(?:i|we)(?:'ve|\\s+have)?\\s+(?:(?:now|also|just|already|successfully|then)\\s+)*(?:${ACT_VERBS}|scaled|rotated)\\b`,
  `\\b(?:are|is|has been|have been)\\s+(?:now\\s+)?(?:${ACT_VERBS})\\b`,
  '^\\s*(?:done|fixed|added|updated)\\s*[.!]?\\s*$',
].join('|'), 'i');
export function actionClaimed(text: string): boolean {
  const t = text.replace(/```[\s\S]*?```/g, ' ').slice(0, 20_000);
  return t.split(/(?<=[!?])\s+|\.(?!\w)\s*|\n+/).some(x => DID_ACT.test(x) && !SAYS_NONE.test(x.replace(/\([^()]*\)/g, ' ')));
}

/**
 * Asked once of an answer that was offered a program's tools, said it did something there, and made no call at all
 * (claimRecheckMcp): its words are kept as a draft and it answers again with its tools still on.
 */
export const NO_CALL_AGAIN = '[TOMLIN: your answer says it did something, but no tool was called in this answer, so nothing was changed. To do it, call the tool now. If you cannot, say plainly that nothing was done.]';

/** The correction for an answer that claims a program change when `calls` calls ran in the answer: '' when it made one or claims none. */
export const claimRecheckMcp = (text: string, calls: number): string => (calls === 0 && actionClaimed(text) ? NO_CALL_AGAIN : '');
