import { join, resolve } from "node:path";
import { build } from "esbuild";

/** Bundles the native analysis worker, leaving native packages external. */
export async function buildWorker(outdir, entryNames = "worker-[hash]") {
  const bundle = await build({
    entryPoints: [join(import.meta.dirname, "native/worker.ts")],
    outdir,
    entryNames,
    outExtension: { ".js": ".mjs" },
    metafile: true,
    bundle: true,
    platform: "node",
    target: "node24",
    format: "esm",
    packages: "external",
  });
  return resolve(Object.keys(bundle.metafile.outputs)[0]);
}
