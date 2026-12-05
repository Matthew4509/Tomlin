// Global roles (Settings): the default text of each role (Coder, Writer, ...) can be changed by the owner, and put back
// to the text built into TOMLIN. Only the changed roles are kept, in the data folder as roles.json:
//   { "roles": { "coder": { "prompt": "...", "examples": ["..."], "filesPrompt": "...", "filesExamples": ["..."] } } }
// A role not in the file uses its built-in text, so a missing or damaged file loses nothing. The text in use is held
// in src/staff.ts (roleDefault), which every place that sends a role to a model reads.
import { join } from 'node:path';
import { readData, updateData } from './atomic.ts';
import { ROLES, ROLE_EXAMPLES_MAX, ROLE_TEXT_MAX, builtInRoleText, cleanRoleText, hasRoleText, roleDefault, rolePreview, roleOf, setEditedRoles, type RoleText } from './staff.ts';

export const ROLES_FILE = 'roles.json';

interface RolesFile {
  roles: Record<string, RoleText>;
}

const rolesIn = (f: unknown): Record<string, RoleText> => {
  const roles = (f && typeof f === 'object' ? (f as Partial<RolesFile>).roles : null) ?? {};
  return roles && typeof roles === 'object' && !Array.isArray(roles) ? roles : {};
};

/** Reads the changed defaults into memory at start (none when the file is not there). */
export async function loadRoleDefaults(dir: string): Promise<void> {
  setEditedRoles(rolesIn(await readData<unknown>(join(dir, ROLES_FILE), null)));
}

/** The role named, when its text can be changed: a chat role TOMLIN has now (not Default, not one that draws or films). */
const editable = (id: unknown): string | null => (typeof id === 'string' && roleOf(id).id === id && hasRoleText(id) ? id : null);

/**
 * Changes one role's default for every hire that uses the default. The new text needs instructions; the example
 * lines may be none.
 */
export async function saveRoleDefault(dir: string, id: unknown, text: unknown): Promise<void> {
  const role = editable(id);
  if (!role) throw new Error('That role has no text to change.');
  const clean = cleanRoleText(role, text);
  if (!clean) throw new Error('Write the instructions first, or press Reset to put back TOMLIN\'s own.');
  // Saved as TOMLIN's own text word for word: nothing of the owner's to keep, so the role stays TOMLIN's own (not
  // "Your text", with Reset offered for nothing).
  if (JSON.stringify(clean) === JSON.stringify(cleanRoleText(role, builtInRoleText(role)))) return resetRoleDefault(dir, role);
  const saved = await updateData<unknown>(join(dir, ROLES_FILE), null, now => ({ roles: { ...rolesIn(now), [role]: clean } }));
  setEditedRoles(rolesIn(saved));
}

/** Puts back TOMLIN's built-in text for one role: its changed text is taken out of the file. */
export async function resetRoleDefault(dir: string, id: unknown): Promise<void> {
  const role = editable(id);
  if (!role) throw new Error('That role has no text to change.');
  const saved = await updateData<unknown>(join(dir, ROLES_FILE), null, now => {
    const { [role]: gone, ...rest } = rolesIn(now);
    return gone === undefined ? undefined : { roles: rest };
  });
  setEditedRoles(rolesIn(saved));
}

/** The Global roles page: each role with text, its default now, the built-in one, and the exact text a model is given. */
export function rolesView() {
  return {
    max: ROLE_TEXT_MAX,
    maxExamples: ROLE_EXAMPLES_MAX,
    roles: ROLES.filter(r => hasRoleText(r.id)).map(r => {
      const { edited, ...text } = roleDefault(r.id);
      return { id: r.id, name: r.name, hint: r.hint, edited, text, builtIn: builtInRoleText(r.id), preview: rolePreview(r.id) };
    }),
  };
}
