// A program on this computer as an extension speaks to one (native messaging): it answers what it is asked, and in the
// ways real programs answer (in two parts, two answers at once, a long one, none and out). The tests write it out with a
// first line of their own that names this Node. Its comings and goings go to PROBE_LOG.
const { appendFileSync, writeSync } = require('node:fs');

const note = (line) => {
  if (process.env.PROBE_LOG) appendFileSync(process.env.PROBE_LOG, `${line}\n`);
};
const parts = (value) => {
  const body = Buffer.from(JSON.stringify(value), 'utf8');
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length);
  return [head, body];
};
/** All of it, however little the pipe takes at once. */
const write = (buffer) => {
  for (let at = 0; at < buffer.length; ) {
    try {
      at += writeSync(1, buffer, at);
    } catch (error) {
      if (error.code !== 'EAGAIN') throw error;
    }
  }
};

note(`start ${process.pid} ${process.argv.slice(2).join(' ')} in ${process.cwd()}`);
process.on('exit', () => note(`end ${process.pid}`));
let held = Buffer.alloc(0);
process.stdin.on('data', (chunk) => {
  held = Buffer.concat([held, chunk]);
  while (held.length >= 4 && held.length >= 4 + held.readUInt32LE(0)) {
    const length = held.readUInt32LE(0);
    let asked;
    try {
      asked = JSON.parse(held.toString('utf8', 4, 4 + length));
    } catch (error) {
      asked = { broken: error.message };
    }
    held = held.subarray(4 + length);
    if (asked.inParts) {
      const [head, body] = parts({ inParts: 'whole' });
      write(head);
      setTimeout(() => write(body), 40);
    } else if (asked.twice) write(Buffer.concat([...parts({ n: 1 }), ...parts({ n: 2 })]));
    else if (asked.long) write(Buffer.concat(parts({ long: 'x'.repeat(asked.long) })));
    else if (asked.garbage) write(Buffer.from('this is no message'));
    else if (asked.stays) process.stdin.removeAllListeners('end');
    else if (asked.goes) process.exit(0);
    else write(Buffer.concat(parts({ echo: asked })));
  }
});
process.stdin.on('end', () => process.exit(0));
// It stays until it is told to go (a program that never reads the end of its input included).
setInterval(() => undefined, 1_000);
