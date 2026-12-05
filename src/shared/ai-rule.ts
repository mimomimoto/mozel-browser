// AI only through a host, no AI credentials in Mozel: every AI call
// Mozel makes goes through the host the user chose (T3 Code or Orca; Settings › Agents › Mozel's own AI); Mozel
// reads, keeps, forwards and checks no AI credential, calls no model's API and starts no agent's program to get an
// answer. Where something fails, the words say which host it needs. The words of the places that refuse are here.

/** An old conversation of Mozel's own engine, sent to: its program is not started. */
export const ENGINE_STARTS_NOTHING =
  'Mozel no longer starts an agent’s program itself: its AI goes only through the host you chose in Settings › Agents. This conversation was one of Mozel’s own; go on in T3 Code or Orca';

/** Another account of an agent, with a sign-in kept in Mozel's profile: not offered. */
export const ACCOUNTS_ARE_THE_HOSTS =
  'Mozel keeps no sign-in of an agent’s: another account is made in the host you use (T3 Code’s or Orca’s providers)';
