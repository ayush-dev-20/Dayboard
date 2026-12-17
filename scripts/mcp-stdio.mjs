#!/usr/bin/env node
// A stdio bridge for MCP clients that cannot speak HTTP (V3 feature 09 §7A). It reads one JSON-RPC message per line from stdin,
// posts it to the Dayboard endpoint with the token, and writes each reply as one line on stdout. It holds no data of its own.
//   DAYBOARD_URL=https://your-dayboard/api/mcp DAYBOARD_TOKEN=dbk_… node scripts/mcp-stdio.mjs
import { createInterface } from "node:readline";

const url = process.env.DAYBOARD_URL ?? "http://localhost:3000/api/mcp";
const token = process.env.DAYBOARD_TOKEN;
if (!token) {
  process.stderr.write("Set DAYBOARD_TOKEN to a token made in Settings → Connections.\n");
  process.exit(1);
}

const lines = createInterface({ input: process.stdin });
let chain = Promise.resolve();
lines.on("line", (line) => {
  if (!line.trim()) return;
  chain = chain.then(() => forward(line));
});

async function forward(line) {
  let id = null;
  try {
    id = JSON.parse(line).id ?? null;
  } catch {
    // Not JSON: the server answers with a parse error.
  }
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: line,
    });
    if (res.status === 202) return;
    if (!res.ok) {
      process.stdout.write(
        `${JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32001, message: `Dayboard answered ${res.status}` } })}\n`,
      );
      return;
    }
    process.stdout.write(`${JSON.stringify(await res.json())}\n`);
  } catch {
    process.stdout.write(
      `${JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32002, message: "Could not reach Dayboard" } })}\n`,
    );
  }
}
