import type { FaceAnalysis } from './contracts'
import { isVideoFaceTooClose, TURN_YAW_DEGREES } from './flow'
import { isEyeLevel, pitchFromMatrix, yawFromMatrix } from './face-angle'
import { analyzeVideoPixels, featuresAreReadable, videoQuality } from './video-quality'

export type Box = NonNullable<FaceAnalysis['box']>
type Point = { x: number; y: number }
export interface FrameDetection {
	count: number
	points: readonly Point[]
	matrix?: Parameters<typeof pitchFromMatrix>[0]
}

interface Frame {
	width: number
	height: number
	sourceWidth: number
	sourceHeight: number
	frameRate?: number
	scaledPixels(): Uint8ClampedArray
	cropPixels(box: Box): Uint8ClampedArray
}

const CENTER: Box = { x: 0.15, y: 0.05, width: 0.7, height: 0.9 }
const CROP_SIZE = 160
// Keyframes and quality refreshes requantize a still picture by a few levels.
// Any one sample moving further counts as motion, so a person holding still is not frozen.
const FROZEN_TOLERANCE = 8
// Eye corners, nose tip, and mouth corners in the MediaPipe mesh.
const FEATURE_LANDMARKS = [[33, 133], [362, 263], [1, 1], [61, 291]] as const

function isInFrame(point: Point | undefined): point is Point {
	return !!point && point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1
}

function featureCenters(face: readonly Point[], box: Box): Point[] {
	const centers: Point[] = []
	for (const [first, last] of FEATURE_LANDMARKS) {
		const a = face[first],
			b = face[last]
		if (!isInFrame(a) || !isInFrame(b)) return []
		const x = ((a.x + b.x) / 2 - box.x) / box.width
		const y = ((a.y + b.y) / 2 - box.y) / box.height
		centers.push({ x, y })
	}
	return centers
}

/** Both inference engines feed the same rule set, using decoded media timestamps. */
export class FrameChecks {
	private lastFingerprint = new Uint8Array()
	private frozenSince = 0

	evaluate(detection: FrameDetection, timestamp: number, frame: Frame): FaceAnalysis {
		const result: FaceAnalysis = {
			type: 'analysis',
			faceCount: detection.count,
			timestamp,
			latencyMs: 0,
			yaw: 0,
			pitchDegrees: null,
			box: null,
			metrics: null,
			issues: []
		}
		if (detection.count === 0) result.issues.push('no_face')
		if (detection.count > 1) result.issues.push('multiple_faces')

		const { width, height } = frame
		const face = detection.points
		let qualityOptions: Parameters<typeof videoQuality>[1] = { hasFace: false }
		if (face.length) {
			const smallPixels = frame.scaledPixels()
			result.pitchDegrees = pitchFromMatrix(detection.matrix)
			if (!isEyeLevel(result)) result.issues.push('camera_angle')
			const minX = Math.max(0, Math.min(...face.map((p) => p.x))),
				maxX = Math.min(1, Math.max(...face.map((p) => p.x)))
			const minY = Math.max(0, Math.min(...face.map((p) => p.y))),
				maxY = Math.min(1, Math.max(...face.map((p) => p.y)))
			result.box = { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
			result.facePixels = result.box.width * frame.sourceWidth
			const close = isVideoFaceTooClose(result.box)
			if (close) result.issues.push('face_too_close')
			// The fitted 3D pose does not depend on one person's nose depth, glasses, or lens.
			result.yaw = yawFromMatrix(detection.matrix) ?? NaN

			const cropX = Math.floor(minX * width),
				cropY = Math.floor(minY * height)
			const cropWidth = Math.max(3, Math.min(width - cropX, Math.floor(result.box.width * width)))
			const cropHeight = Math.max(
				3,
				Math.min(height - cropY, Math.floor(result.box.height * height))
			)
			const fingerprint = new Uint8Array(Math.ceil(width / 12) * Math.ceil(height / 12) * 3)
			let background = 0,
				count = 0,
				offset = 0
			for (let y = 0; y < height; y += 12)
				for (let x = 0; x < width; x += 12) {
					const i = (y * width + x) * 4
					const r = smallPixels[i],
						g = smallPixels[i + 1],
						b = smallPixels[i + 2]
					fingerprint[offset++] = r
					fingerprint[offset++] = g
					fingerprint[offset++] = b
					if (x < cropX || x > cropX + cropWidth || y < cropY || y > cropY + cropHeight) {
						background += r * 0.2126 + g * 0.7152 + b * 0.0722
						count++
					}
				}
			if (
				fingerprint.length !== this.lastFingerprint.length ||
				fingerprint.some(
					(value, index) => Math.abs(value - this.lastFingerprint[index]) > FROZEN_TOLERANCE
				)
			) {
				this.lastFingerprint = fingerprint
				this.frozenSince = timestamp
			} else if (timestamp - this.frozenSince > 1800) result.issues.push('frozen_frames')
			qualityOptions = {
				facePixels: result.facePixels,
				frameRate: frame.frameRate,
				faceTooClose: close,
				backgroundLuma: count ? background / count : undefined,
				frameSize: Math.min(frame.sourceWidth, frame.sourceHeight)
			}
			if (Math.abs((minX + maxX) / 2 - 0.5) > 0.2 || minY < 0.025 || maxY > 0.98)
				result.issues.push('face_off_center')
		}
		const pixels = frame.cropPixels(result.box ?? CENTER)
		const quality = videoQuality(analyzeVideoPixels(pixels, CROP_SIZE, CROP_SIZE), qualityOptions)
		const blur = quality.issues.indexOf('blur')
		if (
			blur !== -1 &&
			result.faceCount === 1 &&
			result.box &&
			Math.abs(result.yaw) > TURN_YAW_DEGREES &&
			featuresAreReadable(pixels, CROP_SIZE, CROP_SIZE, featureCenters(face, result.box))
		) {
			quality.issues.splice(blur, 1)
			quality.warnings.push('blur')
			result.blurBlocksPose = true
		}
		result.metrics = quality.metrics
		result.warnings = quality.warnings
		result.issues.unshift(...quality.issues)
		return result
	}
}
