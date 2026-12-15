import { parentPort, workerData } from 'node:worker_threads'
import { ImportAssessment } from '../../src/analysis/assessment'
import { decodeVideo } from './decode'
import { FrameAnalyzer } from './frame'

const port = parentPort
if (!port) throw new Error('Start the native analyzer in a worker thread.')
const controller = new AbortController()
port.on('message', (message) => {
	if (message?.type === 'cancel') controller.abort()
})
port.once('close', () => controller.abort())

async function analyze() {
	const assessment = new ImportAssessment()
	const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5 * 60_000)])
	let analyzer: FrameAnalyzer | undefined
	try {
		assessment.report.durationMs = await decodeVideo(
			workerData.filePath,
			signal,
			async (image, timestamp, duration, frameRate) => {
				analyzer ??= await FrameAnalyzer.create()
				signal.throwIfAborted()
				assessment.add(await analyzer.frame(image, timestamp, frameRate))
				signal.throwIfAborted()
				port!.postMessage({ type: 'progress', seconds: timestamp / 1000, duration })
			}
		)
		return assessment.report
	} finally {
		await analyzer?.close()
	}
}

try {
	if (workerData.preflight === true) {
		const analyzer = await FrameAnalyzer.create()
		await analyzer.close()
		port.postMessage({ type: 'ready' })
	} else {
		const report = await analyze()
		port.postMessage({ type: 'complete', report })
	}
} catch (error) {
	port.postMessage({
		type: 'error',
		message: error instanceof Error ? error.message : 'Local video analysis failed.'
	})
} finally {
	port.close()
}
