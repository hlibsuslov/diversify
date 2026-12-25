import { LANE_SWITCH_WAIT, laneSwitchOff, movesOff, signingOff } from "@diversify/shared";
import { describe, expect, it } from "vitest";

// The owner's switches were read in three places, each with its own list (the funder's gate, the stepper before a signature, a
// transfer's `retry`). They are one function now; this holds it to what each of the three used to say, for every combination.

const BOOLS = [true, false];
const cases = BOOLS.flatMap((enabled) =>
  BOOLS.flatMap((autoLanes) =>
    BOOLS.flatMap((killSwitch) =>
      BOOLS.flatMap((live) =>
        BOOLS.flatMap((allowLive) =>
          BOOLS.flatMap((vaultUnlocked) =>
            BOOLS.map((paper) => ({
              s: { crossChain: { enabled, autoLanes }, killSwitch, tradingMode: live ? "live" : "paper" },
              allowLive,
              vaultUnlocked,
              paper,
            })),
          ),
        ),
      ),
    ),
  ),
);

describe("the owner's switches for a lane transfer", () => {
  it("are said in one order: cross-chain, automatic transfers, the stop, live trading, the vault", () => {
    const on = { crossChain: { enabled: true, autoLanes: true }, killSwitch: false, tradingMode: "live" };
    const now = { paper: false, allowLive: true, vaultUnlocked: true };
    expect(laneSwitchOff(on, now)).toBeNull();
    const allOff = { crossChain: { enabled: false, autoLanes: false }, killSwitch: true, tradingMode: "paper" };
    const none = { paper: false, allowLive: false, vaultUnlocked: false };
    expect(laneSwitchOff(allOff, none)).toBe("crossChain");
    expect(laneSwitchOff({ ...allOff, crossChain: { enabled: true, autoLanes: false } }, none)).toBe("autoLanes");
    expect(laneSwitchOff({ ...allOff, crossChain: on.crossChain }, none)).toBe("killSwitch");
    expect(laneSwitchOff({ ...on, tradingMode: "paper" }, none)).toBe("live");
    expect(laneSwitchOff(on, { ...none, vaultUnlocked: true })).toBe("live"); // the server's own switch is off
    expect(laneSwitchOff(on, { ...now, vaultUnlocked: false })).toBe("vault");
    expect(LANE_SWITCH_WAIT).toEqual({ crossChain: "off", autoLanes: "off", killSwitch: "stopped", live: "paper", vault: "locked" });
  });

  it("on paper only the flags and the emergency stop count: nothing is signed", () => {
    const on = { crossChain: { enabled: true, autoLanes: true }, killSwitch: false, tradingMode: "paper" };
    expect(laneSwitchOff(on, { paper: true, allowLive: false, vaultUnlocked: false })).toBeNull();
    expect(laneSwitchOff({ ...on, killSwitch: true }, { paper: true, allowLive: false, vaultUnlocked: false })).toBe("killSwitch");
  });

  it("say what the funder's gate said, for every combination", () => {
    for (const c of cases) {
      const was = !c.s.crossChain.enabled
        ? "crossChain"
        : !c.s.crossChain.autoLanes
          ? "autoLanes"
          : c.s.killSwitch
            ? "killSwitch"
            : c.paper
              ? null
              : !(c.allowLive && c.s.tradingMode === "live")
                ? "live"
                : !c.vaultUnlocked
                  ? "vault"
                  : null;
      expect(laneSwitchOff(c.s, c), JSON.stringify(c)).toBe(was);
    }
  });

  it("say what the stepper said before a signature: the flags first (a manual bridge needs no automatic transfers), then what any signature needs", () => {
    for (const c of cases) {
      for (const lane of BOOLS) {
        const flags = !c.s.crossChain.enabled ? "crossChain" : lane && !c.s.crossChain.autoLanes ? "autoLanes" : null;
        expect(movesOff(c.s.crossChain, lane)).toBe(flags);
      }
      const signing = c.s.killSwitch ? "killSwitch" : !(c.allowLive && c.s.tradingMode === "live") ? "live" : !c.vaultUnlocked ? "vault" : null;
      expect(signingOff(c.s, c)).toBe(signing);
    }
  });

  it("say what a transfer's retry went by: the switches the store knows", () => {
    for (const c of cases) {
      const was = !c.s.crossChain.enabled || !c.s.crossChain.autoLanes || c.s.killSwitch || c.s.tradingMode !== "live";
      expect(laneSwitchOff(c.s, { paper: false, allowLive: true, vaultUnlocked: true }) !== null).toBe(was);
    }
  });
});
