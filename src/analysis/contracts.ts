import type { PixelQuality } from './quality'

export type Pose = 'center' | 'left' | 'right'
export interface FaceAnalysis {
	/** Advisory video guidance. issues contains capture blockers. */
	warnings?: string[]
	/** The crop passed the turn blur recheck for picture quality. Pose holds still require the original blur check. */
	blurBlocksPose?: boolean
	facePixels?: number
	type: 'analysis'
	faceCount: number
	/** Dimensionless nose offset from the eye midpoint, divided by eye separation; not degrees. */
	/** Degrees; NaN without a valid pose matrix. */
	yaw: number
	/** Vertical head rotation relative to the lens, in degrees; null if unavailable. */
	pitchDegrees: number | null
	box: { x: number; y: number; width: number; height: number } | null
	metrics: PixelQuality | null
	issues: string[]
	timestamp: number
	latencyMs: number
}
export type FaceWorkerMessage =
	| FaceAnalysis
	| { type: 'ready' }
	| { type: 'error'; message: string }
