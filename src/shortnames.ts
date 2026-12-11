// Short model names, as lists show them: the file's name without .gguf, its part number, its quant and "-it".
// Kept apart from src/server/core.ts (which re-exports them) so a test can load them without starting TOMLIN.

/** One model's short name ("Qwen4-35B-A3B-UD-Q4_K_XL-00001-of-00002.gguf" reads "Qwen4-35B-A3B-UD"). */
export const shortName = (n: string | undefined) => (n ?? '').replace(/\.gguf$/i, '').replace(/-\d{5}-of-\d{5}$/i, '').replace(/\s*[(+].*$/, '').replace(/[-_.](?:i?q\d\w*|f16|bf16)$/i, '').replace(/-it$/i, '');

/**
 * A model's name with its quant and variant kept ("Qwen4-35B-A3B-UD-Q4_K_XL"): only .gguf, the part number of a split
 * file and words in brackets go. For the lists a model is picked from (Hire staff, Edit staff, Move), where four Qwen 4
 * files on one PC all read "Qwen4-35B-A3B-UD" when cut short, and which one a hire uses could not be seen.
 */
export const withQuant = (n: string | undefined) => (n ?? '').replace(/\.gguf$/i, '').replace(/-\d{5}-of-\d{5}$/i, '').replace(/\s*[(+].*$/, '');
