import { spawnSync } from "node:child_process";

export type StopTarget = {
  pid: number;
  /** Signal the whole process group (the pid must be its leader). */ group?: boolean;
};

const sleepSync = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// Zombies still answer kill(pid, 0) while the event loop is blocked, so liveness is read from `ps`.
const alive = (target: StopTarget) =>
  spawnSync("ps", ["-e", "-o", "pid=,pgid=,stat="], { encoding: "utf8" })
    .stdout.split("\n")
    .map((line) => line.trim().split(/\s+/))
    .some(
      ([pid, pgid, stat]) =>
        Number(target.group ? pgid : pid) === target.pid &&
        stat !== undefined &&
        !stat.startsWith("Z"),
    );

const signal = (target: StopTarget, name: NodeJS.Signals) => {
  try {
    process.kill(target.group ? -target.pid : target.pid, name);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
};

const waitGone = (targets: StopTarget[], ms: number) => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (!targets.some(alive)) return true;
    sleepSync(50);
  }
  return !targets.some(alive);
};

// Synchronous (usable in `exit` handlers): SIGTERM, wait for every target to be gone, SIGKILL after the
// grace period. Returns the targets that survived even SIGKILL.
export const stopAndWait = (targets: StopTarget[], graceMs = 3000, killMs = 3000) => {
  targets.forEach((target) => signal(target, "SIGTERM"));
  if (waitGone(targets, graceMs)) return [];
  targets.forEach((target) => signal(target, "SIGKILL"));
  waitGone(targets, killMs);
  return targets.filter(alive);
};
