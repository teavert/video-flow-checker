import * as ort from 'onnxruntime-web/wasm'
import { GlassesState, type GlassesIssue } from './glasses-state'

const SIZE = 256
const PLANE = SIZE * SIZE
const MEAN = [0.485, 0.456, 0.406]
const STD = [0.229, 0.224, 0.225]

/** Reuses the tracked face crop, one warm CPU session, and reusable preprocessing buffers. */
export class GlassesDetector {
	private canvas = new OffscreenCanvas(SIZE, SIZE)
	private context = this.canvas.getContext('2d', { willReadFrequently: true })
	private pixels = new Float32Array(3 * PLANE)
	private tensor = new ort.Tensor('float32', this.pixels, [1, 3, SIZE, SIZE])
	private state = new GlassesState()

	private constructor(private session: ort.InferenceSession) {}

	static async create(assetDirectory: string) {
		ort.env.wasm.numThreads = 1
		ort.env.wasm.proxy = false
		ort.env.wasm.wasmPaths = assetDirectory
		const session = await ort.InferenceSession.create(
			new URL('glasses.onnx', assetDirectory).href,
			{ executionProviders: ['wasm'], graphOptimizationLevel: 'all' }
		)
		return new GlassesDetector(session)
	}

	reset() {
		this.state.reset()
	}

	async check(
		image: OffscreenCanvas,
		box: { x: number; y: number; width: number; height: number },
		timestamp: number,
		frontal: boolean
	): Promise<GlassesIssue> {
		// Side views are outside the classifier's intended crop. Preserve confirmed
		// results during guided turns, but never turn an unchecked face into a pass.
		if (!frontal) return this.state.issue
		if (this.state.due(timestamp)) {
			const started = performance.now()
			const context = this.context
			if (!context) throw new Error('Glasses analysis is unavailable in this browser.')
			if (!Object.values(box).every(Number.isFinite) || box.width <= 0 || box.height <= 0) {
				this.reset()
				return this.state.issue
			}
			const x = Math.max(0, box.x - box.width * 0.1)
			const y = Math.max(0, box.y - box.height * 0.15)
			const right = Math.min(1, box.x + box.width * 1.1)
			const bottom = Math.min(1, box.y + box.height * 1.15)
			if (right <= x || bottom <= y) {
				this.reset()
				return this.state.issue
			}
			context.drawImage(
				image,
				x * image.width,
				y * image.height,
				(right - x) * image.width,
				(bottom - y) * image.height,
				0,
				0,
				SIZE,
				SIZE
			)
			const rgba = context.getImageData(0, 0, SIZE, SIZE).data
			for (let i = 0; i < PLANE; i++) {
				const offset = i * 4
				this.pixels[i] = (rgba[offset] / 255 - MEAN[0]) / STD[0]
				this.pixels[PLANE + i] = (rgba[offset + 1] / 255 - MEAN[1]) / STD[1]
				this.pixels[2 * PLANE + i] = (rgba[offset + 2] / 255 - MEAN[2]) / STD[2]
			}
			const outputs = await this.session.run({ [this.session.inputNames[0]]: this.tensor })
			try {
				const logit = Number(outputs[this.session.outputNames[0]].data[0])
				if (!Number.isFinite(logit)) throw new Error('Invalid glasses analysis result.')
				this.state.record(1 / (1 + Math.exp(-logit)), timestamp, performance.now() - started)
			} finally {
				for (const output of Object.values(outputs)) output.dispose()
			}
		}
		return this.state.issue
	}

	async close() {
		try {
			await this.session.release()
		} finally {
			this.tensor.dispose()
		}
	}
}
