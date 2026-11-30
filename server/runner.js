// Sandboxes. "docker" is the strongest: one locked-down container per session.
// "bwrap" is the light one for a small server: bubblewrap namespaces (no network, read-only system, private /work),
// a seccomp filter, per-process limits, and the node's own cgroup memory and CPU caps.
// "process" runs commands as plain local processes in a temp dir with NO isolation; it exists for tests only
// and refuses to start unless the server is bound to localhost.
import { spawn, execFile } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync, readdirSync, openSync, closeSync , statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
const run = promisify(execFile);

export const DEFAULT_IMAGES = { python: "python:3.12-slim", node: "node:22-slim", shell: "alpine:3.20" };

export function dockerRunner({ images = DEFAULT_IMAGES, memory = "512m", cpus = "1", pids = 256, network = "none", docker = "docker", runtime = "" } = {}) {
  // runtime: an extra OCI runtime registered with dockerd, e.g. "runsc" (gVisor) for a user-space kernel between sessions and the host.
  const rt = runtime ? ["--runtime", runtime] : [];
  return {
    kind: "docker",
    runtime: runtime || "runc",
    images,
    async create(id, worker) {
      const image = images[worker];
      if (!image) throw Object.assign(new Error(`unknown worker "${worker}" (have: ${Object.keys(images).join(", ")})`), { status: 400 });
      const name = "qliphoth-" + id.slice(2, 18);
      await run(docker, ["run", "-d", "--rm", ...rt, "--name", name, "--label", "qliphoth.session=" + id,
        "--network", network, "--memory", memory, "--memory-swap", memory, "--cpus", cpus, "--pids-limit", String(pids),
        "--read-only", "--tmpfs", "/tmp:rw,nosuid,size=256m", "--tmpfs", "/work:rw,exec,nosuid,size=512m,uid=1000,gid=1000",
        "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--user", "1000:1000", "-w", "/work",
        "--env", "HOME=/work", image, "sleep", "infinity"], { timeout: 120_000 });
      return { ref: name, image };
    },
    exec(box, cmd, { onData, signal }) {
      const child = spawn(docker, ["exec", "-w", "/work", box.ref, "sh", "-c", cmd], { stdio: ["ignore", "pipe", "pipe"], signal });
      return wire(child, onData);
    },
    async destroy(box) { await run(docker, ["rm", "-f", box.ref], { timeout: 60_000 }).catch(() => {}); },
    // Removes containers left behind by a crash.
    async sweep() {
      const { stdout } = await run(docker, ["ps", "-aq", "--filter", "label=qliphoth.session"]).catch(() => ({ stdout: "" }));
      const ids = stdout.split(/\s+/).filter(Boolean);
      if (ids.length) await run(docker, ["rm", "-f", ...ids]).catch(() => {});
      return ids.length;
    },
  };
}

/** Light sandbox: bubblewrap (setuid, with unprivileged user namespaces switched off on the host so code inside cannot make its own),
 *  no network, read-only /usr, a private /work per session, a seccomp filter, process and file-size limits,
 *  and oom_score_adj 1000 so the session, not the node, is what the kernel stops when memory runs out. */
