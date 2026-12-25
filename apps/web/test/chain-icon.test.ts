import { CHAINS, type ChainKey } from "@diversify/shared";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ChainIcon } from "../src/components/common/chain-icon.tsx";

const markup = (chain: ChainKey) => renderToStaticMarkup(createElement(ChainIcon, { chain }));

describe("chain icon", () => {
  it("draws the simulator as a neutral flask", () => {
    expect(markup("mock")).toContain("bg-muted");
  });

  it("has a logo of its own for every other chain", () => {
    for (const chain of Object.keys(CHAINS) as ChainKey[]) {
      if (chain === "mock") continue;
      expect(markup(chain), chain).not.toContain("bg-muted");
      expect(markup(chain), chain).toContain("<svg");
    }
  });
});
