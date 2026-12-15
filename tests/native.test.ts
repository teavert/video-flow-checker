import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, truncate, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync, spawnSync } from 'node:child_process'
import { Worker } from 'node:worker_threads'
import { build } from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { decodeVideo } from '../local/native/decode'

const ffmpegReady = ['ffmpeg', 'ffprobe'].every(
	(binary) => spawnSync(binary, ['-version'], { windowsHide: true }).status === 0
)
const modelsReady =
	process.platform === 'win32' &&
	process.arch === 'x64' &&
	existsSync('.models/native/mediapipe.dll') &&
	existsSync('public/models/glasses/v1/glasses.onnx')
let directory: string
let buildDirectory: string

function ffmpeg(args: string[]) {
	execFileSync('ffmpeg', ['-nostdin', '-loglevel', 'error', ...args], { windowsHide: true })
}

describe.skipIf(!ffmpegReady)('native video decoding', () => {
	beforeAll(async () => {
		directory = await mkdtemp(join(tmpdir(), 'video-flow-native-test-'))
		ffmpeg([
			'-f',
			'lavfi',
			'-i',
			'testsrc2=size=64x48:rate=24',
			'-t',
			'1',
			'-c:v',
			'libx264',
			join(directory, 'clip.mp4')
		])
		ffmpeg([
			'-display_rotation:v',
			'90',
			'-i',
			join(directory, 'clip.mp4'),
			'-c',
			'copy',
			join(directory, 'rotated.mp4')
		])
		ffmpeg([
			'-f',
			'lavfi',
			'-i',
			'color=size=64x48:rate=24',
			'-t',
			'1',
			'-c:v',
			'libvpx',
			'-f',
			'webm',
			'-live',
			'1',
			join(directory, 'stream.webm')
		])
		ffmpeg([
			'-f',
			'lavfi',
			'-i',
			'color=size=32x24:rate=1',
			'-t',
			'181',
			'-c:v',
			'libx264',
			join(directory, 'over.mp4')
		])
		ffmpeg([
			'-i',
			join(directory, 'over.mp4'),
			'-c:v',
			'libvpx',
			'-live',
			'1',
			join(directory, 'over.webm')
		])
		await writeFile(join(directory, 'broken.mp4'), 'not a video')
	})

	afterAll(async () => {
		if (directory) await rm(directory, { recursive: true, force: true })
		if (buildDirectory) await rm(buildDirectory, { recursive: true, force: true })
	})

	it('samples source presentation times in order and honors display rotation', async () => {
		const times: number[] = []
		const rates: (number | undefined)[] = []
		const duration = await decodeVideo(
			join(directory, 'rotated.mp4'),
			new AbortController().signal,
			async (image, time, _duration, rate) => {
				expect([image.width, image.height]).toEqual([48, 64])
				expect(image.data.length).toBe(48 * 64 * 3)
				times.push(time)
				rates.push(rate)
			}
		)
		expect(rates[0]).toBeUndefined()
		for (const rate of rates.slice(1)) expect(rate).toBeCloseTo(24)
		expect(duration).toBe(1000)
		expect(times).toHaveLength(5)
		expect(times[0]).toBe(0)
		expect(times[1]).toBeCloseTo((5 * 1000) / 24)
		expect(times.slice(1).every((time, i) => time - times[i] >= 180)).toBe(true)
	})

	it('rejects corrupt files and clips longer than three minutes before inference', async () => {
		const signal = new AbortController().signal
		const noFrames = async () => {
			throw new Error('Unexpected decoded frame')
		}
		await expect(decodeVideo(join(directory, 'broken.mp4'), signal, noFrames)).rejects.toThrow(
			/decoded/
		)
		await expect(decodeVideo(join(directory, 'over.mp4'), signal, noFrames)).rejects.toThrow(
			/three-minute limit/
		)
	})

	it('decodes uploads up to 256 MiB and rejects larger files', async () => {
		const path = join(directory, 'padded.mp4')
		const clip = await readFile(join(directory, 'clip.mp4'))
		// A zero-size MP4 free box extends to EOF, so padding preserves the video.
		const freeBox = Buffer.alloc(8)
		freeBox.write('free', 4)
		await writeFile(path, Buffer.concat([clip, freeBox]))
		const maxBytes = 256 * 1024 * 1024
		const signal = new AbortController().signal
		for (const size of [32 * 1024 * 1024 + 1, maxBytes]) {
			await truncate(path, size)
			await expect(decodeVideo(path, signal, async () => {})).resolves.toBe(1000)
		}
		await truncate(path, maxBytes + 1)
		await expect(decodeVideo(path, signal, async () => {})).rejects.toThrow(
			'This file exceeds the 256 MiB limit.'
		)
	})

	it('derives duration from source frames for streaming WebM', async () => {
		const duration = await decodeVideo(
			join(directory, 'stream.webm'),
			new AbortController().signal,
			async (_frame, _time, metadataDuration) => {
				expect(metadataDuration).toBeNull()
			}
		)
		expect(duration).toBeCloseTo(1000, -1)
	})

	it('enforces the limit on a stream without duration metadata', async () => {
		await expect(
			decodeVideo(join(directory, 'over.webm'), new AbortController().signal, async () => {})
		).rejects.toThrow(/three-minute limit/)
	})

	it('releases the decoder when a running clip is stopped', async () => {
		const cancel = new AbortController()
		let count = 0
		await expect(
			decodeVideo(join(directory, 'clip.mp4'), cancel.signal, async () => {
				count++
				cancel.abort()
			})
		).rejects.toMatchObject({ name: 'AbortError' })
		expect(count).toBe(1)
	})

	it.skipIf(!modelsReady)(
		'sends a completed report from a real native worker',
		async () => {
			await mkdir('.local-build', { recursive: true })
			buildDirectory = await mkdtemp(join(process.cwd(), '.local-build', 'test-'))
			const outfile = join(buildDirectory, 'worker.mjs')
			await build({
				entryPoints: ['local/native/worker.ts'],
				bundle: true,
				outfile,
				platform: 'node',
				format: 'esm',
				packages: 'external'
			})
			const worker = new Worker(outfile, {
				workerData: { filePath: join(directory, 'stream.webm') },
				execArgv: []
			})
			const messages: {
				type: string
				report?: { samples: number; usable: number; issues: Record<string, number> }
			}[] = []
			try {
				await new Promise<void>((resolve, reject) => {
					worker.on('message', (message) => messages.push(message))
					worker.on('error', reject)
					worker.on('exit', (code) =>
						code === 0 ? resolve() : reject(new Error('Native worker exited with ' + code))
					)
				})
				const terminal = messages.at(-1)
				expect(terminal?.type).toBe('complete')
				expect(terminal?.report?.samples).toBe(5)
				expect(terminal?.report?.usable).toBe(0)
				expect(terminal?.report?.issues.no_face).toBe(5)
				expect(messages.filter((message) => message.type === 'progress')).toHaveLength(5)
			} finally {
				await worker.terminate()
			}
		},
		30_000
	)
})
