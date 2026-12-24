import { Socket } from "node:net";

/**
 * The server's tests reach nothing outside this machine: a real price or a real node made a test pass in one place and fail in another.
 * Every connection goes through `Socket.connect`, whatever opened it (fetch, node:https); one to another host fails like a dead network,
 * with a code Node itself uses, so the code under test takes its usual path.
 */
const HERE = new Set(["localhost", "127.0.0.1", "::1", "0.0.0.0"]);

const connect = Socket.prototype.connect as (this: Socket, ...args: unknown[]) => Socket;
Socket.prototype.connect = function (this: Socket, ...args: unknown[]): Socket {
  // `net.connect` hands over its arguments already sorted, as an array inside the first one.
  const first = Array.isArray(args[0]) ? (args[0] as unknown[])[0] : args[0];
  const to =
    typeof first === "object" && first !== null ? (first as { host?: string; path?: string }) : { host: typeof args[1] === "string" ? args[1] : undefined };
  if (to.path || !to.host || HERE.has(to.host)) return connect.apply(this, args);
  const error = Object.assign(new Error(`connect ENETUNREACH ${to.host}: tests have no network`), { code: "ENETUNREACH", syscall: "connect" });
  process.nextTick(() => this.destroy(error));
  return this;
} as Socket["connect"];
