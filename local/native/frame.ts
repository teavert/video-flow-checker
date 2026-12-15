import * as ort from 'onnxruntime-node'
import { join } from 'node:path'
import { GlassesState } from '../../src/analysis/glasses-state'
import { matchesPose } from '../../src/analysis/flow'
import { isEyeLevel } from '../../src/analysis/face-angle'
import { FrameChecks, type Box } from '../../src/analysis/frame-checks'
import type { FaceAnalysis } from '../../src/analysis/contracts'
import { Landmarker } from './landmarker'

export interface Image {
	data: Uint8Array | Uint8ClampedArray
	width: number
	height: number
	channels: 3 | 4
}
const FULL: Box = { x: 0, y: 0, width: 1, height: 1 }

/** Sample exact fractional crop coordinates at output pixel centers. */
function crop(source: Image, box: Box, width: number, height: number): Uint8ClampedArray {
	const rgba = new Uint8ClampedArray(width * height * 4)
	const xs = new Int32Array(width),
		xNext = new Int32Array(width),
		mixX = new Float64Array(width)
	for (let i = 0; i < width; i++) {
		const x = Math.max(
			0,
			Math.min(source.width - 1, (box.x + ((i + 0.5) / width) * box.width) * source.width - 0.5)
		)
		xs[i] = Math.floor(x) * source.channels
		xNext[i] = Math.min(source.width - 1, Math.floor(x) + 1) * source.channels
		mixX[i] = x - Math.floor(x)
	}
	for (let j = 0; j < height; j++) {
		const y = Math.max(
			0,
			Math.min(source.height - 1, (box.y + ((j + 0.5) / height) * box.height) * source.height - 0.5)
		)
		const mixY = y - Math.floor(y)
		const top = Math.floor(y) * source.width * source.channels
		const bottom = Math.min(source.height - 1, Math.floor(y) + 1) * source.width * source.channels
		for (let i = 0; i < width; i++) {
			const out = (j * width + i) * 4
			for (let c = 0; c < 3; c++) {
				const left = xs[i] + c,
					right = xNext[i] + c
				const a =
					source.data[top + left] + mixX[i] * (source.data[top + right] - source.data[top + left])
				const b =
					source.data[bottom + left] +
					mixX[i] * (source.data[bottom + right] - source.data[bottom + left])
				rgba[out + c] = a + mixY * (b - a)
			}
			rgba[out + 3] = 255
		}
	}
	return rgba
}

export class FrameAnalyzer {
	private readonly glasses = new GlassesState()
	private readonly checks = new FrameChecks()
	private readonly tensorPixels = new Float32Array(3 * 256 * 256)
	private readonly tensor = new ort.Tensor('float32', this.tensorPixels, [1, 3, 256, 256])
	private constructor(
		private readonly detector: Landmarker,
		private readonly session: ort.InferenceSession
	) {}

	static async create() {
		const detector = new Landmarker()
		try {
			const session = await ort.InferenceSession.create(
				join(process.cwd(), 'public/models/glasses/v1/glasses.onnx'),
				{
					executionProviders: ['cpu'],
					graphOptimizationLevel: 'all',
					intraOpNumThreads: 1,
					interOpNumThreads: 1
				}
			)
			return new FrameAnalyzer(detector, session)
		} catch (error) {
			detector.close()
			throw error
		}
	}

	async frame(source: Image, timestamp: number, frameRate?: number): Promise<FaceAnalysis> {
		const start = performance.now()
		const scale = Math.min(1, 640 / Math.max(source.width, source.height))
		const width = Math.max(1, Math.round(source.width * scale)),
			height = Math.max(1, Math.round(source.height * scale))
		const smallPixels = crop(source, FULL, width, height)
		const small: Image = { width, height, data: smallPixels, channels: 4 }
		const detection = this.detector.frame(
			new Uint8Array(smallPixels.buffer),
			width,
			height,
			timestamp
		)
		const result = this.checks.evaluate(detection, timestamp, {
			width,
			height,
			sourceWidth: source.width,
			sourceHeight: source.height,
			frameRate,
			scaledPixels: () => smallPixels,
			cropPixels: (box) => crop(source, box, 160, 160)
		})
		if (result.faceCount !== 1) this.glasses.reset()
		if (result.faceCount === 1 && result.box) {
			if (this.glasses.due(timestamp) && isEyeLevel(result) && matchesPose(result.yaw, 'center'))
				await this.checkGlasses(small, result.box, timestamp)
			if (this.glasses.issue) result.issues.push(this.glasses.issue)
		}
		result.latencyMs = performance.now() - start
		return result
	}

	private async checkGlasses(small: Image, box: Box, timestamp: number) {
		const start = performance.now()
		const x = Math.max(0, box.x - box.width * 0.1),
			y = Math.max(0, box.y - box.height * 0.15)
		const right = Math.min(1, box.x + box.width * 1.1),
			bottom = Math.min(1, box.y + box.height * 1.15)
		if (right <= x || bottom <= y) {
			this.glasses.reset()
			return
		}
		const pixels = crop(small, { x, y, width: right - x, height: bottom - y }, 256, 256)
		const plane = 256 * 256
		for (let i = 0; i < plane; i++) {
			this.tensorPixels[i] = (pixels[i * 4] / 255 - 0.485) / 0.229
			this.tensorPixels[plane + i] = (pixels[i * 4 + 1] / 255 - 0.456) / 0.224
			this.tensorPixels[plane * 2 + i] = (pixels[i * 4 + 2] / 255 - 0.406) / 0.225
		}
		const outputs = await this.session.run({ [this.session.inputNames[0]]: this.tensor })
		try {
			const logit = Number(outputs[this.session.outputNames[0]].data[0])
			if (!Number.isFinite(logit)) throw new Error('Glasses analysis returned an invalid result.')
			this.glasses.record(1 / (1 + Math.exp(-logit)), timestamp, performance.now() - start)
		} finally {
			for (const output of Object.values(outputs)) output.dispose()
		}
	}

	async close() {
		try {
			await this.session.release()
		} finally {
			this.tensor.dispose()
			this.detector.close()
		}
	}
}
