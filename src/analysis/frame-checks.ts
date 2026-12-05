import type { FaceAnalysis } from './contracts'
import { isVideoFaceTooClose } from './flow'
import { isEyeLevel, pitchFromMatrix } from './face-angle'
import { analyzeVideoPixels, videoQuality } from './video-quality'

export type Box = NonNullable<FaceAnalysis['box']>
export interface FrameDetection {
	count: number
	points: readonly { x: number; y: number }[]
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
			result.yaw =
				(face[1].x - (face[33].x + face[263].x) / 2) /
				Math.max(0.01, Math.abs(face[263].x - face[33].x))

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
				fingerprint.some((value, index) => value !== this.lastFingerprint[index])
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
		const quality = videoQuality(analyzeVideoPixels(pixels, 160, 160), qualityOptions)
		result.metrics = quality.metrics
		result.warnings = quality.warnings
		result.issues.unshift(...quality.issues)
		return result
	}
}
