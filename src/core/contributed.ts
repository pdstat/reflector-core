/** A name a contributed extension gives, "owner/name" (docs/adr/0025). */
export type ContributedName = `${string}/${string}`;

/** The form of a contributed name: an extension's id, a source, a context or a gadget. */
export const CONTRIBUTED_ID = /^[a-z0-9][a-z0-9-]*\/[a-z][A-Za-z0-9-]*$/;

/** Whether `name` is a contributed name. */
export function isContributedName(name: unknown): name is ContributedName {
  return typeof name === "string" && CONTRIBUTED_ID.test(name);
}
