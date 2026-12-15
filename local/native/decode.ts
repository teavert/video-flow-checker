import { execFile, spawn } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import type { Readable } from 'node:stream'
import { fileSizeIssue } from '../../src/shared-rules.mjs'
import { FrameRate } from '../../src/analysis/frame-rate'
import type { Image } from './frame'

const exec = promisify(execFile)
const MAX_PIXELS = 36 * 1024 * 1024
const MAX_DURATION = 180
const decodeError = 'This file could not be decoded. Choose a playable MP4 or WebM video.'
const videoInput = ['-protocol_whitelist', 'file,pipe', '-format_whitelist', 'mov,matroska,webm']

async function probe(file: string, signal: AbortSignal): Promise<number | null> {
	const info = await stat(file)
	const sizeIssue = fileSizeIssue(info.size)
	if (sizeIssue) throw new Error(sizeIssue)
	let metadata
	try {
		const { stdout } = await exec(
			'ffprobe',
			[
				'-v',
				'error',
				...videoInput,
				'-select_streams',
				'V:0',
				'-show_entries',
				'stream=width,height,duration:format=duration',
				'-of',
				'json',
				'-i',
				file
			],
			{ signal, timeout: 15_000, maxBuffer: 1024 * 1024, windowsHide: true }
		)
		metadata = JSON.parse(stdout)
	} catch (error) {
		signal.throwIfAborted()
		if ((error as NodeJS.ErrnoException).code === 'ENOENT')
			throw new Error('ffprobe is unavailable. Install FFmpeg and restart the local app.')
		throw new Error(decodeError)
	}
	const stream = metadata.streams?.[0]
	if (!stream?.width || !stream?.height) throw new Error('This file has no decodable video track.')
	if (stream.width * stream.height > MAX_PIXELS)
		throw new Error('Video dimensions exceed the local decoder memory limit.')
	const durations = [stream.duration, metadata.format?.duration]
		.map(Number)
		.filter((value) => Number.isFinite(value) && value > 0)
	const duration = durations.length ? Math.max(...durations) : null
	if (duration !== null && duration > MAX_DURATION)
		throw new Error('This video exceeds the three-minute limit.')
	return duration
}

class PixelReader {
	private readonly chunks: AsyncIterator<Buffer>
	private remaining: Buffer = Buffer.alloc(0)
	constructor(stream: Readable) {
		this.chunks = stream[Symbol.asyncIterator]()
	}
	async read(bytes: number) {
		const frame = Buffer.allocUnsafe(bytes)
		let offset = 0
		while (offset < bytes) {
			if (!this.remaining.length) {
				const chunk = await this.chunks.next()
				if (chunk.done) throw new Error(decodeError)
				this.remaining = chunk.value
			}
			const count = Math.min(bytes - offset, this.remaining.length)
			this.remaining.copy(frame, offset, 0, count)
			this.remaining = this.remaining.subarray(count)
			offset += count
		}
		return frame
	}
}

/** FFmpeg emits one RGB frame per selected source timestamp. Its default
 * autorotation applies display matrices before the filter graph and sampling.
 * Track every source timestamp so streaming WebM cannot escape the duration limit.
 */
export async function decodeVideo(
	file: string,
	signal: AbortSignal,
	consume: (
		frame: Image,
		milliseconds: number,
		duration: number | null,
		frameRate: number | undefined
	) => Promise<void>
): Promise<number> {
	const duration = await probe(file, signal)
	signal.throwIfAborted()
	const filter =
		"setpts=PTS-STARTPTS,showinfo@source=checksum=0,select='isnan(prev_selected_t)+gte(t-prev_selected_t,0.180)',showinfo@sample=checksum=0"
	const process = spawn(
		'ffmpeg',
		[
			'-nostdin',
			'-hide_banner',
			'-nostats',
			'-loglevel',
			'info',
			'-xerror',
			'-filter_threads',
			'1',
			'-threads',
			'1',
			'-max_pixels',
			String(MAX_PIXELS),
			...videoInput,
			'-i',
			file,
			'-map',
			'0:V:0',
			'-an',
			'-sn',
			'-dn',
			'-vf',
			filter,
			'-fps_mode',
			'passthrough',
			'-threads',
			'1',
			'-f',
			'rawvideo',
			'-pix_fmt',
			'rgb24',
			'pipe:1'
		],
		{ stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, signal }
	)
	let childError: Error | undefined
	process.on('error', (error) => {
		childError = error
	})
	const exited = new Promise<number | null>((resolve) => process.once('close', resolve))
	const pixels = new PixelReader(process.stdout)
	const log = createInterface({ input: process.stderr })
	const timeBases: Record<string, number> = {}
	let lastSource: number | undefined
	let nominalFrameSeconds = 0
	let end = 0
	let samples = 0
	const frameRate = new FrameRate()
	try {
		for await (const line of log) {
			signal.throwIfAborted()
			const config = /\[showinfo@(source|sample) [^\]]*\] config in time_base: (\d+)\/(\d+)/.exec(
				line
			)
			if (config) {
				timeBases[config[1]] = Number(config[2]) / Number(config[3])
				const rate = /frame_rate: (\d+)\/(\d+)/.exec(line)
				if (rate && Number(rate[1]) > 0) nominalFrameSeconds = Number(rate[2]) / Number(rate[1])
				continue
			}
			const match = /\[showinfo@(source|sample) [^\]]*\].*?\bpts_time:(\S+).*?\bs:(\d+)x(\d+)/.exec(
				line
			)
			if (!match) continue
			const tick = timeBases[match[1]]
			const pts = /\bpts:\s*(-?\d+)/.exec(line)
			const seconds = pts && tick ? Number(pts[1]) * tick : Number(match[2])
			if (!Number.isFinite(seconds) || seconds < 0) throw new Error(decodeError)
			if (match[1] === 'source') {
				const ticks = /\bduration:\s*(\d+)/.exec(line)
				const frameDuration =
					ticks && tick ? Number(ticks[1]) * tick : Number(/\bduration_time:(\S+)/.exec(line)?.[1])
				const fallback = lastSource === undefined ? nominalFrameSeconds : seconds - lastSource
				end = Math.max(
					end,
					seconds + (Number.isFinite(frameDuration) && frameDuration > 0 ? frameDuration : fallback)
				)
				lastSource = seconds
				frameRate.add(seconds)
				// Use the stream time base above to avoid rounding valid 180-second clips upward.
				if (end > MAX_DURATION + 0.00001)
					throw new Error('This video exceeds the three-minute limit.')
				continue
			}
			const width = Number(match[3]),
				height = Number(match[4])
			if (!(width > 0 && height > 0 && width * height <= MAX_PIXELS))
				throw new Error('Video dimensions exceed the local decoder memory limit.')
			const data = await pixels.read(width * height * 3)
			await consume(
				{ data, width, height, channels: 3 },
				seconds * 1000,
				duration,
				frameRate.at(seconds)
			)
			samples++
		}
		const code = await exited
		signal.throwIfAborted()
		if ((childError as NodeJS.ErrnoException)?.code === 'ENOENT')
			throw new Error('FFmpeg is unavailable. Install FFmpeg and restart the local app.')
		if (code !== 0 || childError) throw new Error(decodeError)
		if (!samples) throw new Error('No video frames could be assessed.')
		return Math.round((duration ?? end) * 1000)
	} finally {
		log.close()
		if (process.exitCode === null && process.signalCode === null) process.kill('SIGKILL')
		process.stdout.destroy()
		await exited
	}
}
