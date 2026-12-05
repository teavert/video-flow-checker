export interface PixelQuality {
	luma: number
	clippedDark: number
	clippedLight: number
	sharpness: number
	contrast: number
	highlightCoverage?: number
	peakHighlightCoverage?: number
	darkestRegionLuma?: number
	brightestRegionLuma?: number
}
export function analyzePixels(
	data: Uint8ClampedArray,
	width: number,
	height: number
): PixelQuality {
	if (width < 3 || height < 3 || data.length !== width * height * 4) {
		throw new Error('Invalid RGBA image')
	}
	const gray = new Float32Array(width * height)
	// Local highlights can obscure a face without clipping most of the crop.
	const tileHighlights = new Uint32Array(64)
	const tilePixels = new Uint32Array(64)
	// Compare broad regions inside the crop, away from hair and background edges.
	const regionLuma = new Float64Array(4)
	const regionPixels = new Uint32Array(4)
	let sum = 0,
		squared = 0,
		dark = 0,
		light = 0,
		highlights = 0
	for (let i = 0; i < gray.length; i++) {
		const p = i * 4
		const value = 0.2126 * data[p] + 0.7152 * data[p + 1] + 0.0722 * data[p + 2]
		gray[i] = value
		sum += value
		squared += value * value
		if (value < 16) dark++
		if (value > 245) light++
		const x = i % width,
			y = Math.floor(i / width)
		if (x >= width * 0.25 && x < width * 0.75 && y >= height * 0.25 && y < height * 0.75) {
			const horizontal = x < width / 2 ? 0 : 1
			const vertical = y < height / 2 ? 2 : 3
			regionLuma[horizontal] += value
			regionPixels[horizontal]++
			regionLuma[vertical] += value
			regionPixels[vertical]++
		}
		const tile = Math.floor((y * 8) / height) * 8 + Math.floor((x * 8) / width)
		tilePixels[tile]++
		if (value > 235) {
			highlights++
			tileHighlights[tile]++
		}
	}
	// Overlap the highlight windows so glare on a tile boundary is not missed.
	let peakHighlightCoverage = 0
	for (let y = 0; y < 7; y++) {
		for (let x = 0; x < 7; x++) {
			const tile = y * 8 + x
			const total =
				tilePixels[tile] + tilePixels[tile + 1] + tilePixels[tile + 8] + tilePixels[tile + 9]
			const bright =
				tileHighlights[tile] +
				tileHighlights[tile + 1] +
				tileHighlights[tile + 8] +
				tileHighlights[tile + 9]
			peakHighlightCoverage = Math.max(peakHighlightCoverage, bright / (total || 1))
		}
	}
	let lapSum = 0,
		lapSquared = 0,
		count = 0
	for (let y = 1; y < height - 1; y++) {
		for (let x = 1; x < width - 1; x++) {
			const p = y * width + x
			const lap = gray[p - width] + gray[p + width] + gray[p - 1] + gray[p + 1] - 4 * gray[p]
			lapSum += lap
			lapSquared += lap * lap
			count++
		}
	}
	const luma = sum / gray.length
	const regionMeans = Array.from(regionLuma, (sum, i) =>
		regionPixels[i] ? sum / regionPixels[i] : luma
	)
	return {
		luma,
		clippedDark: dark / gray.length,
		clippedLight: light / gray.length,
		highlightCoverage: highlights / gray.length,
		peakHighlightCoverage,
		darkestRegionLuma: Math.min(...regionMeans),
		brightestRegionLuma: Math.max(...regionMeans),
		contrast: Math.sqrt(Math.max(0, squared / gray.length - luma * luma)),
		sharpness: Math.max(0, lapSquared / count - (lapSum / count) ** 2)
	}
}
