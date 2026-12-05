export type GlassesIssue = 'glasses' | 'glasses_check_pending' | null

/** Debounces confidence and budgets inference to at most 2Hz / roughly 20% CPU time. */
export class GlassesState {
	private checkedAt = -Infinity
	private interval = 500
	private positives = 0
	private negatives = 0
	private detected = false

	reset() {
		this.checkedAt = -Infinity
		this.interval = 500
		this.positives = 0
		this.negatives = 0
		this.detected = false
	}

	due(timestamp: number): boolean {
		return timestamp - this.checkedAt >= this.interval
	}

	record(probability: number, timestamp: number, elapsedMs: number) {
		if (!Number.isFinite(probability) || probability < 0 || probability > 1)
			throw new Error('Invalid glasses analysis result.')
		this.checkedAt = timestamp
		this.interval = Math.max(500, elapsedMs * 5)
		this.positives = probability >= 0.85 ? this.positives + 1 : 0
		this.negatives = probability < 0.25 ? this.negatives + 1 : 0
		if (this.positives >= 2) this.detected = true
		if (this.negatives >= 2) this.detected = false
	}

	get issue(): GlassesIssue {
		if (this.detected) return 'glasses'
		return this.negatives >= 2 ? null : 'glasses_check_pending'
	}
}
