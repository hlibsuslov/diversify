import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { compressAssets } from "./vite.compress.ts";

// Default server address. Point the dev proxy at another backend with DIVERSIFY_API_TARGET=http://127.0.0.1:8790.
// The former name ACCRUE_API_TARGET still works until 0.4.0.
if (process.env.ACCRUE_API_TARGET !== undefined && process.env.DIVERSIFY_API_TARGET === undefined) {
  console.warn("ACCRUE_API_TARGET is deprecated, use DIVERSIFY_API_TARGET (support ends in 0.4.0)");
}
const API_TARGET = process.env.DIVERSIFY_API_TARGET ?? process.env.ACCRUE_API_TARGET ?? "http://127.0.0.1:8787";

export default defineConfig({
  plugins: [react(), tailwindcss(), compressAssets()],
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  server: {
    port: 5173,
    // `changeOrigin` stays off so the server sees the browser's Origin/Host for its CSRF and cookie checks.
    proxy: { "/api": { target: API_TARGET, ws: false } },
  },
  build: { outDir: "dist", sourcemap: false, chunkSizeWarningLimit: 700 },
});
