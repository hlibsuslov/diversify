import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { DEFAULT_MAX_BYTES, getJson, USER_AGENT } from "../../src/tokens/providers/http.ts";
import { mockFetch } from "./mockFetch.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

const Doc = z.object({ items: z.array(z.string()) });
const MIB = 1024 * 1024;

/** A body of 1 MiB blocks that never ends on its own; `pulled` counts how many the reader actually asked for. */
function endlessBody(): { response: Response; pulled: () => number } {
  let pulled = 0;
  const block = new Uint8Array(MIB).fill(0x20);
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulled++;
      controller.enqueue(block);
    },
  });
  return { response: new Response(body, { status: 200, headers: { "content-type": "application/json" } }), pulled: () => pulled };
}

describe("getJson default size cap", () => {
  it("stops streaming a body past the default ceiling and reports it", async () => {
    const { response, pulled } = endlessBody();
    mockFetch(() => response);

    const res = await getJson("https://x.example/doc", Doc, "doc", 5_000);

    expect(res).toEqual({ ok: false, status: null, error: `doc: response larger than ${DEFAULT_MAX_BYTES} bytes` });
    expect(pulled()).toBeLessThan(DEFAULT_MAX_BYTES / MIB + 4); // the reader gave up; the stream never ran on
  });

  it("refuses up front when content-length already exceeds it", async () => {
    mockFetch(() => new Response("{}", { status: 200, headers: { "content-length": String(DEFAULT_MAX_BYTES + 1) } }));
    const res = await getJson("https://x.example/doc", Doc, "doc", 5_000);
    expect(res).toMatchObject({ ok: false, error: expect.stringContaining("response larger than") });
  });

  it("reads an ordinary body, and a caller can raise the ceiling for a legitimately large list", async () => {
    const small = { items: ["a", "b"] };
    mockFetch(() => new Response(JSON.stringify(small), { status: 200 }));
    const ok = await getJson("https://x.example/doc", Doc, "doc", 5_000);
    expect(ok.ok && ok.data).toEqual(small);

    const large = JSON.stringify({ items: ["x".repeat(DEFAULT_MAX_BYTES + MIB)] });
    mockFetch(() => new Response(large, { status: 200 }));
    expect((await getJson("https://x.example/doc", Doc, "doc", 5_000)).ok).toBe(false);
    const raised = await getJson("https://x.example/doc", Doc, "doc", 5_000, { maxBytes: DEFAULT_MAX_BYTES * 2 });
    expect(raised.ok && raised.data.items[0]!.length).toBe(DEFAULT_MAX_BYTES + MIB);
  });
});

describe("getJson identity", () => {
  it("introduces itself as diversify/<version>", async () => {
    const fetchMock = mockFetch(() => new Response(JSON.stringify({ items: [] }), { status: 200, headers: { "content-type": "application/json" } }));
    await getJson("https://provider.example/list", Doc, "test", 1000);
    const headers = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].headers as Record<string, string>;
    expect(headers["user-agent"]).toMatch(/^diversify\/\d+\.\d+\.\d+/);
    expect(USER_AGENT).toBe(headers["user-agent"]);
  });
});
