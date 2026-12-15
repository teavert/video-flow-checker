import { describe, expect, it } from 'vitest'
import { ImportAssessment } from '../src/analysis/assessment'
import { FrameChecks } from '../src/analysis/frame-checks'
import { pitchFromMatrix, yawFromMatrix } from '../src/analysis/face-angle'

const CROP_SIZE = 160
/** A column-major pose matrix turned about the vertical axis. */
function turnedBy(degrees: number, scale = 1) {
	const c = Math.cos((degrees * Math.PI) / 180) * scale,
		s = Math.sin((degrees * Math.PI) / 180) * scale
	return { rows: 4, columns: 4, data: [c, 0, -s, 0, 0, scale, 0, 0, s, 0, c, 0, 0, 0, -40, 1] }
}

function frame({
	mouthDetail = true,
	turned = true,
	missingEye = false,
	invalidEye = false,
	faceLeft = 0.25,
	checks = new FrameChecks(),
	timestamp = 0,
	noise = (_index: number) => 0
} = {}) {
	const crop = new Uint8ClampedArray(CROP_SIZE * CROP_SIZE * 4)
	for (let y = 0; y < CROP_SIZE; y++) {
		for (let x = 0; x < CROP_SIZE; x++) {
			// Sharp feature texture shifted away from the fixed eye and mouth regions.
			const feature =
				(x >= 14 && x < 92 && y >= 14 && y < 25) ||
				(x >= 56 && x < 76 && y >= 56 && y < 84) ||
				(mouthDetail && x >= 45 && x < 92 && y >= 139 && y < 146)
			const texture = feature ? 17 * (Math.sin(x * 0.9) + Math.sin(y * 0.9)) : 0
			const value = 60 + x * 0.8 + y * 0.15 + texture + noise(y * CROP_SIZE + x)
			crop.set([value, value, value, 255], (y * CROP_SIZE + x) * 4)
		}
	}
	const landmark = (x: number, y: number) => ({ x: faceLeft + x * 0.5, y: 0.25 + y * 0.5 })
	const points = Array.from({ length: missingEye ? 292 : 363 }, () => landmark(0.5, 0.5))
	points[0] = landmark(0, 0)
	points[2] = landmark(1, 1)
	points[1] = landmark(0.335, 0.45)
	points[33] = landmark(0.18, 0.18)
	points[133] = landmark(0.26, 0.18)
	points[263] = landmark(0.49, 0.18)
	if (!missingEye) points[362] = invalidEye ? { x: -0.01, y: 0.34 } : landmark(0.41, 0.18)
	points[61] = landmark(0.37, 0.81)
	points[291] = landmark(0.49, 0.81)
	return checks.evaluate({ count: 1, points, matrix: turnedBy(turned ? 30 : 0) }, timestamp, {
		width: CROP_SIZE,
		height: CROP_SIZE,
		sourceWidth: 480,
		sourceHeight: 480,
		scaledPixels: () => crop,
		cropPixels: () => crop
	})
}

describe('blur checks on turned faces', () => {
	it('reports blur as an advisory when all four detected features have readable detail', () => {
		const result = frame()
		expect(result.issues).toEqual([])
		expect(result.warnings).toContain('blur')
	})

	it.each([
		['unreadable mouth', { mouthDetail: false }],
		['missing eye landmark', { missingEye: true }],
		['out-of-frame eye landmark', { invalidEye: true }],
		['frontal pose', { turned: false }]
	])('retains the blur issue with %s', (_reason, options) => {
		expect(frame(options).issues).toContain('blur')
	})

	it('counts the frame as unusable when a separate framing issue is present', () => {
		const result = frame({ faceLeft: 0.02 })
		expect(result.warnings).toContain('blur')
		expect(result.issues).toEqual(['face_off_center'])
		const assessment = new ImportAssessment()
		assessment.add(result)
		expect(assessment.report).toMatchObject({ samples: 1, usable: 0 })
	})

	it('counts corrected frames toward picture quality and requires the original blur check for holds', () => {
		const assessment = new ImportAssessment()
		const turn = frame()
		for (let timestamp = 0; timestamp <= 1600; timestamp += 200) {
			assessment.add({ ...turn, yaw: 0, blurBlocksPose: false, timestamp })
		}
		for (let timestamp = 1800; timestamp <= 2400; timestamp += 200) {
			assessment.add({ ...turn, timestamp })
		}
		expect(assessment.report).toMatchObject({
			completedSteps: ['center'],
			samples: 13,
			usable: 13
		})
	})
})

describe('head pose from the fitted face matrix', () => {
	it('reads yaw in degrees regardless of face scale, keeping pitch level', () => {
		expect(yawFromMatrix(turnedBy(30))).toBeCloseTo(30)
		expect(yawFromMatrix(turnedBy(-24, 3.7))).toBeCloseTo(-24)
		expect(pitchFromMatrix(turnedBy(30))).toBeCloseTo(0)
		expect(yawFromMatrix(undefined)).toBeNull()
	})

	it('reports a turned yaw on the frame analysis', () => {
		expect(frame().yaw).toBeCloseTo(30)
		expect(frame({ turned: false }).yaw).toBeCloseTo(0)
	})
})

describe('frozen frame detection', () => {
	function run(noise: (index: number, step: number) => number) {
		const checks = new FrameChecks()
		const results = []
		for (let step = 0; step <= 12; step++)
			results.push(frame({ checks, timestamp: step * 180, noise: (i) => noise(i, step) }))
		return results.at(-1)!.issues
	}

	it('flags a still picture whose pixels only drift by requantization noise', () => {
		expect(run((i, step) => ((i * 7 + step * 13) % 7) - 3)).toContain('frozen_frames')
	})

	it('keeps a live picture with any real local motion', () => {
		expect(run((i, step) => (i === 12 * CROP_SIZE * 3 + 36 ? step * 12 : 0))).not.toContain(
			'frozen_frames'
		)
	})
})
