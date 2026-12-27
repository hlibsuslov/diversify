import { toast } from "sonner";
import { tNow } from "@/lib/i18n";
import { react, setLost } from "./engine-news";
import { says, toned } from "./toast-mood";

/** A browser reopens a dropped stream by itself in a few seconds: only a longer silence is worth saying. */
export const LOST_MS = 10_000;
const ID = "connection";

/** Says that the server went silent, or never spoke, and in the same pop-up that it is back. */
export function watchConnection() {
  let lost = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const down = () => {
    if (lost || timer) return;
    timer = setTimeout(() => {
      lost = true;
      setLost(true);
      toast.warning(toned("warning", tNow("app.cannotReach")), { id: ID, duration: Infinity, description: tNow("live.lost"), ...says("away") });
    }, LOST_MS);
  };
  down();
  return {
    down,
    up() {
      clearTimeout(timer);
      timer = undefined;
      if (!lost) return;
      lost = false;
      setLost(false);
      react("resume");
      toast.success(tNow("live.back"), { id: ID, duration: 5_000, description: null, ...says("resume") });
    },
    stop() {
      clearTimeout(timer);
      toast.dismiss(ID);
    },
  };
}
