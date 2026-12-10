/** What the owner chose to skip. Browser-only on purpose: setup progress itself is derived from server state. */
export type SetupFlag = "later" | "no-destinations";

const key = (flag: SetupFlag) => `accrue.setup.${flag}`;

export function getSetupFlag(flag: SetupFlag): boolean {
  try {
    return localStorage.getItem(key(flag)) === "1";
  } catch {
    return false;
  }
}

export function setSetupFlag(flag: SetupFlag): void {
  try {
    localStorage.setItem(key(flag), "1");
  } catch {
    // Private mode: the stepper just shows again next time.
  }
}
