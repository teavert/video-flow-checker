/** Start one request immediately, without delaying WebAssembly initialization. */
export function downloadModel(url: string) {
	const abort = new AbortController()
	// Handle rejection immediately: preparation can end before MediaPipe reads the stream.
	const response = fetch(url, { signal: abort.signal }).then(
		(response) => ({ response, error: null }),
		(error: unknown) => ({ response: null, error })
	)
	let source: ReadableStreamDefaultReader<Uint8Array> | undefined
	const reader = new ReadableStream<Uint8Array>({
		async pull(controller) {
			if (!source) {
				const result = await response
				if (!result.response) throw result.error
				if (!result.response.ok)
					throw new Error(`Face model download failed: HTTP ${result.response.status}`)
				if (!result.response.body) throw new Error('Face model download has no response body.')
				source = result.response.body.getReader()
			}
			const chunk = await source.read()
			if (chunk.done) controller.close()
			else controller.enqueue(chunk.value)
		},
		cancel() {
			abort.abort()
			return source?.cancel()
		}
	}).getReader()
	void reader.closed.catch(() => undefined)
	return {
		reader,
		cancel() {
			abort.abort()
			void reader.cancel().catch(() => undefined)
		}
	}
}
