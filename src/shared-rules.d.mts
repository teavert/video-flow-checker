import type { Pose } from './analysis/contracts'

export interface ImportReport {
  version: 1
  durationMs: number
  samples: number
  usable: number
  completedSteps: string[]
  issues: Record<string, number>
  warnings: Record<string, number>
}

export const MAX_VIDEO_MIB: number
export const LIMIT_BYTES: number
export const GUIDE_STEPS: readonly Pose[]

export function fileIssue(file: {name: string; type: string; size: number}): string | undefined
export function fileSizeIssue(size: number): string | undefined
export function qualityPercent(report: ImportReport): number
export function qualityPassed(report: ImportReport): boolean
export function guidePassed(report: ImportReport): boolean
export function meetsGuide(report: ImportReport): boolean
export function reportVerdict(report: ImportReport): string
export function issueLabel(issue: string): string
export function resultReasons(report: ImportReport): string[]

export const CSV_HEADER: string
export function csvResult(row:
  | {name: string; report: ImportReport}
  | {name: string; verdict: string; reason?: string}
): string
