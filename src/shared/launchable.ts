// Whether opening a file would run it. Paths named in a conversation, a tool call, a terminal or a review open with
// `shell.openPath`, and those paths are text an agent or a program wrote. Opening an app, a script, an installer or a
// link file runs it (a file made on this Mac carries no quarantine, so Gatekeeper asks nothing), so such a file is
// shown in its folder instead.

/** Folders the system treats as one item and runs or loads when opened (compared in lower case). */
const BUNDLES = new Set(['app', 'appex', 'bundle', 'framework', 'plugin', 'prefpane', 'saver', 'kext', 'systemextension', 'xpc', 'qlgenerator', 'mdimporter', 'osax', 'action', 'workflow', 'scptd', 'pkg', 'mpkg']);
/** Files the system runs, installs, mounts or follows when they are opened. */
const FILES = new Set([
  // Scripts and their launchers.
  'command', 'tool', 'terminal', 'sh', 'bash', 'zsh', 'csh', 'tcsh', 'ksh', 'fish', 'py', 'pyw', 'pyc', 'rb', 'pl', 'scpt', 'applescript', 'jar', 'shortcut',
  // Installers, disk images, profiles.
  'dmg', 'mobileconfig', 'configprofile',
  // Files that lead elsewhere when opened.
  'webloc', 'inetloc', 'fileloc', 'url', 'desktop', 'lnk',
  // Windows and Linux programs.
  'exe', 'msi', 'bat', 'cmd', 'com', 'ps1', 'vbs', 'appimage', 'deb', 'rpm', 'run',
]);

/** True for a file or bundle that opening would run: an extension in these lists, or a file marked executable. */
export function launchable(name: string, kind: { directory: boolean; executable: boolean }): boolean {
  if (!kind.directory && kind.executable) return true;
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return false;
  const ext = name.slice(dot + 1).toLowerCase();
  return BUNDLES.has(ext) || (!kind.directory && FILES.has(ext));
}
