/**
 * Whether a note has to have a field, when several of its types have that field (#869).
 *
 * A field is defined once for the vault, required or not (`byDefault`), and a type can say otherwise
 * for its own notes (one of `overrides`; null for a type that says nothing). What the types that do
 * say agree on is what holds. When they disagree none of them does, and the field is as the vault
 * defines it.
 *
 * Engine validates a note by it, and the Obsidian plugin, which writes a note's fields itself when
 * the change is made in a note, offers no way to empty a field by it. Both read it here, so the two
 * cannot drift.
 */
export function requiredByTypes(byDefault: boolean, overrides: ReadonlyArray<boolean | null>): boolean {
  const said = overrides.filter((override): override is boolean => override !== null);
  return said.length > 0 && said.every(override => override === said[0]) ? said[0]! : byDefault;
}

/**
 * Whether choices may stand together in one field, on a note whose types each list their own choices
 * for it (`perType`): some one type has to list them all. A list that takes one value from one type
 * and one from another is none of theirs.
 *
 * Engine accepts a list this way when it validates a note (`validateEffectiveFieldValue`, which also
 * reads each value leniently, so it keeps its own code; its tests hold the two to the same answer).
 * The Obsidian plugin offers choices by it.
 */
export function choicesStandTogether(choices: readonly string[], perType: ReadonlyArray<readonly string[]>): boolean {
  return perType.some(listed => choices.every(choice => listed.includes(choice)));
}