const HAS_CHOOM = ["/usr/bin/choom", "/bin/choom", "/usr/sbin/choom"].some((p) => { try { return statSync(p).isFile(); } catch { return false; } });
export function bwrapRunner({ root, workers, seccomp = "", bwrap = "bwrap", nproc = 64, fsize = 64 * 1024 * 1024, nofile = 256, extraRo = [], memory = 0, nodeHeapMb = 128 } = {}) {
  // memory: bytes of address space per session (prlimit --as) for python and shell; the node worker gets a V8 heap cap instead,
  // because V8 reserves far more address space than it uses. For hosts without per-session cgroups (e.g. cgroup v1).
  if (!root) throw new Error("bwrapRunner needs a root directory for session boxes");
  root = resolve(root);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const boxPath = (id) => join(root, String(id).replace(/[^0-9a-zA-Z]/g, "").slice(0, 66));
  const ro = ["/usr", ...extraRo];
  return {
    kind: "bwrap",
    images: Object.fromEntries(Object.entries(workers).map(([k, w]) => [k, w.label])),
    async create(id, worker) {
      if (!workers[worker]) throw Object.assign(new Error(`unknown worker "${worker}" (have: ${Object.keys(workers).join(", ")})`), { status: 400 });
      const dir = boxPath(id); mkdirSync(dir, { mode: 0o700 });
      return { ref: dir, image: workers[worker].label, worker };
    },
    exec(box, cmd, { onData, signal }) {
      const w = workers[box.worker] || {};
      const path = [...(w.path || []), "/usr/local/bin", "/usr/bin", "/bin"].join(":");
      const args = ["-n", "1000", "--", "prlimit", `--nproc=${nproc}`, `--fsize=${fsize}`, `--nofile=${nofile}`, "--core=0", ...(memory && box.worker !== "node" ? [`--as=${memory}`] : []), "--",
        "env", "-i", bwrap, "--unshare-all", "--die-with-parent", "--new-session",
        "--setenv", "HOME", "/work", "--setenv", "PATH", path, "--setenv", "LANG", "C.UTF-8", "--setenv", "PYTHONDONTWRITEBYTECODE", "1", ...(memory && box.worker === "node" ? ["--setenv", "NODE_OPTIONS", `--max-old-space-size=${nodeHeapMb}`] : []),
        ...ro.flatMap((d) => ["--ro-bind", d, d]),
        "--symlink", "usr/bin", "/bin", "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64", "--symlink", "usr/sbin", "/sbin",
        "--ro-bind", "/etc/ld.so.cache", "/etc/ld.so.cache", "--ro-bind-try", "/etc/alternatives", "/etc/alternatives",
        "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp", "--bind", box.ref, "/work", "--chdir", "/work",
        ...(seccomp ? ["--seccomp", "3"] : []), "/bin/sh", "-c", cmd];
      const fd = seccomp ? openSync(seccomp, "r") : null;
      // choom sets oom_score_adj 1000 so the kernel stops the session, not the node; where util-linux has no choom
      // (e.g. AlmaLinux 8), a shell writes the same value to /proc/self/oom_score_adj and execs the rest
      const [file, argv] = HAS_CHOOM ? ["choom", args] : ["sh", ["-c", 'echo 1000 > /proc/self/oom_score_adj 2>/dev/null; exec "$@"', "sh", ...args.slice(3)]];
      const child = spawn(file, argv, { stdio: ["ignore", "pipe", "pipe", ...(fd === null ? [] : [fd])], signal, detached: true });
      if (fd !== null) closeSync(fd);
      return wire(child, onData);
    },
    async destroy(box) { if (box.ref.startsWith(root + "/")) rmSync(box.ref, { recursive: true, force: true }); },
    // Removes session boxes left behind by a crash.
    async sweep() {
      let n = 0;
      for (const d of readdirSync(root)) { rmSync(join(root, d), { recursive: true, force: true }); n++; }
      return n;
    },
  };
}

export function processRunner({ workers = ["shell", "node", "python"] } = {}) {
  return {
    kind: "process",
    images: Object.fromEntries(workers.map((w) => [w, "local"])),
    async create(id, worker) {
      if (!workers.includes(worker)) throw Object.assign(new Error(`unknown worker "${worker}"`), { status: 400 });
      return { ref: mkdtempSync(join(tmpdir(), "qliphoth-box-")), image: "local" };
    },
    exec(box, cmd, { onData, signal }) {
      const child = spawn("sh", ["-c", cmd], { cwd: box.ref, stdio: ["ignore", "pipe", "pipe"], signal, detached: true });
      return wire(child, onData);
    },
    async destroy(box) { rmSync(box.ref, { recursive: true, force: true }); },
    async sweep() { return 0; },
  };
}

function wire(child, onData) {
  let killed = false;
  child.stdout.on("data", (b) => onData("stdout", b));
  child.stderr.on("data", (b) => onData("stderr", b));
  return {
    done: new Promise((resolve) => {
      child.on("error", (e) => resolve({ code: 127, signal: null, error: e.code === "ABORT_ERR" ? "aborted" : e.message }));
      child.on("close", (code, signal) => resolve({ code, signal }));
      // once killed, the session is over when the process exits, even if a grandchild still holds the output pipe (Windows)
      child.on("exit", (code, signal) => { if (killed) { child.stdout.destroy(); child.stderr.destroy(); resolve({ code, signal }); } });
    }),
    kill: () => {
      killed = true;
      // Windows has no process groups: taskkill /T ends the whole tree (sh and what it started), not only sh
      if (process.platform === "win32" && child.pid) { try { spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }); } catch {} }
      try { child.pid && process.kill(-child.pid, "SIGKILL"); } catch {} try { child.kill("SIGKILL"); } catch {}
    },
    // backpressure: while the caller's connection is full, stop reading, so the command blocks on its own output
    pause: () => { child.stdout.pause(); child.stderr.pause(); },
    resume: () => { child.stdout.resume(); child.stderr.resume(); },
  };
}
