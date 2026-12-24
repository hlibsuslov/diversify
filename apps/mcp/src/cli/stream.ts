import { requestHeaders, type ClientConfig } from "../client.ts";

const MOST = 1_000_000;

/**
 * Every message of the engine's event stream until `signal`; a lost connection is made again, ever more slowly. `on` gets the parsed
 * JSON as it came. The engine opens each connection with a "state" message, so whoever has to catch up does it on that one.
 */
export async function listen(
  config: ClientConfig,
  o: { fetch: typeof fetch; signal: AbortSignal; on: (message: unknown) => void; lost?: (why: "signin" | "away") => void },
): Promise<void> {
  let wait = 1_000;
  while (!o.signal.aborted) {
    try {
      const res = await o.fetch(`${config.baseUrl}/api/stream`, {
        headers: { ...requestHeaders(config), accept: "text/event-stream" },
        signal: o.signal,
        redirect: "error",
      });
      if (res.status === 401 || res.status === 403) {
        o.lost?.("signin");
        return;
      }
      if (res.ok && res.body) {
        wait = 1_000;
        let rest = "";
        for await (const part of res.body.pipeThrough(new TextDecoderStream())) {
          rest += part;
          const messages = rest.split("\n\n");
          rest = messages.pop()!;
          if (rest.length > MOST) rest = "";
          for (const message of messages) {
            if (!message.startsWith("data: ")) continue;
            let parsed: unknown;
            try {
              parsed = JSON.parse(message.slice(6));
            } catch {
              continue;
            }
            o.on(parsed);
          }
        }
      }
    } catch {
      // Down or restarting: tried again below.
    }
    if (o.signal.aborted) return;
    o.lost?.("away");
    await new Promise<void>((next) => {
      const now = () => {
        clearTimeout(timer);
        o.signal.removeEventListener("abort", now);
        next();
      };
      const timer = setTimeout(now, wait);
      o.signal.addEventListener("abort", now);
    });
    wait = Math.min(60_000, wait * 2);
  }
}
