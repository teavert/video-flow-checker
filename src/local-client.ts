import type { ImportReport } from "./analysis/assessment";
import type { DisplayEntry } from "./results";

export interface QueueItem {
  id: string;
  name: string;
  type: string;
  size: number;
  lastModified: number;
  status: "uploading" | "queued" | "checking" | "done" | "error";
  uploadedBytes: number;
  progress: number | null;
  duration: number | null;
  report: ImportReport | null;
  error: string | null;
}

export interface QueueSnapshot {
  entries: QueueItem[];
  total: number;
  eligible: number;
  counts: Record<QueueItem["status"], number>;
  active: QueueItem[];
  running: boolean;
  revision: number;
}

export class QueueRequestError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  headers.set("X-Video-Flow", "1");
  const response = await fetch(path, { ...init, cache: "no-store", headers });
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    throw new QueueRequestError(
      response.status,
      detail.error ||
        detail.message ||
        `The local queue returned HTTP ${response.status}.`,
    );
  }
  return response.status === 204 ? (undefined as T) : response.json();
}

type FileIdentity = Pick<File, "name" | "size" | "lastModified">;

export function fileKey(file: FileIdentity): string {
  return JSON.stringify([file.name, file.size, file.lastModified]);
}

export function sameFile(row: QueueItem, file: File): boolean {
  return (
    row.name === file.name &&
    row.size === file.size &&
    row.lastModified === file.lastModified
  );
}

async function digest(blob: Blob): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
  return Array.from(new Uint8Array(hash), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
}

interface ImportProof {
  entry: QueueItem;
  prefixSha256: string | null;
}

function importPath(id: string): string {
  return `/api/imports/${id}`;
}

function importProof(
  row: QueueItem,
  signal: AbortSignal,
): Promise<ImportProof> {
  return request(importPath(row.id), { signal });
}

export async function matchResumes(
  rows: QueueItem[],
  files: File[],
  signal: AbortSignal,
) {
  const groups = new Map<string, { files: File[]; rows: QueueItem[] }>();
  for (const file of files) {
    const key = fileKey(file);
    let group = groups.get(key);
    if (!group) groups.set(key, (group = { files: [], rows: [] }));
    group.files.push(file);
  }
  for (const row of rows) groups.get(fileKey(row))?.rows.push(row);

  const matches: { row: QueueItem; file: File }[] = [];
  for (const { files: selected, rows: pending } of groups.values()) {
    if (!pending.length) continue;
    if (pending.length === 1 && selected.length === 1) {
      matches.push({ row: pending[0], file: selected[0] });
      continue;
    }
    const proofs: ImportProof[] = [];
    const proofCounts = new Map<string, number>();
    const proofKey = ({ entry, prefixSha256 }: ImportProof) =>
      `${entry.uploadedBytes}:${prefixSha256}`;
    for (const row of pending) {
      try {
        const proof = await importProof(row, signal);
        if (proof.entry.status !== "uploading") continue;
        proofs.push(proof);
        const key = proofKey(proof);
        proofCounts.set(key, (proofCounts.get(key) ?? 0) + 1);
      } catch (error) {
        if (
          !(
            error instanceof QueueRequestError &&
            [404, 409].includes(error.status)
          )
        )
          throw error;
      }
    }
    // Resolve the strongest saved prefixes before shorter or empty prefixes.
    proofs.sort((a, b) => b.entry.uploadedBytes - a.entry.uploadedBytes);
    const available = new Map(
      selected.map((file) => [file, new Map<number, string>()]),
    );
    for (const proof of proofs) {
      if (proofCounts.get(proofKey(proof)) !== 1) continue;
      const { entry, prefixSha256 } = proof;
      const offset = entry.uploadedBytes;
      const candidates: File[] = [];
      for (const [file, hashes] of available) {
        if (!offset) {
          candidates.push(file);
        } else {
          signal.throwIfAborted();
          let hash = hashes.get(offset);
          if (!hash) {
            hash = await digest(file.slice(0, offset));
            hashes.set(offset, hash);
          }
          if (hash === prefixSha256) candidates.push(file);
        }
        if (candidates.length > 1) break;
      }
      if (candidates.length === 1) {
        const file = candidates[0];
        matches.push({ row: entry, file });
        available.delete(file);
      }
    }
  }
  return matches;
}

export async function transfer(
  row: QueueItem,
  file: File,
  signal: AbortSignal,
) {
  const path = importPath(row.id);
  const { entry, prefixSha256 } = await importProof(row, signal);
  if (entry.status !== "uploading") return;
  if (!sameFile(entry, file))
    throw new Error("Choose the original file for " + row.name + ".");
  let offset = entry.uploadedBytes;
  if (offset && (await digest(file.slice(0, offset))) !== prefixSha256) {
    throw new Error(
      "The saved part of " +
        row.name +
        " differs from the selected file. Reselect the original.",
    );
  }
  while (offset < file.size) {
    signal.throwIfAborted();
    const chunk = file.slice(offset, offset + 1024 * 1024);
    const response = await request<{ entry: QueueItem }>(
      path + "?offset=" + offset,
      {
        method: "PUT",
        body: chunk,
        signal,
        headers: {
          "Content-Type": "application/octet-stream",
          "X-Chunk-SHA256": await digest(chunk),
        },
      },
    );
    if (response.entry.uploadedBytes < offset + chunk.size)
      throw new Error(
        "The transfer did not advance. Reselect the original to retry.",
      );
    // A second tab may have sent later chunks. Verify our own bytes on each retry.
    offset += chunk.size;
  }
}

export function displayEntry(
  row: QueueItem,
  transferring: boolean,
): DisplayEntry {
  const file = { name: row.name, size: row.size };
  const id = row.id;
  switch (row.status) {
    case "uploading":
      return {
        id,
        file,
        result: {
          status: "importing",
          needsFile: !transferring,
          uploadedBytes: row.uploadedBytes,
        },
      };
    case "queued":
      return { id, file, result: { status: "queued" } };
    case "checking":
      return {
        id,
        file,
        result: { status: "checking", progress: row.progress ?? undefined },
      };
    case "done":
      return { id, file, result: { status: "complete", report: row.report! } };
    case "error":
      return {
        id,
        file,
        result: {
          status: "error",
          reason: row.error || "The check failed.",
          retryable: false,
        },
      };
  }
}
