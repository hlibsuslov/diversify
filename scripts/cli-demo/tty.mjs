// Loaded into the command line before it starts (`node --import`): its pipes answer as a terminal of a fixed size, so that it prints what it
// prints in one, on every system and without a native module. The default engine address is led to the demo's own port, so a real engine on
// this computer is never spoken to.
import "./clock.mjs";

const [columns, rows] = process.env.DEMO_SIZE.split("x").map(Number);
for (const stream of [process.stdin, process.stdout, process.stderr]) Object.assign(stream, { isTTY: true, columns, rows });
process.stdin.setRawMode = () => process.stdin;

const { fetch } = globalThis;
globalThis.fetch = (input, init) => {
  const url = new URL(String(input));
  if (url.origin !== "http://127.0.0.1:8787") throw new Error(`The demo speaks only to its own engine, not to ${url.host}`);
  url.port = process.env.DEMO_PORT;
  return fetch(url, init);
};
