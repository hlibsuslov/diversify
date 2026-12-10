import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Default server address. Point the dev proxy at another backend with ACCRUE_API_TARGET=http://127.0.0.1:8790.
const API_TARGET = process.env.ACCRUE_API_TARGET ?? "http://127.0.0.1:8787";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  server: {
    port: 5173,
    // `changeOrigin` stays off so the server sees the browser's Origin/Host for its CSRF and cookie checks.
    proxy: { "/api": { target: API_TARGET, ws: false } },
  },
  build: { outDir: "dist", sourcemap: false, chunkSizeWarningLimit: 700 },
});
