import { ImportAssessment, type ImportReport } from './assessment'
import type { FaceWorkerMessage } from './contracts'
import { FrameRate } from './frame-rate'

const MAX_DURATION_SECONDS = 180
const SAMPLE_INTERVAL_MS = 180
const DECODE_ERROR = 'This file could not be decoded. Choose a playable MP4 or WebM video.'

/** A worker per file keeps tracking, hold, and frozen-frame state independent. */
export class ImportAnalyzer {
	private worker?: Worker
	private readonly video = document.createElement('video')
	private readonly controller = new AbortController()
	private started = false

	async analyze(
		url: string,
		progress: (seconds: number, duration: number) => void
	): Promise<ImportReport> {
		const signal = this.controller.signal
		signal.throwIfAborted()
		if (this.started) throw new Error('Each analyzer checks one video.')
		this.started = true
		const video = this.video
		if (
			typeof video.requestVideoFrameCallback !== 'function' ||
			typeof createImageBitmap !== 'function'
		)
			throw new Error('This browser cannot analyze video frames. Use a current desktop browser.')
		video.muted = true
		video.playsInline = true
		video.preload = 'auto'

		try {
			await this.loadVideo(url)
			signal.throwIfAborted()
			this.checkDuration()
			if (!video.videoWidth || !video.videoHeight) throw new Error('This file has no video track.')

			const modelRoot = new URL('models/', new URL(import.meta.env.BASE_URL, document.baseURI))
			const faceRoot = new URL('mediapipe/0.10.32/face-landmarker-v1/', modelRoot)
			this.worker = new Worker(new URL('./face.worker.ts', import.meta.url), { type: 'module' })
			const ready = await this.request({
				type: 'initialize',
				landmarker: new URL('face_landmarker-pose-v1.task', faceRoot).href,
				wasm: new URL('wasm', faceRoot).href,
				glassesDirectory: new URL('glasses/v1/', modelRoot).href
			})
			if (ready.type !== 'ready') throw new Error('The analysis models could not start.')
			const assessment = new ImportAssessment()
			let lastSample = -Infinity
			// shortcut: counts presented frames, so playback drops on a slow machine lower the rate; use WebCodecs if that misfires.
			const frameRate = new FrameRate()
			while (!video.ended) {
				const frame = await this.nextFrame()
				if (!frame) break
				this.checkDuration(frame.mediaTime)
				const timestamp = frame.mediaTime * 1000
				frameRate.add(frame.mediaTime)
				if (timestamp - lastSample < SAMPLE_INTERVAL_MS) continue
				// Pause during inference so slow hardware retains coverage of the whole clip.
				video.pause()
				const bitmap = await createImageBitmap(video)
				if (signal.aborted) {
					bitmap.close()
					signal.throwIfAborted()
				}
				const result = await this.request(
					{ type: 'frame', timestamp, bitmap, frameRate: frameRate.at(frame.mediaTime) },
					[bitmap]
				)
				if (result.type !== 'analysis') throw new Error('The frame could not be analyzed.')
				assessment.add(result)
				lastSample = timestamp
				progress(frame.mediaTime, video.duration)
			}
			this.checkDuration(video.currentTime)
			if (!assessment.report.samples) throw new Error('No video frames could be assessed.')
			const duration = Number.isFinite(video.duration) ? video.duration : video.currentTime
			assessment.report.durationMs = Math.round(duration * 1000)
			return assessment.report
		} finally {
			this.close()
		}
	}

	private checkDuration(seconds = 0) {
		const duration = this.video.duration
		if (
			seconds > MAX_DURATION_SECONDS ||
			(Number.isFinite(duration) && duration > MAX_DURATION_SECONDS)
		)
			throw new Error('This video exceeds the three-minute limit.')
	}

	private loadVideo(url: string): Promise<void> {
		const video = this.video
		const signal = this.controller.signal
		return new Promise((resolve, reject) => {
			const finish = (error?: Error) => {
				clearTimeout(timer)
				video.onloadedmetadata = null
				video.onerror = null
				signal.removeEventListener('abort', abort)
				if (error) reject(error)
				else resolve()
			}
			const abort = () => finish(signal.reason)
			const timer = setTimeout(() => finish(new Error(DECODE_ERROR)), 30_000)
			signal.addEventListener('abort', abort, { once: true })
			video.onerror = () => finish(new Error(DECODE_ERROR))
			video.onloadedmetadata = () => finish()
			video.src = url
		})
	}

	private nextFrame(): Promise<VideoFrameCallbackMetadata | undefined> {
		const video = this.video
		const signal = this.controller.signal
		signal.throwIfAborted()
		if (video.error) throw new Error(DECODE_ERROR)
		return new Promise((resolve, reject) => {
			let settled = false
			const finish = (frame?: VideoFrameCallbackMetadata, error?: Error) => {
				if (settled) return
				settled = true
				clearTimeout(timer)
				video.cancelVideoFrameCallback(id)
				video.onended = null
				video.onerror = null
				signal.removeEventListener('abort', abort)
				if (error) reject(error)
				else resolve(frame)
			}
			const abort = () => finish(undefined, signal.reason)
			const timer = setTimeout(
				() => finish(undefined, new Error('Video decoding stalled. Retry this file.')),
				30_000
			)
			const id = video.requestVideoFrameCallback((_now, metadata) => finish(metadata))
			video.onended = () => finish()
			video.onerror = () => finish(undefined, new Error(DECODE_ERROR))
			signal.addEventListener('abort', abort, { once: true })
			if (video.paused) {
				void video.play().catch((error: Error) => {
					// Inference may pause playback before the first play promise settles.
					if (error.name !== 'AbortError') finish(undefined, error)
				})
			}
		})
	}

	private request(message: object, transfer: Transferable[] = []): Promise<FaceWorkerMessage> {
		const worker = this.worker!
		const signal = this.controller.signal
		signal.throwIfAborted()
		return new Promise((resolve, reject) => {
			const cleanup = () => {
				clearTimeout(timer)
				worker.onmessage = null
				worker.onerror = null
				signal.removeEventListener('abort', abort)
			}
			const fail = (error: unknown) => {
				cleanup()
				reject(error)
			}
			const abort = () => fail(signal.reason)
			const timer = setTimeout(
				() => fail(new Error('Face analysis timed out. Retry this file.')),
				60_000
			)
			signal.addEventListener('abort', abort, { once: true })
			worker.onerror = () =>
				fail(new Error('The analysis worker could not run. Check the local model setup.'))
			worker.onmessage = ({ data }: MessageEvent<FaceWorkerMessage>) => {
				cleanup()
				if (data.type === 'error') reject(new Error(data.message))
				else resolve(data)
			}
			try {
				worker.postMessage(message, transfer)
			} catch (error) {
				fail(error)
			}
		})
	}

	close() {
		if (this.controller.signal.aborted) return
		this.controller.abort(new DOMException('Analysis stopped.', 'AbortError'))
		this.worker?.terminate()
		this.worker = undefined
		this.video.pause()
		this.video.removeAttribute('src')
		this.video.load()
	}
}
