import { execFileSync } from "node:child_process";
import { type ConnectInfo, connectLines, doorLines, httpsAddress, MCP_CLIENTS, profileFor, terminalLines, validDestination } from "@diversify/shared";
import { describe, expect, it } from "vitest";

/** What the setup guide tells the owner to paste (ADR 0030). */
const docker: ConnectInfo = {
  launch: { command: "docker", args: ["exec", "-i", "diversify", "node", "apps/mcp/src/cli.ts"] },
  hosts: ["127.0.0.1", "diversify", "box.tailnet.ts.net"],
  https: true,
  clientPackage: "/cli/diversify.tgz",
};
const spaced: ConnectInfo = { ...docker, launch: { command: "/opt/my node/node", args: ["/srv/diversify/cli.ts"] } };
const ssh = { via: "ssh", destination: "me@server" } as const;
const words = (line: string): string[] =>
  execFileSync("sh", ["-c", `for w in ${line}; do printf '%s\\n' "$w"; done`], { encoding: "utf8" })
    .split("\n")
    .slice(0, -1);

describe("an AI client on another computer, over SSH", () => {
  const lines = connectLines("claude-code", ssh, "claude-code-laptop", docker);

  it("needs nothing installed there, and no quotes a Windows shell would read differently", () => {
    expect(lines.install).toBeNull();
    expect(lines.ask).toEqual({
      file: null,
      text: "ssh me@server docker exec -i diversify node apps/mcp/src/cli.ts connect --profile claude-code-laptop --timeout 10m",
    });
    expect(lines.add).toEqual({
      file: null,
      text: "claude mcp add diversify --scope user -- ssh -T -o BatchMode=yes me@server -- docker exec -i diversify node apps/mcp/src/cli.ts mcp serve --profile claude-code-laptop",
    });
  });

  it("never points the other computer at itself", () => {
    for (const client of MCP_CLIENTS) {
      const { ask, add } = connectLines(client, ssh, client, docker);
      expect(`${ask.text}${add!.text}`).not.toMatch(/localhost|127\.0\.0\.1/);
    }
  });

  it("keeps a path with a space whole on the server", () => {
    const remote = words(connectLines("codex", ssh, "codex", spaced).ask.text).slice(2);
    expect(words(remote.join(" "))).toEqual(["/opt/my node/node", "/srv/diversify/cli.ts", "connect", "--profile", "codex", "--timeout", "10m"]);
  });

  it("says how to hold that computer's SSH key to this one connection", () => {
    expect(lines.restrict).toEqual({
      file: "~/.ssh/authorized_keys",
      text: 'command="docker exec -i diversify node apps/mcp/src/cli.ts mcp serve --profile claude-code-laptop",restrict',
    });
  });

  it("takes only a destination ssh can't read as an option", () => {
    for (const good of ["me@server", "box", "me@100.64.0.1"]) expect(validDestination(good)).toBe(true);
    for (const bad of ["", "me@", "-oProxyCommand=x", "a b", "a;b", "$(id)"]) {
      expect(validDestination(bad)).toBe(false);
      expect(() => connectLines("codex", { via: "ssh", destination: bad }, "codex", docker)).toThrow();
    }
  });
});

describe("the other ways", () => {
  it("over https carries the address in every line", () => {
    const url = "https://box.tailnet.ts.net";
    expect(connectLines("codex", { via: "https", url }, "codex-laptop", docker)).toEqual({
      install: { file: null, text: `npm install -g ${url}/cli/diversify.tgz` },
      ask: { file: null, text: `diversify agent setup codex --url ${url} --profile codex-laptop` },
      add: null,
      restrict: null,
    });
    expect(terminalLines({ via: "https", url }, docker).login.text).toBe(`diversify login --url ${url}`);
  });

  it("takes no address but an https one without a path", () => {
    for (const url of ["http://nas.lan", "https://box/x;id", "https://a@box", "https://box/", "ftp://box", ""]) {
      expect(() => connectLines("codex", { via: "https", url }, "codex", docker)).toThrow();
      expect(() => terminalLines({ via: "https", url }, docker)).toThrow();
    }
    for (const url of ["https://box.ts.net", "https://box.ts.net:8443", "https://[fd7a::1]"])
      expect(connectLines("codex", { via: "https", url }, "codex", docker).ask.text).toContain(url);
  });

  it("on the server itself is the same without ssh", () => {
    const { ask, add } = connectLines("cursor", { via: "here" }, "cursor", docker);
    expect(ask.text).toBe("docker exec -i diversify node apps/mcp/src/cli.ts connect --profile cursor --timeout 10m");
    expect(JSON.parse(add!.text).mcpServers.diversify.command).toBe("docker");
    expect(add!.file).toBe("mcp.json");
  });

  it("gives a person's own terminal a terminal at both ends", () => {
    expect(terminalLines(ssh, docker).login.text).toBe("ssh -t me@server docker exec -t -i diversify node apps/mcp/src/cli.ts login");
    expect(terminalLines({ via: "here" }, docker).login.text).toBe("docker exec -t -i diversify node apps/mcp/src/cli.ts login");
  });
});

describe("the address another computer uses", () => {
  const at = (origin: string, info: Partial<ConnectInfo> = {}) => httpsAddress(origin, { ...docker, ...info });

  it("is the one the panel is open at, when it is https", () => {
    expect(at("https://panel.example.com:8443")).toBe("https://panel.example.com:8443");
  });
  it("is a name the owner allowed when the panel is open on loopback", () => {
    for (const local of ["http://127.0.0.1:8787", "http://localhost:8787", "http://[::1]:8787"]) expect(at(local)).toBe("https://box.tailnet.ts.net");
    expect(at("http://127.0.0.1:8787", { hosts: ["diversify", "192.168.1.5", "localhost"] })).toBeNull();
  });
  it("is none over plain http, whatever the name", () => {
    expect(at("http://192.168.1.5:8787", { https: false })).toBeNull();
    expect(at("http://box.lan:8787", { https: false })).toBeNull();
  });
});

describe("names and the door", () => {
  it("gives each computer a key of its own", () => {
    expect([profileFor("codex", "Laptop"), profileFor("codex", "Мій Mac Pro!"), profileFor("codex", " "), profileFor("codex", "x".repeat(60))]).toEqual([
      "codex-laptop",
      "codex-mac-pro",
      "codex",
      `codex-${"x".repeat(20)}`,
    ]);
  });
  it("keeps the names that are allowed already", () => {
    const door = doorLines("funnel", "mcp.tailnet.ts.net", docker);
    expect(door.env.text).toBe("DIVERSIFY_ALLOWED_HOSTS=diversify,box.tailnet.ts.net\nDIVERSIFY_PUBLIC_MCP_HOST=mcp.tailnet.ts.net");
    expect(door.start.text).toBe("docker compose --profile public-funnel up -d --build");
    expect(door.mcpUrl).toBe("https://mcp.tailnet.ts.net/mcp");
    expect(doorLines("tunnel", "", docker)).toMatchObject({ mcpUrl: null, env: { text: "DIVERSIFY_ALLOWED_HOSTS=diversify,box.tailnet.ts.net" } });
  });
});
