import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { createReadStream } from "node:fs";
import { mkdir, readFile, realpath, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { createServer as createGuard } from "node:net";
import { homedir } from "node:os";
import { dirname, extname, join, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { build } from "esbuild";
import { Queue } from "./queue.mjs";
import { createQueueApi } from "./api.mjs";
import { createScheduler, workerLimit } from "./scheduler.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
process.chdir(root);
if (process.platform !== "win32" || process.arch !== "x64")
  throw new Error("The native queue requires Windows x64.");
const port = Number(process.env.VIDEO_FLOW_PORT ?? 5173);
if (!Number.isInteger(port) || port < 1 || port > 65535)
  throw new Error("Invalid VIDEO_FLOW_PORT.");
const limit = workerLimit(process.env.VIDEO_FLOW_WORKERS);
for (const program of ["ffmpeg", "ffprobe"]) {
  if (
    spawnSync(program, ["-version"], {
      windowsHide: true,
      stdio: "ignore",
      timeout: 10000,
    }).status !== 0
  )
    throw new Error(
      "Install FFmpeg and add ffmpeg and ffprobe to PATH before starting the local queue.",
    );
}
const dist = join(root, "dist");
const index = (await readFile(join(dist, "index.html"), "utf8")).replace(
  "<head>",
  '<head><meta name="video-flow-mode" content="local">',
);
const bundle = await build({
  entryPoints: [join(root, "local/native/worker.ts")],
  outdir: ".local-build",
  entryNames: "worker-[hash]",
  outExtension: { ".js": ".mjs" },
  metafile: true,
  bundle: true,
  platform: "node",
  target: "node24",
  format: "esm",
  packages: "external",
});
const workerFile = resolve(Object.keys(bundle.metafile.outputs)[0]);
await new Promise((done, fail) => {
  const worker = new Worker(workerFile, { workerData: { preflight: true } });
  let ready = false;
  let problem = "The native analysis runtime could not start.";
  worker.on("message", (message) => {
    if (message.type === "ready") ready = true;
    if (message.type === "error") problem = message.message;
  });
  worker.once("error", fail);
  worker.once("exit", (code) =>
    ready && !code ? done() : fail(new Error(problem)),
  );
});
const data = resolve(
  process.env.VIDEO_FLOW_DATA_DIR ||
    join(process.env.LOCALAPPDATA || homedir(), "VideoFlowChecker"),
);
await mkdir(data, { recursive: true });
const key = createHash("sha256")
  .update((await realpath(data)).toLowerCase())
  .digest("hex");
const guard = createGuard((socket) => socket.end());
const listen = (server, ...args) =>
  new Promise((done, fail) => {
    server.once("error", fail);
    server.listen(...args, () => {
      server.off("error", fail);
      done();
    });
  });
await listen(guard, "\\\\.\\pipe\\video-flow-checker-" + key).catch((error) => {
  if (error.code === "EADDRINUSE")
    throw new Error("A local queue already has this data folder open.");
  throw error;
});
const queue = new Queue(data);
const scheduler = createScheduler(queue, workerFile, limit);
const api = createQueueApi(queue, scheduler);
const types = {
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".wasm": "application/wasm",
  ".css": "text/css",
  ".woff2": "font/woff2",
};
const hosts = new Set(["127.0.0.1:" + port, "localhost:" + port]);
const server = createServer(async (req, res) => {
  try {
    if (!hosts.has(req.headers.host)) {
      res.writeHead(403).end();
      return;
    }
    const url = new URL(req.url, "http://" + req.headers.host);
    if (url.pathname.startsWith("/api/")) {
      const origin = req.headers.origin;
      if (
        (origin && origin !== "http://" + req.headers.host) ||
        req.headers["sec-fetch-site"] === "cross-site" ||
        (!["GET", "HEAD"].includes(req.method) &&
          req.headers["x-video-flow"] !== "1")
      ) {
        res.writeHead(403).end();
        return;
      }
      if (!(await api(req, res))) res.writeHead(404).end();
      return;
    }
    if (!["GET", "HEAD"].includes(req.method)) {
      res.writeHead(405).end();
      return;
    }
    if (url.pathname === "/" || url.pathname === "/index.html") {
      res
        .writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Cache-Control": "no-store",
        })
        .end(index);
      return;
    }
    const name = decodeURIComponent(url.pathname);
    if (
      !/^\/(assets|models)\//.test(name) ||
      name.includes("\\") ||
      name.includes(":")
    ) {
      res.writeHead(404).end();
      return;
    }
    const path = resolve(dist, "." + name);
    if (!path.startsWith(dist + sep)) {
      res.writeHead(404).end();
      return;
    }
    const info = await stat(path);
    if (!info.isFile()) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {
      "Content-Type": types[extname(path)] || "application/octet-stream",
      "Content-Length": info.size,
      "X-Content-Type-Options": "nosniff",
    });
    if (req.method === "HEAD") res.end();
    else await pipeline(createReadStream(path), res);
  } catch (error) {
    if (!res.headersSent)
      res.writeHead(error.code === "ENOENT" ? 404 : 500).end();
    else res.destroy();
  }
});
try {
  await listen(server, port, "127.0.0.1");
} catch (error) {
  queue.close();
  guard.close();
  throw error;
}
console.log(
  `Local video queue: http://127.0.0.1:${port}/ (${limit} parallel checks)`,
);
scheduler.wake();
let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  const drained = new Promise((resolve) => server.close(resolve));
  server.closeAllConnections();
  await scheduler.close();
  await drained;
  queue.close();
  guard.close();
}
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
