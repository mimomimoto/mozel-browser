// An agent's program as a line process (main/agent/line-process.ts): what it is started with, here its priority.
import assert from 'node:assert/strict';
import os from 'node:os';
import { test } from 'node:test';
import { GENTLE_PRIORITY, startLineProcess } from '../src/main/agent/line-process.ts';

const started = (gentle: boolean): Promise<number> =>
  new Promise((resolve, reject) => {
    // A program that says its own priority, as the system has it, and ends.
    const child = startLineProcess({
      program: process.execPath,
      args: ['-e', "process.stdout.write(JSON.stringify({ nice: require('node:os').getPriority() }) + '\\n')"],
      cwd: process.cwd(),
      env: { ...(process.env as Record<string, string>) },
      gentle,
      onLine: (value) => resolve((value as { nice: number }).nice),
      onExit: (code, said) => (code === 0 ? undefined : reject(new Error(said))),
    });
    void child;
  });

test('an agent’s program that gives way runs at a lower priority, and what it starts inherits it; one that does not runs as Mozel does', async () => {
  const own = os.getPriority();
  assert.equal(await started(false), own);
  // (Set the moment it is started; the program asks for its own later, once it runs. A priority can only be lowered.)
  assert.equal(await started(true), Math.max(own, GENTLE_PRIORITY));
});
