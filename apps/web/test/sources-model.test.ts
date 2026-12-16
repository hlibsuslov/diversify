/** Previews on Settings › Data sources: what a template gives for a value that belongs to nobody, and where "Ask AI" goes. */
import { describe, expect, it } from "vitest";
import { aiHost, checkerExample, explorerExample } from "../src/features/settings/sources-model.ts";

describe("an explorer link preview", () => {
  it("fills {} with an example value of the chain's kind", () => {
    expect(explorerExample("https://etherscan.io/address/{}", "ethereum", "address")).toBe(
      "https://etherscan.io/address/0x000000000000000000000000000000000000dEaD",
    );
    expect(explorerExample("https://solscan.io/account/{}", "solana", "address")).toBe("https://solscan.io/account/11111111111111111111111111111111");
    expect(explorerExample(" http://localhost:4000/tx/{} ", "ethereum", "tx")).toBe(`http://localhost:4000/tx/0x${"0".repeat(64)}`);
  });

  it("gives none for a template the server would refuse", () => {
    for (const bad of [
      "https://etherscan.io/address/",
      "http://etherscan.io/address/{}",
      "https://{}.example.org/x",
      "ftp://x.example/{}",
      "https://x.example/{}/{}?q={a}",
    ])
      expect(explorerExample(bad, "ethereum", "address"), bad).toBeNull();
  });
});

describe("a custom checker preview", () => {
  it("fills and encodes {address}, {chain} and {chainId} for an example Ethereum token", () => {
    expect(checkerExample("https://check.example/{chainId}/{chain}/{address}")).toBe(
      "https://check.example/1/ethereum/0x000000000000000000000000000000000000dEaD",
    );
  });

  it("gives none without {address} or with a marker it does not know", () => {
    expect(checkerExample("https://check.example/{chainId}")).toBeNull();
    expect(checkerExample("https://check.example/{address}/{token}")).toBeNull();
  });
});

describe("where Ask AI goes", () => {
  it("names the assistant's host, or none for a custom address that is not valid yet", () => {
    expect(aiHost("chatgpt", "")).toBe("chatgpt.com");
    expect(aiHost("perplexity", "")).toBe("www.perplexity.ai");
    expect(aiHost("custom", "http://localhost:3000/?q={prompt}")).toBe("localhost:3000");
    expect(aiHost("custom", "https://ai.example.org/")).toBeNull();
  });
});
