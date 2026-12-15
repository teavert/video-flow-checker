export const MAX_VIDEO_MIB = 256
const MIN_USABLE_PERCENT = 90

export const LIMIT_BYTES = MAX_VIDEO_MIB * 1024 * 1024
export const GUIDE_STEPS = Object.freeze(['center', 'left', 'right', 'left', 'center'])

export function fileIssue({name, type, size}) {
  if (!/\.(mp4|webm)$/i.test(name) && !['video/mp4', 'video/webm'].includes(type)) {
    return 'Choose an MP4 or WebM video.'
  }
  return fileSizeIssue(size)
}

export function fileSizeIssue(size) {
  if (!size) return 'This file is empty.'
  if (size > LIMIT_BYTES) return `This file exceeds the ${MAX_VIDEO_MIB} MiB limit.`
}

export function qualityPercent(report) {
  return report.samples ? Math.floor((1000 * report.usable) / report.samples) / 10 : 0
}

export function qualityPassed(report) {
  return report.samples > 0 && report.usable * 100 >= report.samples * MIN_USABLE_PERCENT
}

export function guidePassed(report) {
  return report.completedSteps.length === GUIDE_STEPS.length &&
    GUIDE_STEPS.every((pose, index) => report.completedSteps[index] === pose)
}

export function meetsGuide(report) {
  return guidePassed(report) && qualityPassed(report)
}

export function reportVerdict(report) {
  return meetsGuide(report) ? 'Meets guide' : 'Doesn’t meet guide'
}

export function issueLabel(issue) {
  return issue.replaceAll('_', ' ')
}

export function resultReasons(report) {
  const reasons = []
  if (!guidePassed(report)) {
    reasons.push(`Completed ${report.completedSteps.length} of ${GUIDE_STEPS.length} poses`)
  }
  if (!qualityPassed(report)) {
    reasons.push(`Fewer than ${MIN_USABLE_PERCENT}% of sampled frames were usable`)
  }
  return reasons
}

function csvLine(cells) {
  return cells.map((value) => {
    // File names are user-controlled and may be opened in a spreadsheet.
    const safe = typeof value === 'string' && /^(\s*[=+\-@]|[\t\r\n])/.test(value)
      ? "'" + value
      : value
    return '"' + String(safe).replaceAll('"', '""') + '"'
  }).join(',') + '\r\n'
}

function issueCounts(issues) {
  return Object.entries(issues)
    .map(([issue, count]) => `${issueLabel(issue)} (${count})`)
    .join(' | ')
}

export const CSV_HEADER = csvLine([
  'Filename', 'Verdict', 'Duration (seconds)', 'Completed steps', 'Usable samples',
  'Total samples', 'Usable frames (%)', 'Reasons', 'Issues', 'Advisories',
])

export function csvResult({name, report, verdict, reason = ''}) {
  if (!report) return csvLine([name, verdict, '', '', '', '', '', reason, '', ''])
  return csvLine([
    name, reportVerdict(report), report.durationMs / 1000, report.completedSteps.join(' → '),
    report.usable, report.samples, qualityPercent(report), resultReasons(report).join(' | '),
    issueCounts(report.issues), issueCounts(report.warnings),
  ])
}
