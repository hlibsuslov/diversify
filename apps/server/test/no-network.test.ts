import { createServer } from "node:http";
import { get } from "node:https";
import type { AddressInfo } from "node:net";
import { expect, it } from "vitest";

it("a test reaches this machine and nothing else", async () => {
  await expect(fetch("https://example.com/")).rejects.toMatchObject({ cause: { code: "ENETUNREACH" } });
  await expect(fetch("http://192.0.2.1/")).rejects.toMatchObject({ cause: { code: "ENETUNREACH" } });
  await expect(new Promise((_, reject) => get("https://example.com/").on("error", reject))).rejects.toMatchObject({ code: "ENETUNREACH" });

  // Its own lookup changes nothing for an address outside.
  const lookup = (_host: string, _options: object, done: (e: null, found: { address: string; family: number }[]) => void) =>
    done(null, [{ address: "192.0.2.1", family: 4 }]);
  const outside = new Promise((_, reject) => get("https://example.com/", { lookup: lookup as never }).on("error", reject));
  await expect(outside).rejects.toMatchObject({ code: "ENETUNREACH" });

  const server = createServer((_req, res) => res.end("here"));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  expect(await (await fetch(`http://127.0.0.1:${port}/`)).text()).toBe("here");
  server.close();
});
