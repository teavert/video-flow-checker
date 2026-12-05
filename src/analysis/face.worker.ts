/// <reference lib="webworker" />
import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision'
import { downloadModel } from './model-stream'
import { FrameChecks } from './frame-checks'
import type { FaceWorkerMessage } from './contracts'
import { matchesPose } from './flow'
import { GlassesDetector } from './glasses'
import { isEyeLevel } from './face-angle'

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
const checks = new FrameChecks()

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
		const analysis = checks.evaluate(
			{
				count: detection.faceLandmarks.length,
				points: detection.faceLandmarks[0] ?? [],
				matrix: detection.facialTransformationMatrixes[0]
			},
			timestamp,
			{
				width,
				height,
				sourceWidth: bitmap.width,
				sourceHeight: bitmap.height,
				frameRate: input.frameRate,
				scaledPixels: () => context.getImageData(0, 0, width, height).data,
				cropPixels: (box) => {
					qualityCanvas ??= new OffscreenCanvas(160, 160)
					const qualityContext = qualityCanvas.getContext('2d', { willReadFrequently: true })
					if (!qualityContext) throw new Error('Video analysis is unavailable in this browser.')
					qualityContext.drawImage(
						bitmap,
						box.x * bitmap.width,
						box.y * bitmap.height,
						box.width * bitmap.width,
						box.height * bitmap.height,
						0,
						0,
						160,
						160
					)
					return qualityContext.getImageData(0, 0, 160, 160).data
				}
			}
		)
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
