import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@/index.css";
import { App } from "@/App";
import { hasUnsavedChanges } from "@/features/settings/leave-guard";
import { reloadOnce } from "@/lib/reload-once";

// A tab opened before an upgrade asks for a page's file that is gone: the new page has the new names.
window.addEventListener("vite:preloadError", () => {
  if (!hasUnsavedChanges() && reloadOnce(window.sessionStorage, Date.now())) window.location.reload();
});

async function start() {
  // Dev-only: VITE_MOCK=1 swaps the network for an in-memory API. The branch is
  // statically dead in production builds, so the mock module is never bundled.
  if (import.meta.env.VITE_MOCK === "1" || import.meta.env.MODE === "mock") {
    const { installMock } = await import("@/dev/mock");
    installMock();
  }
  const root = document.getElementById("root");
  if (!root) throw new Error("Missing #root");
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

/** Keep the brand animation up for at least one full loop and a little more, then fade it out. */
const SPLASH_MIN_MS = 2000;

function hideSplash() {
  const boot = document.getElementById("boot");
  if (!boot) return;
  window.setTimeout(
    () => {
      boot.classList.add("hide");
      window.setTimeout(() => boot.remove(), 400);
    },
    Math.max(0, SPLASH_MIN_MS - performance.now()),
  );
}

void start().finally(hideSplash);
