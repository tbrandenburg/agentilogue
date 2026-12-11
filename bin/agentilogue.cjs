#!/usr/bin/env node
const { spawn } = require("node:child_process");
const path = require("node:path");

const [major, minor, patch] = process.versions.node.split(".").map(Number);
if (major < 24 || (major === 24 && (minor < 22 || (minor === 22 && patch < 1)))) {
  console.error("Node.js >=24.22.1 is required.");
  process.exit(1);
}

const args = process.argv.slice(2);
if (
  args.length &&
  !(
    args.length === 2 &&
    ["--port", "-p"].includes(args[0]) &&
    /^\d+$/.test(args[1]) &&
    Number(args[1]) > 0 &&
    Number(args[1]) <= 65535
  )
) {
  console.error("Usage: agentilogue [--port <1-65535>]");
  process.exit(1);
}

const app = path.resolve(__dirname, "..");
const child = spawn(
  process.execPath,
  [require.resolve("next/dist/bin/next"), "start", app, "--hostname", "127.0.0.1", ...args],
  { stdio: "inherit" },
);
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
child.on("error", (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
child.on("exit", (code, signal) => {
  process.exitCode = code ?? (signal ? 1 : 0);
});
