import type { Matrix } from '@mediapipe/tasks-vision'

export const MAX_PITCH_DEGREES = 12

/** MediaPipe returns a column-major similarity transform. Use XYZ Euler pitch
 * (R = Rz * Ry * Rx), removing uniform scale before separating yaw and pitch.
 */
export function pitchFromMatrix(matrix: Matrix | undefined): number | null {
	if (
		!matrix ||
		matrix.rows !== 4 ||
		matrix.columns !== 4 ||
		matrix.data.length !== 16 ||
		!matrix.data.every(Number.isFinite)
	)
		return null
	const m = matrix.data
	const scale = Math.hypot(m[0], m[1], m[2])
	if (scale < 1e-6) return null
	const yScale = Math.hypot(m[4], m[5], m[6])
	const zScale = Math.hypot(m[8], m[9], m[10])
	if (Math.abs(yScale / scale - 1) > 0.05 || Math.abs(zScale / scale - 1) > 0.05) return null
	const dot = (a: number, b: number) =>
		(m[a] * m[b] + m[a + 1] * m[b + 1] + m[a + 2] * m[b + 2]) / (scale * scale)
	if ([dot(0, 4), dot(0, 8), dot(4, 8)].some((value) => Math.abs(value) > 0.05)) return null
	const determinant =
		m[0] * (m[5] * m[10] - m[9] * m[6]) -
		m[4] * (m[1] * m[10] - m[9] * m[2]) +
		m[8] * (m[1] * m[6] - m[5] * m[2])
	if (
		determinant <= 0 ||
		Math.abs(m[3]) > 1e-6 ||
		Math.abs(m[7]) > 1e-6 ||
		Math.abs(m[11]) > 1e-6 ||
		Math.abs(m[15] - 1) > 1e-6
	)
		return null
	// The pitch decomposition is undefined at a 90-degree yaw.
	if (Math.hypot(m[0], m[1]) / scale < 0.1) return null
	const pitch = (Math.atan2(m[6], m[10]) * 180) / Math.PI
	return Number.isFinite(pitch) ? pitch : null
}

export function isEyeLevel(analysis: { pitchDegrees?: number | null }): boolean {
	return (
		typeof analysis.pitchDegrees === 'number' &&
		Number.isFinite(analysis.pitchDegrees) &&
		Math.abs(analysis.pitchDegrees) <= MAX_PITCH_DEGREES
	)
}
