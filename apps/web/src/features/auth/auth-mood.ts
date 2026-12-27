/** What the mascot does over the screens before the app opens (docs/design/mascot.md). */
import type { PictureMood } from "@/components/common/mascot-picture";
import type { SignInFailure } from "./wallet-signin";

/** `calm`: what it does until a wallet is asked. It looks up while the wallet has the word. */
export function signInMood(calm: PictureMood, pending: boolean, failure: SignInFailure | undefined): PictureMood {
  if (pending || failure === "pending") return "wait";
  return failure ? "rest" : calm;
}
