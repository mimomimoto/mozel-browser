// What Mozel does with a file it is asked to open (src/shared/launchable.ts): a path named in a conversation or a
// terminal is text an agent or a program wrote, so a file the system would run when opened (an app, a script, an
// installer, a link file) is shown in its folder instead; any other file opens in the app the system has for it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { launchable } from '../src/shared/launchable.ts';

const file = { directory: false, executable: false };
const folder = { directory: true, executable: false };

test('text, code, pictures and documents open; a plain folder opens', () => {
  for (const name of ['app.ts', 'README.md', 'notes.txt', 'plan.board', 'shot.png', 'report.pdf', 'data.json', 'index.html', 'Makefile', '.editorconfig']) assert.equal(launchable(name, file), false, name);
  assert.equal(launchable('src', folder), false);
  assert.equal(launchable('my.folder.v2', folder), false);
  // A folder named like a web site, or like a script, is a folder.
  assert.equal(launchable('example.com', folder), false);
  assert.equal(launchable('tools.sh', folder), false);
});

test('what runs when it is opened is shown instead: apps and bundles, scripts, installers, link files, any file marked executable', () => {
  for (const name of ['Evil.app', 'Thing.bundle', 'Helper.prefPane', 'Flow.workflow', 'Try.playground', 'Disk.sparsebundle', 'Old.wdgt']) assert.equal(launchable(name, folder), true, name);
  // Disk images of every kind, the other link files, an installer's archive, a profile, a script of Windows.
  for (const name of ['Disk.iso', 'Disk.IMG', 'Disk.sparseimage', 'Tools.xip', 'Server.vncloc', 'Server.afploc', 'Server.ftploc', 'Mail.mailloc', 'App.jnlp', 'Team.mobileprovision', 'Flow.wflow', 'page.hta', 'saver.scr', 'keys.reg']) assert.equal(launchable(name, file), true, name);
  for (const name of ['run.command', 'go.tool', 'Shell.terminal', 'setup.sh', 'x.zsh', 'job.py', 'job.rb', 'job.pl', 'Install.pkg', 'Disk.dmg', 'tool.jar', 'Do.scpt', 'Do.applescript', 'Site.webloc', 'Site.inetloc', 'Site.url', 'Here.fileloc', 'Quick.shortcut', 'Setup.EXE', 'run.bat', 'run.cmd', 'run.ps1', 'Profile.mobileconfig']) assert.equal(launchable(name, file), true, name);
  assert.equal(launchable('build', { directory: false, executable: true }), true);
  assert.equal(launchable('notes.txt', { directory: false, executable: true }), true);
});
