import { test as base } from "../support/fixtures.ts";
import { type RealServer, startServer } from "./server-process.ts";

interface WorkerFixtures {
  /** The panel build of global-setup.ts. */
  webDir: string;
  /**
   * A fresh server for each worker. The tests of a file run in order in one worker and share it: the first makes the
   * owner with the single-use setup code, the later ones need that owner. A repeat (--repeat-each) or a retry runs in
   * another worker, so it gets a new server and a new setup code.
   */
  realServer: RealServer;
}

export const test = base.extend<object, WorkerFixtures>({
  // Workers start after global setup and inherit its environment.
  webDir: [process.env.E2E_WEB_DIR ?? "", { scope: "worker" }],
  realServer: [
    async ({ webDir }, use) => {
      if (!webDir) throw new Error("E2E_WEB_DIR is not set: e2e/real/global-setup.ts builds the panel first");
      const server = await startServer(webDir);
      await use(server);
      await server.stop();
    },
    { scope: "worker", timeout: 90_000 },
  ],
  baseURL: async ({ realServer }, use) => {
    await use(realServer.url);
  },
});

export { expect } from "../support/fixtures.ts";
