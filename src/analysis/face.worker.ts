/// <reference lib="webworker" />
import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision'
import { downloadModel } from './model-stream'
import { analyzeVideoPixels, videoQuality } from './video-quality'
import type { FaceAnalysis, FaceWorkerMessage } from './contracts'
import { isVideoFaceTooClose, matchesPose } from './flow'
import { GlassesDetector } from './glasses'
import { isEyeLevel, pitchFromMatrix } from './face-angle'

type Input =
	| { type: 'initialize'; landmarker: string; wasm: string; glassesDirectory: string }
	| {
			type: 'frame'
			bitmap: ImageBitmap
			timestamp: number
			frameRate?: number
	  }
	| { type: 'close' }
const scope = self as unknown as DedicatedWorkerGlobalScope & {
	import: (url: string) => Promise<unknown>
	custom_dbg: (...message: unknown[]) => void
}
// The versioned setup script exposes the Emscripten factory on globalThis.
// MediaPipe 0.10.32 uses this fallback when importScripts is unavailable in module workers.
scope.import = (url: string) => import(/* @vite-ignore */ url)
// The packaged Emscripten loader expects this global in strict module scope.
scope.custom_dbg = () => undefined
let detector: FaceLandmarker | null = null
let glasses: GlassesDetector | null = null
let canvas: OffscreenCanvas | null = null
let qualityCanvas: OffscreenCanvas | null = null
let lastFingerprint = ''
let frozenSince = 0

function send(message: FaceWorkerMessage) {
	scope.postMessage(message)
}

