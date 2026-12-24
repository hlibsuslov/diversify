import type { LookupAddress } from "node:dns";
import { Socket } from "node:net";

/**
 * The server's tests reach nothing outside this machine: a real price or a real node made a test pass in one place and fail in another.
 * Every connection goes through `Socket.connect`, whatever opened it (fetch, node:https); one to another host fails like a dead network,
 * with a code Node itself uses, so the code under test takes its usual path.
 * A connection that brings its own `lookup` (safe-fetch.ts) is judged by the address that gives: a test may stand in for any host here.
 */
const HERE = new Set(["localhost", "127.0.0.1", "::1", "0.0.0.0"]);

type Found = (error: Error | null, address?: string | LookupAddress[], family?: number) => void;
type Lookup = (host: string, options: object, done: Found) => void;
interface Target {
  host?: string | undefined;
  path?: string | undefined;
  lookup?: Lookup | undefined;
}

const unreachable = (host: string): Error =>
  Object.assign(new Error(`connect ENETUNREACH ${host}: tests have no network`), { code: "ENETUNREACH", syscall: "connect" });

const onlyHere =
  (lookup: Lookup): Lookup =>
  (host, options, done) =>
    lookup(host, options, (error, address, family) => {
      const found = Array.isArray(address) ? address.map((a) => a.address) : [address ?? ""];
      if (!error && !found.every((a) => HERE.has(a))) return done(unreachable(host));
      done(error, address, family);
    });

const connect = Socket.prototype.connect as (this: Socket, ...args: unknown[]) => Socket;
Socket.prototype.connect = function (this: Socket, ...args: unknown[]): Socket {
  // `net.connect` hands over its arguments already sorted, as an array inside the first one.
  const first = Array.isArray(args[0]) ? (args[0] as unknown[])[0] : args[0];
  const to: Target = typeof first === "object" && first !== null ? first : { host: typeof args[1] === "string" ? args[1] : undefined };
  if (to.path || !to.host || HERE.has(to.host)) return connect.apply(this, args);
  if (to.lookup) {
    to.lookup = onlyHere(to.lookup);
    return connect.apply(this, args);
  }
  const { host } = to;
  process.nextTick(() => this.destroy(unreachable(host)));
  return this;
} as Socket["connect"];
