import { analyzePixels, type PixelQuality } from './quality'

/** Metrics use a 160px normalized crop. Thresholds are regression-calibrated heuristics. */
export interface VideoQualityMetrics extends PixelQuality {
	detail: number
	edgeRatio: number
	noise: number
	blockiness: number
	compression: number
	featureHighlightCoverage: number
}
export interface VideoQualityResult {
	metrics: VideoQualityMetrics
	issues: string[]
	warnings: string[]
}

type Point = { x: number; y: number }
type Region = readonly [left: number, top: number, right: number, bottom: number]

// Exclude the silhouette and sample both eyes, nose and mouth independently.
const FEATURE_REGIONS: readonly Region[] = [
	[0.15, 0.2, 0.5, 0.48],
	[0.5, 0.2, 0.85, 0.48],
	[0.3, 0.4, 0.7, 0.68],
	[0.25, 0.62, 0.75, 0.85]
]

function isReadable({ detail, edgeRatio }: { detail: number; edgeRatio: number }): boolean {
	// Independent axes retain motion-blur sensitivity when detail survives on the other axis.
	return detail >= 1.1 && edgeRatio >= 1.035
}

function smoothedLuma(data: Uint8ClampedArray, width: number, height: number) {
	const gray = new Float32Array(width * height)
	const smooth = new Float32Array(gray.length)
	for (let i = 0; i < gray.length; i++)
		gray[i] = data[i * 4] * 0.2126 + data[i * 4 + 1] * 0.7152 + data[i * 4 + 2] * 0.0722
	for (let y = 1; y < height - 1; y++) {
		for (let x = 1; x < width - 1; x++) {
			const p = y * width + x
			smooth[p] =
				(gray[p] * 4 +
					(gray[p - 1] + gray[p + 1] + gray[p - width] + gray[p + width]) * 2 +
					gray[p - width - 1] +
					gray[p - width + 1] +
					gray[p + width - 1] +
					gray[p + width + 1]) /
				16
		}
	}
	return { gray, smooth }
}

function measureFeature(
	{ gray, smooth }: ReturnType<typeof smoothedLuma>,
	width: number,
	height: number,
	[left, top, right, bottom]: Region,
	residuals?: number[]
) {
	let fineX = 0,
		fineY = 0,
		coarseX = 0,
		coarseY = 0,
		lap = 0,
		highlights = 0,
		flatEdges = 0,
		count = 0
	for (
		let y = Math.max(3, Math.floor(top * height));
		y < Math.min(height - 3, bottom * height);
		y++
	) {
		for (
			let x = Math.max(3, Math.floor(left * width));
			x < Math.min(width - 3, right * width);
			x++
		) {
			const p = y * width + x
			fineX += Math.abs(smooth[p + 1] - smooth[p - 1])
			fineY += Math.abs(smooth[p + width] - smooth[p - width])
			coarseX += Math.abs(smooth[p + 2] - smooth[p - 2]) / 2
			coarseY += Math.abs(smooth[p + width * 2] - smooth[p - width * 2]) / 2
			lap += Math.abs(
				smooth[p - 1] + smooth[p + 1] + smooth[p - width] + smooth[p + width] - 4 * smooth[p]
			)
			if (residuals) {
				residuals.push(Math.abs(gray[p] - smooth[p]))
				if (gray[p] > 235) highlights++
				const rawEdge = Math.abs(gray[p + 1] - gray[p]) + Math.abs(gray[p + width] - gray[p])
				if (rawEdge < 0.5) flatEdges++
			}
			count++
		}
	}
	return {
		detail: lap / Math.max(1, count),
		edgeRatio: Math.min(fineX / Math.max(0.001, coarseX), fineY / Math.max(0.001, coarseY)),
		highlightCoverage: highlights / Math.max(1, count),
		flatEdges,
		count
	}
}

/** Recheck blur at the actual feature locations of a turned face. */
export function featuresAreReadable(
	data: Uint8ClampedArray,
	width: number,
	height: number,
	centers: readonly Point[]
): boolean {
	if (centers.length !== FEATURE_REGIONS.length) return false
	const luma = smoothedLuma(data, width, height)
	return FEATURE_REGIONS.every(([left, top, right, bottom], i) => {
		const { x, y } = centers[i]
		if (!(x >= 0 && x <= 1 && y >= 0 && y <= 1)) return false
		const halfWidth = (right - left) / 2
		const halfHeight = (bottom - top) / 2
		return isReadable(
			measureFeature(luma, width, height, [
				x - halfWidth,
				y - halfHeight,
				x + halfWidth,
				y + halfHeight
			])
		)
	})
}

