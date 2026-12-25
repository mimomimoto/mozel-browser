#!/usr/bin/env node
// Stand-in for 1Password's program (`op`): `op read --no-newline <reference>` prints a value for the references below
// and otherwise fails as `op` does ("[ERROR] <date> <time> <words>" on stderr, exit 1). The error words follow op's
// documentation; they are not recorded.

const args = process.argv.slice(2);
const fail = (words) => {
  process.stderr.write(`[ERROR] 2026/11/16 12:00:00 ${words}\n`);
  process.exit(1);
};

if (args[0] !== 'read') fail(`unknown command "${args[0] ?? ''}" for "op"`);
const reference = args.filter((arg) => !arg.startsWith('--')).at(1) ?? '';
const values = { 'op://Work/Deploy/token': 'value-from-the-vault-42' };
if (reference.startsWith('op://Locked/')) fail('You are not currently signed in. Run the sign-in of 1Password first.');
if (!(reference in values)) fail(`could not read secret '${reference}': isn't an item in any vault`);
process.stdout.write(args.includes('--no-newline') ? values[reference] : `${values[reference]}\n`);
