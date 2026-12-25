// Whether opening a file would run it. Paths named in a conversation, a tool call, a terminal or a review open with
// `shell.openPath`, and those paths are text an agent or a program wrote. Opening an app, a script, an installer or a
// link file runs it (a file made on this Mac carries no quarantine, so Gatekeeper asks nothing), so such a file is
// shown in its folder instead.

/** Folders the system treats as one item and runs or loads when opened (compared in lower case). */
const BUNDLES = new Set(['app', 'appex', 'bundle', 'framework', 'plugin', 'prefpane', 'saver', 'kext', 'systemextension', 'xpc', 'qlgenerator', 'mdimporter', 'osax', 'action', 'caction', 'definition', 'workflow', 'scptd', 'pkg', 'mpkg', 'component', 'service', 'menu', 'colorpicker', 'wdgt', 'mailbundle', 'playground', 'sparsebundle']);
/** Files the system runs, installs, mounts or follows when they are opened. */
const FILES = new Set([
  // Scripts and their launchers.
  'command', 'tool', 'terminal', 'term', 'sh', 'bash', 'zsh', 'csh', 'tcsh', 'ksh', 'fish', 'py', 'pyw', 'pyc', 'rb', 'pl', 'scpt', 'applescript', 'wflow', 'jar', 'jnlp', 'class', 'shortcut',
  // Installers, disk images, profiles.
  'dmg', 'iso', 'img', 'cdr', 'smi', 'toast', 'sparseimage', 'xip', 'mobileconfig', 'configprofile', 'mobileprovision', 'provisionprofile',
  // Files that lead elsewhere when opened.
  'webloc', 'inetloc', 'fileloc', 'ftploc', 'afploc', 'vncloc', 'mailloc', 'newsloc', 'atloc', 'url', 'desktop', 'lnk',
  // Windows and Linux programs.
  'exe', 'msi', 'msp', 'msix', 'appx', 'bat', 'cmd', 'com', 'scr', 'pif', 'cpl', 'msc', 'hta', 'reg', 'scf', 'gadget', 'ps1', 'vbs', 'vbe', 'jse', 'wsf', 'wsh', 'appimage', 'deb', 'rpm', 'run',
]);

/** True for a file or bundle that opening would run: an extension in these lists, or a file marked executable. */
export function launchable(name: string, kind: { directory: boolean; executable: boolean }): boolean {
  if (!kind.directory && kind.executable) return true;
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return false;
  const ext = name.slice(dot + 1).toLowerCase();
  return BUNDLES.has(ext) || (!kind.directory && FILES.has(ext));
}
