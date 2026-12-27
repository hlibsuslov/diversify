import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { ConnectInfo, DeviceWaiting } from "@diversify/shared";
import type { App } from "../app.ts";
import type { Config } from "../config.ts";
import { clientPackage } from "./client-package.ts";
import type { DeviceLogins } from "./device-login.ts";
import { limitKey } from "./password-gate.ts";
import { requireOwner, walletSession, type ZodApi } from "./request.ts";

/** What starts the `diversify` command from a shell on the engine's machine. The image keeps the sources at these paths (Dockerfile). */
function cliLaunch(config: Config): ConnectInfo["launch"] {
  const container = config.container ?? (existsSync("/.dockerenv") ? "diversify" : null);
  if (container) return { command: "docker", args: ["exec", "-i", container, "node", "apps/mcp/src/cli.ts"] };
  return { command: process.execPath, args: [resolve(import.meta.dirname, "../../../mcp/src/cli.ts")] };
}

/** What the setup guide asks while the owner follows it (ADR 0030). Both paths are the owner's alone (http.ts, OWNER_ONLY). */
export function registerConnectRoutes(r: ZodApi, app: App, devices: DeviceLogins): void {
  // The guide asks every 2 seconds, in every tab that has it open.
  const polled = { rateLimit: { max: 300, timeWindow: "1 minute", keyGenerator: limitKey } };

  r.get("/api/auth/device/waiting", { config: polled, schema: { response: { 200: DeviceWaiting } } }, async (req) => {
    walletSession(req);
    return { waiting: devices.waiting() };
  });

  r.get("/api/auth/device/connect-info", { schema: { response: { 200: ConnectInfo } } }, async (req) => {
    requireOwner(req, "reading how to connect");
    return { launch: cliLaunch(app.config), hosts: app.config.allowedHosts, https: app.config.cookieSecure, clientPackage: clientPackage(app.config) };
  });
}
