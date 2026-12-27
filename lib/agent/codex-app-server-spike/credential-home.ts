import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

export type CredentialHome = {
  root: string;
  home: string;
  /** Idempotent; throws if the directory still exists afterwards. */
  remove: () => void;
};

// Single owner of the one credential copy per run: a 0700 mkdtemp dir holding `home/auth.json` (0600),
// copied (never read) from `source`. Removed on normal exit, SIGINT/SIGTERM and uncaught errors.
// `beforeRemove` must stop AND wait for every child that may still write into the directory (see
// stopAndWait); there is no fixed sleep.
export const createCredentialHome = (source: string, beforeRemove: () => void): CredentialHome => {
  mkdirSync("/tmp/opencode", { recursive: true });
  const root = mkdtempSync("/tmp/opencode/codex-spike-auth-");
  chmodSync(root, 0o700);
  const home = join(root, "home");
  mkdirSync(home, { mode: 0o700 });
  copyFileSync(source, join(home, "auth.json"));
  chmodSync(join(home, "auth.json"), 0o600);
  let removed = false;
  const remove = () => {
    if (removed) return;
    beforeRemove();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    if (existsSync(root)) throw new Error(`credential temp dir not removed: ${root}`);
    removed = true;
  };
  // exit handlers must not throw: report loudly and fail the exit code instead
  const safeRemove = () => {
    try {
      remove();
    } catch (error) {
      console.error(error);
      process.exitCode = 1;
    }
  };
  process.on("exit", safeRemove);
  for (const [signal, code] of [
    ["SIGINT", 130],
    ["SIGTERM", 143],
  ] as const)
    process.on(signal, () => (safeRemove(), process.exit(code)));
  for (const event of ["uncaughtException", "unhandledRejection"] as const)
    process.on(event, (error) => {
      safeRemove();
      console.error(error);
      process.exit(1);
    });
  return { root, home, remove };
};
