const WINDOW_SECONDS = 2

/** Decoded frames per second over a trailing window, so stalls in variable-rate recordings count. */
export class FrameRate {
	private first: number | undefined
	private times: number[] = []

	add(seconds: number) {
		this.first ??= seconds
		this.times.push(seconds)
	}

	/** Undefined until a frame after the first has been decoded. */
	at(seconds: number): number | undefined {
		if (this.first === undefined) return undefined
		const window = Math.min(WINDOW_SECONDS, seconds - this.first)
		if (!(window > 0)) return undefined
		this.times = this.times.filter((time) => time > seconds - window)
		return this.times.filter((time) => time <= seconds).length / window
	}
}
