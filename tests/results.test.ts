import { describe, expect, it } from "vitest";
import {
  GUIDE_STEPS,
  ImportAssessment,
  type FaceAnalysis,
} from "../src/analysis";
import { fileIssue, meetsGuide, resultsCsv } from "../src/results";

function takePose(
  assessment: ImportAssessment,
  yaw: number,
  timestamp: number,
) {
  const analysis: FaceAnalysis = {
    type: "analysis",
    faceCount: 1,
    yaw,
    pitchDegrees: 0,
    box: null,
    metrics: {
      luma: 120,
      clippedDark: 0,
      clippedLight: 0,
      sharpness: 100,
      contrast: 30,
    },
    issues: [],
    timestamp,
    latencyMs: 10,
  };
  for (let offset = 0; offset <= (yaw ? 600 : 1600); offset += 200) {
    assessment.add({ ...analysis, timestamp: timestamp + offset });
  }
}

function withPoses(yaws: number[]) {
  const assessment = new ImportAssessment();
  yaws.forEach((yaw, index) => takePose(assessment, yaw, index * 1800));
  return assessment.report;
}

describe("video guide results", () => {
  it("accepts the ordered holds and rejects out-of-order holds", () => {
    const correct = withPoses([0, 30, -30, 30, 0]);
    expect(correct.completedSteps).toEqual(GUIDE_STEPS);
    expect(meetsGuide(correct)).toBe(true);

    const outOfOrder = withPoses([0, -30, 30, -30, 0]);
    expect(outOfOrder.completedSteps).toEqual(["center", "left", "right"]);
    expect(meetsGuide(outOfOrder)).toBe(false);
  });

  it("requires at least 90% usable samples and a completed guide", () => {
    const complete = { ...withPoses([0, 30, -30, 30, 0]), samples: 1000 };
    expect(meetsGuide({ ...complete, usable: 900 })).toBe(true);
    expect(meetsGuide({ ...complete, usable: 899 })).toBe(false);
    expect(meetsGuide({ ...complete, usable: 900, completedSteps: [] })).toBe(
      false,
    );
  });

  it("checks the format and size of each file", () => {
    const maxBytes = 256 * 1024 * 1024;
    expect(
      fileIssue({ name: "clip.MP4", type: "", size: 32 * 1024 * 1024 + 1 }),
    ).toBeUndefined();
    expect(
      fileIssue({ name: "clip.MP4", type: "", size: maxBytes }),
    ).toBeUndefined();
    expect(
      fileIssue({ name: "clip.mp4", type: "", size: maxBytes + 1 }),
    ).toBe("This file exceeds the 256 MiB limit.");
    expect(
      fileIssue({ name: "clip.webm", type: "video/webm", size: 0 }),
    ).toMatch(/empty/);
    expect(
      fileIssue({ name: "clip.mov", type: "video/quicktime", size: 10 }),
    ).toMatch(/MP4 or WebM/);
  });

  it("exports one row per file, quoting names and neutralizing formulas", () => {
    const report = withPoses([0, 30, -30, 30, 0]);
    const csv = resultsCsv([
      {
        id: 1,
        file: new File(["x"], '=1+2, "clip".mp4'),
        result: { status: "complete", report },
      },
      {
        id: 2,
        file: new File(["x"], "broken.webm"),
        result: { status: "error", reason: "Cannot decode", retryable: true },
      },
      {
        id: 3,
        file: new File(["x"], "queued.mp4"),
        result: { status: "ready" },
      },
    ]);
    expect(csv.trimEnd().split("\r\n")).toHaveLength(4);
    expect(csv).toContain(`"'=1+2, ""clip"".mp4","Meets guide"`);
    expect(csv).toContain('"broken.webm","Couldn’t assess"');
    expect(csv).toContain('"Cannot decode"');
    expect(csv).toContain('"queued.mp4","Ready to check"');
  });
});
