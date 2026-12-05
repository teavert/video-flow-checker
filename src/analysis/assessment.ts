import type { FaceAnalysis } from './contracts'
import { PoseGuide } from './flow'

export interface ImportReport {
	version: 1
	durationMs: number
	samples: number
	usable: number
	completedSteps: string[]
	issues: Record<string, number>
	warnings: Record<string, number>
}
// Pose and glasses guidance are evaluated by PoseGuide, independently of picture quality.
const pictureIssues = new Set([
	'no_face',
	'multiple_faces',
	'face_too_close',
	'face_off_center',
	'frozen_frames',
	'low_light',
	'overexposed',
	'flare',
	'low_resolution',
	'insufficient_detail',
	'image_noise',
	'compression_artifacts',
	'pixelated',
	'blur',
	'backlit',
	'uneven_lighting',
	'low_frame_rate'
])
export function qualityPercent(report: ImportReport): number {
	return report.samples ? Math.floor((1000 * report.usable) / report.samples) / 10 : 0
}
export function qualityPassed(report: ImportReport): boolean {
	return report.samples > 0 && report.usable * 10 >= report.samples * 9
}
export class ImportAssessment {
	private guide = new PoseGuide(0)
	readonly report: ImportReport = {
		version: 1,
		durationMs: 0,
		samples: 0,
		usable: 0,
		completedSteps: [],
		issues: {},
		warnings: {}
	}
	add(analysis: FaceAnalysis) {
		this.guide.update(analysis.timestamp, analysis)
		this.report.samples++
		if (
			analysis.faceCount === 1 &&
			analysis.metrics &&
			!analysis.issues.some((issue) => pictureIssues.has(issue))
		)
			this.report.usable++
		for (const issue of new Set(analysis.issues))
			this.report.issues[issue] = (this.report.issues[issue] || 0) + 1
		for (const warning of new Set(analysis.warnings))
			this.report.warnings[warning] = (this.report.warnings[warning] || 0) + 1
		this.report.completedSteps = [...this.guide.completedSteps]
	}
}
