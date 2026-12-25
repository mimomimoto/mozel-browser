// Restores the executable bit on node-pty's prebuilt spawn helper. npm does not always
// keep it, and node-pty's own install script may be blocked by npm's allowScripts policy.
import { accessSync, chmodSync, constants, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const helper = path.join(root, 'node_modules/node-pty/prebuilds', `${process.platform}-${process.arch}`, 'spawn-helper');
if (existsSync(helper)) {
  try {
    accessSync(helper, constants.X_OK);
  } catch {
    chmodSync(helper, 0o755);
    console.log('[postinstall] made node-pty spawn-helper executable');
  }
}
