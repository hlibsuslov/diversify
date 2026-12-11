/** Deletes the panel build of global-setup.ts. */
import { rmSync } from "node:fs";
import { dirname } from "node:path";

export default function globalTeardown(): void {
  const webDir = process.env.E2E_WEB_DIR;
  if (webDir) rmSync(dirname(webDir), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
