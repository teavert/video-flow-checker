import {
  GUIDE_STEPS,
  qualityPassed,
  qualityPercent,
  type ImportReport,
} from "./analysis";

export const LIMIT_FILES = 100;
export const LIMIT_BYTES = 32 * 1024 * 1024;

export type Result =
  | { status: "ready" }
  | { status: "checking"; progress: number | undefined }
  | { status: "complete"; report: ImportReport }
  | { status: "error"; reason: string; retryable: boolean };

export interface Entry {
  id: number;
  file: File;
  result: Result;
}

export const POSE_LABELS = { center: "Center", left: "Left", right: "Right" };

export function fileIssue(
  file: Pick<File, "name" | "type" | "size">,
): string | undefined {
  if (
    !/\.(mp4|webm)$/i.test(file.name) &&
    !["video/mp4", "video/webm"].includes(file.type)
  ) {
    return "Choose an MP4 or WebM video.";
  }
  if (!file.size) return "This file is empty.";
  if (file.size > LIMIT_BYTES) return "This file exceeds the 32 MiB limit.";
}

export function guidePassed(report: ImportReport): boolean {
  return (
    report.completedSteps.length === GUIDE_STEPS.length &&
    GUIDE_STEPS.every((pose, index) => report.completedSteps[index] === pose)
  );
}

export function meetsGuide(report: ImportReport): boolean {
  return guidePassed(report) && qualityPassed(report);
}

export function verdict(result: Result): string {
  switch (result.status) {
    case "ready":
      return "Ready to check";
    case "checking":
      return "Checking";
    case "error":
      return "Couldn’t assess";
    case "complete":
      return meetsGuide(result.report) ? "Meets guide" : "Doesn’t meet guide";
  }
}

export function issueLabel(issue: string): string {
  return issue.replaceAll("_", " ");
}

export function resultReasons(report: ImportReport): string[] {
  const reasons = [];
  if (!guidePassed(report)) {
    reasons.push(
      `Completed ${report.completedSteps.length} of ${GUIDE_STEPS.length} poses`,
    );
  }
  if (!qualityPassed(report))
    reasons.push("Fewer than 90% of sampled frames were usable");
  return reasons;
}

function csvCell(value: string | number): string {
  // File names are user-controlled and may be opened in a spreadsheet.
  const safe =
    typeof value === "string" && /^(\s*[=+\-@]|[\t\r\n])/.test(value)
      ? `'${value}`
      : value;
  return `"${String(safe).replaceAll('"', '""')}"`;
}

export function resultsCsv(entries: Entry[]): string {
  const rows: (string | number)[][] = [
    [
      "Filename",
      "Verdict",
      "Duration (seconds)",
      "Completed steps",
      "Usable samples",
      "Total samples",
      "Usable frames (%)",
      "Reasons",
      "Issues",
      "Advisories",
    ],
  ];

  for (const { file, result } of entries) {
    const report = result.status === "complete" ? result.report : undefined;
    const counts = (items: Record<string, number>) =>
      Object.entries(items)
        .map(([issue, count]) => `${issueLabel(issue)} (${count})`)
        .join(" | ");

    rows.push([
      file.name,
      verdict(result),
      report ? report.durationMs / 1000 : "",
      report?.completedSteps.join(" → ") ?? "",
      report?.usable ?? "",
      report?.samples ?? "",
      report ? qualityPercent(report) : "",
      report
        ? resultReasons(report).join(" | ")
        : result.status === "error"
          ? result.reason
          : "",
      report ? counts(report.issues) : "",
      report ? counts(report.warnings) : "",
    ]);
  }

  return rows.map((row) => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
