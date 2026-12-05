import { availableParallelism, freemem } from "node:os";
import { Worker } from "node:worker_threads";

export function workerLimit(override) {
  if (override !== undefined) {
    const value = Number(override);
    if (!Number.isInteger(value) || value < 1 || value > 4)
      throw new Error("VIDEO_FLOW_WORKERS must be 1, 2, 3, or 4.");
    return value;
  }
  // Leave a core for the UI and a GiB of free memory for the rest of the system.
  return Math.max(
    1,
    Math.min(
      4,
      Math.floor(availableParallelism() / 2),
      Math.floor(freemem() / 2 ** 30) - 1,
    ),
  );
}

export function createScheduler(queue, workerFile, limit) {
  const active = new Map();
  let closing = false;
  let scheduled = false;
  let claimRetry;

  function wake() {
    if (closing || scheduled) return;
    scheduled = true;
    setImmediate(() => {
      scheduled = false;
      while (!closing && queue.running && active.size < limit) {
        let job;
        try {
          job = queue.claim();
        } catch (error) {
          console.error("Could not claim a queued video:", error.message);
          clearTimeout(claimRetry);
          claimRetry = setTimeout(wake, 3000);
          break;
        }
        if (!job) break;
        launch(job.id);
      }
    });
  }

  function launch(id) {
    const job = { worker: null, outcome: null, retry: null };
    active.set(id, job);
    function finish() {
      try {
        if (closing && !job.outcome?.report) queue.requeue(id);
        else
          queue.commit(
            id,
            job.outcome ?? {
              error: "The video worker exited before returning a result.",
            },
          );
        active.delete(id);
        wake();
      } catch (error) {
        if (error.status === 400)
          job.outcome = { error: "The analysis returned an invalid report." };
        console.error("Could not save a worker result:", error.message);
        if (!closing) job.retry = setTimeout(finish, 3000);
      }
    }
    let worker;
    try {
      worker = new Worker(workerFile, {
        workerData: { filePath: queue.sourcePath(id) },
      });
    } catch (error) {
      job.outcome = { error: error.message };
      finish();
      return;
    }
    job.worker = worker;
    worker.on("message", (message) => {
      if (message.type === "progress")
        queue.progress(id, message.seconds, message.duration);
      if (message.type === "complete") job.outcome = { report: message.report };
      if (message.type === "error") job.outcome = { error: message.message };
    });
    worker.on("error", (error) => {
      job.outcome = { error: error.message };
    });
    worker.once("exit", () => {
      job.worker = null;
      finish();
    });
  }

  async function close() {
    closing = true;
    clearTimeout(claimRetry);
    await Promise.all(
      [...active.values()].map(async (job) => {
        clearTimeout(job.retry);
        const worker = job.worker;
        if (!worker) return;
        const exit = new Promise((resolve) => worker.once("exit", resolve));
        worker.postMessage({ type: "cancel" });
        const timer = setTimeout(() => void worker.terminate(), 5000);
        try {
          await exit;
        } finally {
          clearTimeout(timer);
        }
      }),
    );
  }
  return { wake, close };
}
