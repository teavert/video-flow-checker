import {
  CSV_HEADER,
  csvResult,
  reportVerdict,
  type ImportReport,
} from "./shared-rules.mjs";

export {
  fileIssue,
  guidePassed,
  issueLabel,
  LIMIT_BYTES,
  meetsGuide,
  resultReasons,
} from "./shared-rules.mjs";

export const PAGE_SIZE = 50;

export type Result =
  | { status: "importing"; uploadedBytes: number; needsFile: boolean }
  | { status: "queued" }
  | { status: "ready" }
  | { status: "checking"; progress: number | undefined }
  | { status: "complete"; report: ImportReport }
  | { status: "error"; reason: string; retryable: boolean };

export interface Entry {
  id: number;
  file: File;
  result: Result;
}

export interface DisplayEntry {
  id: number | string;
  file: Pick<File, "name" | "size">;
  result: Result;
}

export const POSE_LABELS = { center: "Center", left: "Left", right: "Right" };

export function verdict(result: Result): string {
  switch (result.status) {
    case "importing":
      return result.needsFile ? "Needs original" : "Importing";
    case "queued":
      return "Queued";
    case "ready":
      return "Ready to check";
    case "checking":
      return "Checking";
    case "error":
      return "Couldn’t assess";
    case "complete":
      return reportVerdict(result.report);
  }
}

export function resultsCsv(entries: Entry[]): string {
  const rows = entries.map(({ file, result }) => {
    if (result.status === "complete") {
      return csvResult({ name: file.name, report: result.report });
    }
    return csvResult({
      name: file.name,
      verdict: verdict(result),
      reason: result.status === "error" ? result.reason : undefined,
    });
  });
  return CSV_HEADER + rows.join("");
}
