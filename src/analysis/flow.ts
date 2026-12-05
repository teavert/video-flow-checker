import type { FaceAnalysis, Pose } from './contracts'
import { isEyeLevel } from './face-angle'

export const POSE_HOLD_MS = 1_500
export const TURN_HOLD_MS = 500
export const TURN_YAW_THRESHOLD = 0.22
export const GUIDE_STEPS: readonly Pose[] = ['center', 'left', 'right', 'left', 'center']

/** Leave room around the face for head turns in the full, unzoomed recording. */
export function isVideoFaceTooClose(box: NonNullable<FaceAnalysis['box']>): boolean {
	// Preserve the previous framing allowance (65% at 1.2x), adjusted for preview zoom.
	// Keep the distance requirement independent of style-specific preview scaling.
	const maxFaceRatio = 0.78 / 1.35
	return box.width > maxFaceRatio || box.height > maxFaceRatio
}

/** Allow time for inference and the next sample, without accepting a stalled detector. */
export function isRecentAnalysis(analysis: FaceAnalysis | null, now: number): boolean {
	return (
		!!analysis &&
		now - analysis.timestamp <= Math.min(5_000, Math.max(1_000, analysis.latencyMs * 2 + 600))
	)
}

/** The preview is mirrored: turning to the user's left moves the nose right in the raw frame. */
export function matchesPose(yaw: number, pose: Pose): boolean {
	return pose === 'center'
		? Math.abs(yaw) < 0.16
		: pose === 'left'
			? yaw > TURN_YAW_THRESHOLD
			: yaw < -TURN_YAW_THRESHOLD
}

export class PoseGuide {
	index = 0
	holdProgress = 0
	completedSteps: string[] = []
	private holdingSince: number | null = null
	private lastSample: number | null = null
	private lastAnalysisTimestamp: number | null = null
	constructor(readonly startedAt: number) {}
	get pose(): Pose {
		return GUIDE_STEPS[Math.min(this.index, GUIDE_STEPS.length - 1)]
	}
	get complete(): boolean {
		return this.index === GUIDE_STEPS.length
	}
	update(now: number, analysis: FaceAnalysis | null): void {
		if (this.complete) return
		const valid =
			!!analysis &&
			isRecentAnalysis(analysis, now) &&
			(this.lastAnalysisTimestamp === null || analysis.timestamp > this.lastAnalysisTimestamp) &&
			analysis.faceCount === 1 &&
			analysis.issues.length === 0 &&
			isEyeLevel(analysis) &&
			matchesPose(analysis.yaw, this.pose)
		// Slow devices still need continuous holds, with enough time for the next inference.
		const maxGap = analysis ? Math.min(5_000, Math.max(800, analysis.latencyMs * 2 + 600)) : 800
		if (!valid || (this.lastSample !== null && now - this.lastSample > maxGap)) {
			this.holdingSince = null
			this.holdProgress = 0
		}
		this.lastSample = now
		if (analysis) this.lastAnalysisTimestamp = analysis.timestamp
		if (!valid) return
		this.holdingSince ??= now
		const holdMs = this.pose === 'center' ? POSE_HOLD_MS : TURN_HOLD_MS
		this.holdProgress = Math.min(1, (now - this.holdingSince) / holdMs)
		if (this.holdProgress === 1) {
			this.completedSteps.push(this.pose)
			this.index++
			this.holdingSince = null
			this.holdProgress = 0
		}
	}
}
