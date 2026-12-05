import koffi from 'koffi'
import type { FrameDetection } from '../../src/analysis/frame-checks'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// C layouts from the pinned MediaPipe Tasks v0.10.32 headers. Keep pointer
// fields opaque so that payload lifetimes remain owned by MediaPipe.
const base = koffi.struct({
	model_asset_buffer: 'void *',
	model_asset_buffer_count: 'uint32_t',
	model_asset_path: 'void *',
	delegate: 'int'
})
const options = koffi.struct({
	base_options: base,
	running_mode: 'int',
	num_faces: 'int',
	min_face_detection_confidence: 'float',
	min_face_presence_confidence: 'float',
	min_tracking_confidence: 'float',
	output_face_blendshapes: 'bool',
	output_facial_transformation_matrixes: 'bool',
	result_callback: 'void *'
})
const landmark = koffi.struct({
	x: 'float',
	y: 'float',
	z: 'float',
	has_visibility: 'bool',
	visibility: 'float',
	has_presence: 'bool',
	presence: 'float',
	name: 'void *'
})
const list = koffi.struct({ landmarks: 'void *', count: 'uint32_t' })
const matrix = koffi.struct({ rows: 'uint32_t', columns: 'uint32_t', data: 'void *' })
const resultType = koffi.struct({
	faces: 'void *',
	faceCount: 'uint32_t',
	blendshapes: 'void *',
	blendshapeCount: 'uint32_t',
	matrices: 'void *',
	matrixCount: 'uint32_t'
})

export class Landmarker {
	private readonly lib = koffi.load(join(process.cwd(), '.models/native/mediapipe.dll'))
	private readonly create = this.lib.func('MpFaceLandmarkerCreate', 'int', [
		koffi.pointer(options),
		'_Out_ void **',
		'_Out_ void **'
	])
	private readonly detect = this.lib.func('MpFaceLandmarkerDetectForVideo', 'int', [
		'void *',
		'void *',
		'void *',
		'int64_t',
		'void *',
		'_Out_ void **'
	])
	private readonly createImage = this.lib.func('MpImageCreateFromUint8Data', 'int', [
		'int',
		'int',
		'int',
		'void *',
		'int',
		'_Out_ void **',
		'_Out_ void **'
	])
	private readonly freeImage = this.lib.func('void MpImageFree(void *)')
	private readonly freeResult = this.lib.func('void MpFaceLandmarkerCloseResult(void *)')
	private readonly freeError = this.lib.func('void MpErrorFree(void *)')
	private readonly closeModel = this.lib.func('int MpFaceLandmarkerClose(void *, _Out_ void **)')
	private handle: unknown
	private readonly model = readFileSync(
		join(
			process.cwd(),
			'public/models/mediapipe/0.10.32/face-landmarker-v1/face_landmarker-pose-v1.task'
		)
	)

	constructor() {
		const out = [null],
			error = [null]
		const status = this.create(
			{
				base_options: {
					model_asset_buffer: this.model,
					model_asset_buffer_count: this.model.length,
					delegate: 0
				},
				running_mode: 2,
				num_faces: 2,
				min_face_detection_confidence: 0.65,
				min_face_presence_confidence: 0.65,
				min_tracking_confidence: 0.6,
				output_face_blendshapes: false,
				output_facial_transformation_matrixes: true
			},
			out,
			error
		)
		this.check(status, error[0])
		this.handle = out[0]
	}

	private check(status: number, error: unknown) {
		if (status === 0) return
		try {
			const message = error ? koffi.decode(error, 'char', -1) : 'Unknown MediaPipe error'
			throw new Error(String(message))
		} finally {
			if (error) this.freeError(error)
		}
	}

	frame(rgba: Uint8Array, width: number, height: number, timestampMs: number): FrameDetection {
		const image = [null],
			error = [null]
		this.check(this.createImage(2, width, height, rgba, rgba.length, image, error), error[0])
		const result = Buffer.alloc(koffi.sizeof(resultType))
		try {
			this.check(
				this.detect(this.handle, image[0], null, Math.round(timestampMs), result, error),
				error[0]
			)
			try {
				const native = koffi.decode(result, resultType)
				const detection: FrameDetection = { count: native.faceCount, points: [] }
				if (native.faceCount) {
					const first = koffi.decode(native.faces, list)
					detection.points = koffi.decode(first.landmarks, koffi.array(landmark, first.count))
				}
				if (native.matrixCount) {
					const m = koffi.decode(native.matrices, matrix)
					if (m.rows === 4 && m.columns === 4)
						detection.matrix = {
							rows: 4,
							columns: 4,
							data: Array.from(koffi.decode(m.data, 'float', 16))
						}
				}
				return detection
			} finally {
				this.freeResult(result)
			}
		} finally {
			this.freeImage(image[0])
		}
	}

	close() {
		if (!this.handle) return
		const error = [null]
		this.check(this.closeModel(this.handle, error), error[0])
		this.handle = null
	}
}
