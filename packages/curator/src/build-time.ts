/**
 * How long a queued build usually takes, said the same way in every tool reply and description
 * (#764) as the Obsidian plugin's build dialogs say it (`BUILD_TIME` in `@vault/viz-ui`'s
 * `wiki-build-text.ts`), so AI callers are told what people are. The old wording ("within a few
 * minutes", "a minute or two") was too short: a first dossier build on production ran past 8
 * minutes, and a build that answers at length on the home model, or waits behind other work in
 * the lane, takes 5–10 minutes or more.
 */
export const BUILD_TIME = {
  wiki: 'usually finishes within a few minutes, but can take 5–10 minutes or more',
  dossier: 'usually finishes within a minute or two, but can take 5–10 minutes or more',
} as const;
