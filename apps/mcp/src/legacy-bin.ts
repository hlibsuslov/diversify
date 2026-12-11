#!/usr/bin/env node
// `accrue-mcp`, the command's name before the rename: kept until 0.4.0 so existing MCP client configs keep working.
// The same server as `diversify-mcp`, after a warning on stderr (stdout carries the MCP protocol).
process.stderr.write("accrue-mcp: warning: accrue-mcp is deprecated, use diversify-mcp (support ends in 0.4.0)\n");
await import("./main.ts");
