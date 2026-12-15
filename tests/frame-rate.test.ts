import { describe, expect, it } from 'vitest'
import { FrameRate } from '../src/analysis/frame-rate'

function feed(times: number[]) {
	const rate = new FrameRate()
	for (const time of times) rate.add(time)
	return rate
}

describe('measured frame rate', () => {
	it('is unknown until a second frame arrives', () => {
		expect(new FrameRate().at(0)).toBeUndefined()
		expect(feed([0]).at(0)).toBeUndefined()
	})

	it('measures steady rates and ignores a nonzero start time', () => {
		const frames = Array.from({ length: 90 }, (_, i) => 10 + i / 30)
		expect(feed(frames).at(frames[89])).toBeCloseTo(30)
		expect(feed(frames).at(frames[3])).toBeCloseTo(30)
		expect(feed([0, 1, 2, 3]).at(3)).toBeCloseTo(1)
	})

	it('reports a stall in a variable-rate recording', () => {
		const frames = [...Array.from({ length: 60 }, (_, i) => i / 30), 2.5, 3, 3.5, 4]
		expect(feed(frames).at(4)).toBeCloseTo(2)
	})
})