scope.onmessage = async (event: MessageEvent<Input>) => {
	const input = event.data
	try {
		if (input.type === 'initialize') {
			const model = downloadModel(input.landmarker)
			try {
				const files = await FilesetResolver.forVisionTasks(input.wasm)
				detector = await FaceLandmarker.createFromOptions(files, {
					// Embedded WebKit can have OffscreenCanvas but fail MediaPipe's Safari version check.
					canvas: new OffscreenCanvas(1, 1),
					baseOptions: { modelAssetBuffer: model.reader, delegate: 'CPU' },
					runningMode: 'VIDEO',
					numFaces: 2,
					minFaceDetectionConfidence: 0.65,
					minFacePresenceConfidence: 0.65,
					minTrackingConfidence: 0.6,
					// The pose bundle includes geometry metadata; expressions stay disabled.
					outputFaceBlendshapes: false,
					outputFacialTransformationMatrixes: true
				})
			} finally {
				model.cancel()
			}
			glasses = await GlassesDetector.create(input.glassesDirectory)
			send({ type: 'ready' })
			return
		}
		if (input.type === 'close') {
			detector?.close()
			detector = null
			await glasses?.close()
			glasses = null
			scope.close()
			return
		}
		if (!detector) throw new Error('Face analysis is not ready.')
		const started = performance.now()
		const { bitmap, timestamp } = input
		const scale = Math.min(1, 640 / Math.max(bitmap.width, bitmap.height))
		const width = Math.round(bitmap.width * scale)
		const height = Math.round(bitmap.height * scale)
		canvas ??= new OffscreenCanvas(width, height)
		if (canvas.width !== width || canvas.height !== height) {
			canvas.width = width
			canvas.height = height
		}
		const context = canvas.getContext('2d', { willReadFrequently: true })
		if (!context) throw new Error('Camera analysis is unavailable in this browser.')
		context.drawImage(bitmap, 0, 0, width, height)
		const detection = detector.detectForVideo(canvas, timestamp)
		const face = detection.faceLandmarks[0]
		const analysis: FaceAnalysis = {
			type: 'analysis',
			faceCount: detection.faceLandmarks.length,
			yaw: 0,
			pitchDegrees: null,
			box: null,
			metrics: null,
			issues: [],
			timestamp,
			latencyMs: 0
		}
		if (detection.faceLandmarks.length === 0) analysis.issues.push('no_face')
		else if (detection.faceLandmarks.length > 1) analysis.issues.push('multiple_faces')
		if (face) {
			analysis.pitchDegrees = pitchFromMatrix(detection.facialTransformationMatrixes[0])
			if (!isEyeLevel(analysis)) analysis.issues.push('camera_angle')
			const minX = Math.max(0, Math.min(...face.map((point) => point.x)))
			const maxX = Math.min(1, Math.max(...face.map((point) => point.x)))
			const minY = Math.max(0, Math.min(...face.map((point) => point.y)))
			const maxY = Math.min(1, Math.max(...face.map((point) => point.y)))
			analysis.facePixels = (maxX - minX) * bitmap.width
			analysis.box = { x: minX, y: minY, width: maxX - minX, height: maxY - minY }
			if (isVideoFaceTooClose(analysis.box)) analysis.issues.push('face_too_close')
			const eyeLeft = face[33],
				eyeRight = face[263],
				nose = face[1]
			analysis.yaw =
				(nose.x - (eyeLeft.x + eyeRight.x) / 2) / Math.max(0.01, Math.abs(eyeRight.x - eyeLeft.x))
			const cropX = Math.floor(minX * width),
				cropY = Math.floor(minY * height)
			const cropWidth = Math.max(3, Math.min(width - cropX, Math.floor((maxX - minX) * width)))
			const cropHeight = Math.max(3, Math.min(height - cropY, Math.floor((maxY - minY) * height)))
			qualityCanvas ??= new OffscreenCanvas(160, 160)
			const qualityContext = qualityCanvas.getContext('2d', { willReadFrequently: true })
			if (!qualityContext) throw new Error('Camera analysis is unavailable in this browser.')
			qualityContext.drawImage(
				bitmap,
				minX * bitmap.width,
				minY * bitmap.height,
				(maxX - minX) * bitmap.width,
				(maxY - minY) * bitmap.height,
				0,
				0,
				160,
				160
			)
			const pixels = qualityContext.getImageData(0, 0, 160, 160)
			const whole = context.getImageData(0, 0, width, height)
			let background = 0,
				count = 0,
				fingerprint = ''
			for (let y = 0; y < height; y += 12)
				for (let x = 0; x < width; x += 12) {
					const index = (y * width + x) * 4
					if (x < cropX || x > cropX + cropWidth || y < cropY || y > cropY + cropHeight) {
						background +=
							0.2126 * whole.data[index] +
							0.7152 * whole.data[index + 1] +
							0.0722 * whole.data[index + 2]
						count++
					}
					fingerprint += String.fromCharCode(
						whole.data[index],
						whole.data[index + 1],
						whole.data[index + 2]
					)
				}
			if (fingerprint !== lastFingerprint) {
				lastFingerprint = fingerprint
				frozenSince = timestamp
			} else if (timestamp - frozenSince > 1_800) analysis.issues.push('frozen_frames')
			const qualityOptions = {
				facePixels: analysis.facePixels,
				faceTooClose: analysis.issues.includes('face_too_close'),
				frameRate: input.frameRate,
				backgroundLuma: count ? background / count : undefined,
				frameSize: Math.min(bitmap.width, bitmap.height)
			}
			const quality = videoQuality(analyzeVideoPixels(pixels.data, 160, 160), qualityOptions)
			analysis.metrics = quality.metrics
			analysis.issues.unshift(...quality.issues)
			analysis.warnings = quality.warnings
			if (Math.abs((minX + maxX) / 2 - 0.5) > 0.2 || minY < 0.025 || maxY > 0.98)
				analysis.issues.push('face_off_center')
		} else {
			// Glare and severe blur can prevent landmarks. Still check the central guide
			// so these frames do not silently become a no-face/manual-review fallback.
			qualityCanvas ??= new OffscreenCanvas(160, 160)
			const qualityContext = qualityCanvas.getContext('2d', { willReadFrequently: true })
			if (!qualityContext) throw new Error('Camera analysis is unavailable in this browser.')
			qualityContext.drawImage(
				bitmap,
				bitmap.width * 0.15,
				bitmap.height * 0.05,
				bitmap.width * 0.7,
				bitmap.height * 0.9,
				0,
				0,
				160,
				160
			)
			const pixels = qualityContext.getImageData(0, 0, 160, 160)
			const quality = videoQuality(analyzeVideoPixels(pixels.data, 160, 160), { hasFace: false })
			analysis.metrics = quality.metrics
			analysis.issues.unshift(...quality.issues)
			analysis.warnings = quality.warnings
		}
		if (analysis.faceCount !== 1) glasses?.reset()
		else if (analysis.box && glasses) {
			const glassesIssue = await glasses.check(
				canvas,
				analysis.box,
				timestamp,
				isEyeLevel(analysis) && matchesPose(analysis.yaw, 'center')
			)
			if (glassesIssue) analysis.issues.push(glassesIssue)
		}
		analysis.latencyMs = performance.now() - started
		send(analysis)
	} catch (error) {
		send({
			type: 'error',
			message: error instanceof Error ? error.message : 'Camera analysis is unavailable.'
		})
	} finally {
		if (input.type === 'frame') input.bitmap.close()
	}
}
