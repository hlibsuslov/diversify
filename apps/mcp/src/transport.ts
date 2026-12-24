import { PassThrough, type Readable, type Writable } from "node:stream";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";

/** The longest a call may keep a closed connection open: over the API client's longest timeout. */
export const DRAIN_MS = 120_000;

/**
 * Stdio that answers what it was asked before it closes. The SDK's transport drops calls still running when stdin ends, so a script
 * that pipes its requests in would lose answers, a write's included. Here the end of stdin is passed on once every request is answered.
 */
export class DrainingStdioTransport extends StdioServerTransport {
  /** Ids asked and not answered yet. */
  private readonly open = new Set<string | number>();
  private readonly input: PassThrough;
  private readonly source: Readable;
  private ended = false;

  constructor(stdin: Readable = process.stdin, stdout: Writable = process.stdout) {
    const input = new PassThrough();
    super(input, stdout);
    this.input = input;
    this.source = stdin;
    let rest = "";
    const decoder = new TextDecoder();
    stdin.on("data", (chunk: Buffer) => {
      const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n");
      rest = lines.pop() ?? "";
      for (const line of lines) this.note(line);
      input.write(chunk);
    });
    const end = () => {
      if (this.ended) return;
      this.ended = true;
      setTimeout(() => input.end(), DRAIN_MS).unref();
      this.finish();
    };
    stdin.on("end", end);
    stdin.on("close", end);
    stdin.on("error", end);
  }

  override async send(message: Parameters<StdioServerTransport["send"]>[0]): Promise<void> {
    try {
      await super.send(message);
    } finally {
      if (!("method" in message) && message.id !== undefined) {
        this.open.delete(message.id);
        this.finish();
      }
    }
  }

  override async close(): Promise<void> {
    this.source.pause();
    await super.close();
  }

  private note(line: string): void {
    let m: { id?: unknown; method?: unknown; params?: { requestId?: unknown } } | null;
    try {
      m = JSON.parse(line);
    } catch {
      return;
    }
    // A subscription is never answered, and neither is a cancelled call.
    if (m?.method === "notifications/cancelled") this.open.delete(m.params?.requestId as string);
    else if (typeof m?.method === "string" && m.method !== "subscriptions/listen" && (typeof m.id === "string" || typeof m.id === "number"))
      this.open.add(m.id);
  }

  private finish(): void {
    if (this.ended && this.open.size === 0) this.input.end();
  }
}