/** A fixed-size face crop keeps spatial thresholds comparable across cameras. */
export function analyzeVideoPixels(
	data: Uint8ClampedArray,
	width: number,
	height: number
): VideoQualityMetrics {
	const base = analyzePixels(data, width, height)
	const luma = smoothedLuma(data, width, height)
	const { gray } = luma
	// Repeated edge discontinuities across an 8-pixel grid indicate JPEG blocking.
	let boundary = 0,
		interior = 0,
		boundaryCount = 0,
		interiorCount = 0
	for (let y = 8; y < height - 8; y++) {
		for (let x = 8; x < width - 8; x++) {
			const p = y * width + x
			const horizontal = Math.abs(gray[p] - gray[p - 1])
			const vertical = Math.abs(gray[p] - gray[p - width])
			if (x % 8 === 0) {
				boundary += horizontal
				boundaryCount++
			} else {
				interior += horizontal
				interiorCount++
			}
			if (y % 8 === 0) {
				boundary += vertical
				boundaryCount++
			} else {
				interior += vertical
				interiorCount++
			}
		}
	}
	const details: number[] = [],
		ratios: number[] = [],
		residuals: number[] = []
	let featureHighlightCoverage = 0
	let flatEdges = 0,
		edges = 0
	for (const region of FEATURE_REGIONS) {
		const feature = measureFeature(luma, width, height, region, residuals)
		featureHighlightCoverage = Math.max(featureHighlightCoverage, feature.highlightCoverage)
		flatEdges += feature.flatEdges
		edges += feature.count
		details.push(feature.detail)
		ratios.push(feature.edgeRatio)
	}
	details.sort((a, b) => a - b)
	ratios.sort((a, b) => a - b)
	residuals.sort((a, b) => a - b)
	return {
		...base,
		featureHighlightCoverage,
		compression:
			boundary / Math.max(1, boundaryCount) / Math.max(0.5, interior / Math.max(1, interiorCount)),
		detail: details[1],
		edgeRatio: ratios[1],
		noise: residuals[Math.floor(residuals.length / 2)] ?? 0,
		blockiness: flatEdges / Math.max(1, edges)
	}
}

export function videoQuality(
	metrics: VideoQualityMetrics,
	options: {
		facePixels?: number
		faceTooClose?: boolean
		frameRate?: number
		backgroundLuma?: number
		frameSize?: number
		hasFace?: boolean
	} = {}
): VideoQualityResult {
	const issues: string[] = [],
		warnings: string[] = []
	const add = (reason: string, severe: boolean) => (severe ? issues : warnings).push(reason)
	const readable = isReadable(metrics)
	if (
		metrics.luma < 65 &&
		(metrics.clippedDark > 0.08 || metrics.contrast < Math.min(22, metrics.luma * 0.3))
	)
		add(
			'low_light',
			metrics.luma < 25 || metrics.clippedDark > 0.4 || (!readable && metrics.luma < 45)
		)
	if (metrics.clippedLight > 0.08) add('overexposed', metrics.clippedLight > 0.3)
	// Glare can erase one feature while the rest of the face remains sharp.
	// Veiling flare also washes out detail without reaching highlight clipping.
	const localizedFlare =
		(metrics.highlightCoverage ?? 0) >= 0.02 && (metrics.peakHighlightCoverage ?? 0) >= 0.3
	const washedOut = metrics.luma > 165 && metrics.contrast < 24 && metrics.detail < 2
	const severeFlare =
		(washedOut && !readable) || (localizedFlare && metrics.featureHighlightCoverage >= 0.45)
	if (
		metrics.clippedLight <= 0.3 &&
		(washedOut || localizedFlare) &&
		(options.hasFace !== false || severeFlare)
	)
		add('flare', severeFlare)
	if (options.hasFace !== false) {
		if (options.facePixels !== undefined && options.facePixels < 140)
			add(options.faceTooClose ? 'low_resolution' : 'insufficient_detail', options.facePixels < 90)
		if (options.frameSize !== undefined && options.frameSize < 360)
			add('low_resolution', options.frameSize < 180)
		if (metrics.noise > 5) add('image_noise', metrics.noise > 12)
		if (metrics.compression > 2.5) add('compression_artifacts', metrics.compression > 5)
		if (
			metrics.blockiness > 0.65 &&
			metrics.contrast > 12 &&
			metrics.clippedLight < 0.08 &&
			metrics.clippedDark < 0.1
		)
			add('pixelated', metrics.blockiness > 0.82)
		if (metrics.detail < 2 || metrics.edgeRatio < 1.105) add('blur', !readable)
		if ((options.backgroundLuma ?? 0) - metrics.luma > 45 && metrics.luma < 110)
			add('backlit', !readable && metrics.luma < 45)
		const darkest = metrics.darkestRegionLuma ?? metrics.luma,
			brightest = metrics.brightestRegionLuma ?? metrics.luma
		if (brightest - darkest >= 35 && darkest < brightest * 0.6)
			add('uneven_lighting', darkest < 20 && !readable)
		if (options.frameRate !== undefined && options.frameRate < 12)
			add('low_frame_rate', options.frameRate < 5)
	} else if (metrics.detail < 0.4 && metrics.edgeRatio < 1.02) issues.push('blur')
	return {
		metrics,
		issues: [...new Set(issues)],
		warnings: [...new Set(warnings)].filter((reason) => !issues.includes(reason))
	}
}
