// Every AI call goes through the host the user chose (T3 Code or Orca). Mozel reads, keeps, forwards and checks no
// AI credential, calls no model's API and starts no agent's program to get an answer. These are the refusal texts.

/** A kept conversation of no host (main/agent/kept-threads.ts), asked for what only an agent's program can do. */
export const READ_ONLY_WORDS =
  'This conversation can only be read: an agent answers only through the host you chose in Settings › Agents (T3 Code or Orca)';

/** The handler of what only a host's conversation can be asked. */
export const refused = (): never => {
  throw new Error(READ_ONLY_WORDS);
};
