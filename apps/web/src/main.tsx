import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@/index.css";
import { App } from "@/App";
import { openingOver } from "@/lib/opening";
import { queryClient } from "@/lib/query-client";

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

/** The mascot stays until the page has its first data, then fades out. */
async function hideSplash() {
  const boot = document.getElementById("boot");
  if (!boot) return;
  await openingOver(queryClient);
  boot.classList.add("hide");
  window.setTimeout(() => boot.remove(), 400);
}

void start().finally(hideSplash);
