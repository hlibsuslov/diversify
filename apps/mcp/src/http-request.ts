import type { IncomingMessage } from "node:http";

/** What the MCP endpoint and the public door's pages share: a refusal of this layer, bounds, and a request's body read within its limit. */

/** An answer of this layer, before MCP has a say. */
export class Refusal extends Error {
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly code: number;
  constructor(status: number, message: string, headers: Record<string, string> = {}, code = -32_000) {
    super(message);
    this.status = status;
    this.headers = headers;
    this.code = code;
  }
}

async function readText(req: IncomingMessage, limit: number): Promise<string> {
  const tooLarge = new Refusal(413, `The request is larger than ${limit / 1024} KB.`);
  if (Number(req.headers["content-length"]) > limit) throw tooLarge;
  const chunks: Buffer[] = [];
  let size = 0;
  // The connection stays open for the answer: the rest of a body that is too large is read and dropped.
  for await (const chunk of req.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) throw tooLarge;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** So many in any window of time, whoever asks. */
export class Budget {
  private used = 0;
  private until = 0;
  private readonly most: number;
  private readonly windowMs: number;
  constructor(most: number, windowMs: number) {
    this.most = most;
    this.windowMs = windowMs;
  }
  take(): boolean {
    const now = Date.now();
    if (now >= this.until) [this.used, this.until] = [0, now + this.windowMs];
    return ++this.used <= this.most;
  }
}

/**
 * Places where the newcomer always gets in and the oldest one makes room: for what has not said yet what it wants. Turning newcomers away
 * would let a few slow senders keep an emergency stop out.
 */
export class Queue<T> {
  private readonly held = new Map<T, { key: string; drop: () => void }>();
  private readonly limit: { total: number; perKey: number };
  constructor(limit: { total: number; perKey: number }) {
    this.limit = limit;
  }

  add(item: T, drop: () => void, key = ""): void {
    this.held.set(item, { key, drop });
    const mine = [...this.held].filter(([, h]) => h.key === key);
    const oldest = mine.length > this.limit.perKey ? mine[0] : this.held.size > this.limit.total ? [...this.held][0] : undefined;
    if (!oldest) return;
    this.held.delete(oldest[0]);
    oldest[1].drop();
  }

  delete(item: T): void {
    this.held.delete(item);
  }
}

/** Bodies on their way, so many at once: when too many are, the oldest one still coming makes room. */
export class Arrivals {
  private readonly queue: Queue<IncomingMessage>;
  constructor(limit: { total: number; perKey: number }) {
    this.queue = new Queue(limit);
  }

  async text(req: IncomingMessage, limit: number, key = ""): Promise<string> {
    const dropped = new Promise<never>((_, drop) => {
      const late = new Refusal(408, "This request took too long to arrive while others waited. Repeat it.", { connection: "close" });
      this.queue.add(req, () => drop(late), key);
    });
    try {
      return await Promise.race([readText(req, limit), dropped]);
    } finally {
      this.queue.delete(req);
    }
  }
}
