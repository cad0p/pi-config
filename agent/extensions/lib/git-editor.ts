/** What answers for git's editor in an agent's shell: `true` keeps the message as git wrote it. A value already set wins.
 * One list for the pi CLI (../git-editor-env.ts), Pi Roam and bb (packages/git-editor-env). */
export const GIT_EDITORS = { GIT_EDITOR: "true", GIT_SEQUENCE_EDITOR: "true" } as const;
