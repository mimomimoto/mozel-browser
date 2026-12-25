// Which tmux server Mozel's terminals live on. Normally Mozel's own (`-L mozel`: a socket named "mozel" in tmux's
// folder for this user, shared by every Mozel the user runs). For tests only: MOZEL_TMUX_SOCKET names a socket of the
// test's own (`-S <path>`), so a suite never lists, configures or kills sessions on the user's own Mozel's server. A path
// longer than the system allows for a socket (about 103 bytes on macOS) makes tmux refuse to start, and Mozel then
// runs its shells without tmux, as it does where tmux is missing.

/** tmux's arguments that name Mozel's server, ahead of every command. */
export function tmuxServer(env: Readonly<Record<string, string | undefined>> = process.env): string[] {
  const socket = env['MOZEL_TMUX_SOCKET'];
  return socket ? ['-S', socket] : ['-L', 'mozel'];
}
