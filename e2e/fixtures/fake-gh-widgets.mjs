#!/usr/bin/env node
// A stand-in for GitHub's gh as the dashboard's sources call it (e2e/dashboard.spec.ts): `pr list … --json …` in a
// project's folder, and `api /advisories?…`. It answers from files (FAKE_GH_PRS: the list `gh pr list --json` would print;
// FAKE_GH_ADVISORIES: what `gh api /advisories` would print, tests/fixtures/widgets/gh-advisories.json) and writes every
// call, its arguments and its folder, to FAKE_GH_LOG. No network, no account.
//
// The answers' shapes are recorded from the real program (tests/fixtures/widgets/); other arguments are not the real
// program's behaviour: it says it does not know them and exits with 1.

import { appendFileSync, readFileSync } from 'node:fs';

const args = process.argv.slice(2);
if (process.env.FAKE_GH_LOG) appendFileSync(process.env.FAKE_GH_LOG, `${JSON.stringify({ args, cwd: process.cwd(), prompts: process.env.GH_PROMPT_DISABLED ?? null })}\n`);
if (process.env.FAKE_GH_FAIL) {
  process.stderr.write(`${process.env.FAKE_GH_FAIL}\n`);
  process.exit(1);
}
if (args[0] === 'pr' && args[1] === 'list') {
  process.stdout.write(process.env.FAKE_GH_PRS ? readFileSync(process.env.FAKE_GH_PRS, 'utf8') : '[]\n');
  process.exit(0);
}
if (args[0] === 'api' && String(args[1]).startsWith('/advisories?')) {
  process.stdout.write(process.env.FAKE_GH_ADVISORIES ? readFileSync(process.env.FAKE_GH_ADVISORIES, 'utf8') : '[]\n');
  process.exit(0);
}
process.stderr.write(`fake gh: unknown command ${args.join(' ')}\n`);
process.exit(1);
