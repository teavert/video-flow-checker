import { createHash } from 'node:crypto'
import {
  closeSync,
  existsSync,
  fstatSync,
  fsyncSync,
  ftruncateSync,
  mkdirSync,
  openSync,
  readSync,
  readdirSync,
  rmSync,
  writeSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { CSV_HEADER, csvResult, fileIssue, GUIDE_STEPS, meetsGuide } from '../src/shared-rules.mjs'

export const CHUNK_BYTES = 1024 * 1024
export const MANIFEST_FILES = 100
const ID_PATTERN = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const SHA256_PATTERN = /^[0-9a-f]{64}$/
const STATUSES = ['uploading', 'queued', 'checking', 'done', 'error']

export class QueueError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

function requireId(id) {
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) {
    throw new QueueError(400, 'Invalid import ID.')
  }
}

function validateManifest(files) {
  if (!Array.isArray(files) || !files.length || files.length > MANIFEST_FILES) {
    throw new QueueError(400, 'Supply between 1 and 100 files per manifest request.')
  }
  return files.map((file) => {
    if (!file || typeof file !== 'object') throw new QueueError(400, 'Invalid file metadata.')
    const {id, name, size, type, lastModified} = file
    requireId(id)
    if (
      typeof name !== 'string' || !name.length || name.length > 1024 || name.includes('\0') ||
      !Number.isSafeInteger(size) || size < 0 ||
      typeof type !== 'string' || type.length > 128 ||
      !Number.isSafeInteger(lastModified) || lastModified < 0
    ) {
      throw new QueueError(400, 'Invalid file metadata.')
    }
    return {id, name, size, type, lastModified}
  })
}

function hash(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function readAt(fd, buffer, start, length, position) {
  let done = 0
  while (done < length) {
    const bytes = readSync(fd, buffer, start + done, length - done, position + done)
    if (!bytes) throw new QueueError(409, 'The saved video data could not be read. Import the original file again.')
    done += bytes
  }
}

function writeAt(fd, buffer, position) {
  let done = 0
  while (done < buffer.length) {
    const bytes = writeSync(fd, buffer, done, buffer.length - done, position + done)
    if (!bytes) throw new QueueError(507, 'The disk could not save this chunk.')
    done += bytes
  }
}

function normalizedPosition(value) {
  return Number.isFinite(value) && value >= 0 ? value : null
}

function validCounts(value, samples) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length <= 128 &&
    Object.entries(value).every(([name, count]) =>
      /^[a-z][a-z0-9_]{0,79}$/.test(name) &&
      Number.isSafeInteger(count) && count >= 0 && count <= samples
    )
}

function validateReport(report) {
  if (
    report?.version !== 1 ||
    !Number.isSafeInteger(report.durationMs) || report.durationMs < 0 || report.durationMs > 180000 ||
    !Number.isSafeInteger(report.samples) || report.samples < 1 || report.samples > 1001 ||
    !Number.isSafeInteger(report.usable) || report.usable < 0 || report.usable > report.samples ||
    !Array.isArray(report.completedSteps) || report.completedSteps.length > GUIDE_STEPS.length ||
    report.completedSteps.some((pose, index) => GUIDE_STEPS[index] !== pose) ||
    !validCounts(report.issues, report.samples) || !validCounts(report.warnings, report.samples)
  ) {
    throw new QueueError(400, 'Invalid analysis report.')
  }
}

export class Queue {
  #db
  #databasePath
  #spool
  #active = new Map()
  #running
  #revision = Date.now()
  #summary
  #imports = 0

  constructor(directory) {
    const root = resolve(directory)
    this.#spool = join(root, 'spool')
    mkdirSync(this.#spool, {recursive: true})
    this.#databasePath = join(root, 'queue.sqlite')
    this.#db = new DatabaseSync(this.#databasePath)
    try {
      this.#db.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = FULL;
        PRAGMA busy_timeout = 5000;
        CREATE TABLE IF NOT EXISTS queue_settings (
          singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
          running INTEGER NOT NULL CHECK (running IN (0, 1))
        ) STRICT;
        INSERT OR IGNORE INTO queue_settings (singleton, running) VALUES (1, 0);
        CREATE TABLE IF NOT EXISTS queue_entries (
          sequence INTEGER PRIMARY KEY,
          id TEXT NOT NULL UNIQUE,
          name TEXT NOT NULL,
          size INTEGER NOT NULL,
          type TEXT NOT NULL,
          lastModified INTEGER NOT NULL,
          uploadedBytes INTEGER NOT NULL DEFAULT 0,
          status TEXT NOT NULL CHECK (status IN ('uploading', 'queued', 'checking', 'done', 'error')),
          report TEXT,
          error TEXT,
          eligible INTEGER NOT NULL DEFAULT 0,
          lastChunkOffset INTEGER,
          lastChunkHash TEXT
        ) STRICT;
        CREATE INDEX IF NOT EXISTS queue_status ON queue_entries(status, sequence);
        CREATE INDEX IF NOT EXISTS queue_eligible ON queue_entries(eligible) WHERE eligible = 1;
        UPDATE queue_entries SET status = 'queued' WHERE status = 'checking';
      `)
      this.#running = Boolean(this.#db.prepare('SELECT running FROM queue_settings').get().running)
      this.#cleanSpool()
    } catch (error) {
      this.#db.close()
      throw error
    }
  }

  get running() {
    return this.#running
  }

  #atomic(callback) {
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      const value = callback()
      this.#db.exec('COMMIT')
      return value
    } catch (error) {
      if (this.#db.isTransaction) this.#db.exec('ROLLBACK')
      throw error
    }
  }

  #changed(statusChanged = false) {
    this.#revision++
    if (statusChanged) this.#summary = undefined
  }

  #row(id) {
    requireId(id)
    return this.#db.prepare('SELECT * FROM queue_entries WHERE id = ?').get(id)
  }

  #requiredRow(id) {
    const row = this.#row(id)
    if (!row) throw new QueueError(404, 'This import is no longer in the queue.')
    return row
  }

  #entry(row) {
    const {id, name, size, type, lastModified, uploadedBytes, status, report, error, eligible} = row
    return {
      id, name, size, type, lastModified, uploadedBytes, status, error,
      eligible: Boolean(eligible),
      report: report ? JSON.parse(report) : null,
      progress: this.#active.get(id)?.progress ?? null,
      duration: this.#active.get(id)?.duration ?? null,
    }
  }

  list(offset = 0, limit = 100) {
    if (!this.#summary) {
      const counts = Object.fromEntries(STATUSES.map((status) => [status, 0]))
      for (const {status, count} of this.#db.prepare(
        'SELECT status, COUNT(*) AS count FROM queue_entries GROUP BY status',
      ).all()) {
        counts[status] = count
      }
      const total = Object.values(counts).reduce((sum, count) => sum + count, 0)
      const eligible = this.#db.prepare(
        'SELECT COUNT(*) AS count FROM queue_entries WHERE eligible = 1',
      ).get().count
      this.#summary = {counts, total, eligible}
    }
    return {
      ...this.#summary,
      running: this.#running,
      revision: this.#revision,
      entries: this.#db.prepare(
        'SELECT * FROM queue_entries ORDER BY sequence LIMIT ? OFFSET ?',
      ).all(limit, offset).map((row) => this.#entry(row)),
      active: this.#db.prepare(
        "SELECT * FROM queue_entries WHERE status = 'checking' ORDER BY sequence",
      ).all().map((row) => this.#entry(row)),
    }
  }

  listImports(offset = 0, limit = 100) {
    return {
      entries: this.#db.prepare(`
        SELECT * FROM queue_entries WHERE status = 'uploading' ORDER BY sequence LIMIT ? OFFSET ?
      `).all(limit, offset).map((row) => this.#entry(row)),
      total: this.#db.prepare(
        "SELECT COUNT(*) AS count FROM queue_entries WHERE status = 'uploading'",
      ).get().count,
    }
  }

  beginImport() {
    this.#imports++
    return () => { this.#imports-- }
  }

  importManifest(files) {
    const manifest = validateManifest(files)
    const insert = this.#db.prepare(`
      INSERT INTO queue_entries (id, name, size, type, lastModified, status, error)
      VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *
    `)
    let added = false
    const rows = this.#atomic(() => manifest.map((file) => {
      const existing = this.#row(file.id)
      if (existing) {
        const metadata = ['name', 'size', 'type', 'lastModified']
        if (metadata.some((field) => file[field] !== existing[field])) {
          throw new QueueError(409, 'This import ID already belongs to a different file.')
        }
        return existing
      }
      const {id, name, size, type, lastModified} = file
      const error = fileIssue(file) ?? null
      added = true
      return insert.get(id, name, size, type, lastModified, error ? 'error' : 'uploading', error)
    }))
    if (added) this.#changed(true)
    return {entries: rows.map((row) => this.#entry(row))}
  }

  sourcePath(id) {
    requireId(id)
    return join(this.#spool, id + '.upload')
  }

  #source(row) {
    const path = this.sourcePath(row.id)
    if (!existsSync(path)) {
      throw new QueueError(409, 'The saved video data is missing. Import the original file again.')
    }
    return path
  }

  getImport(id) {
    const row = this.#requiredRow(id)
    let prefixSha256 = null
    if (row.status === 'uploading' && row.uploadedBytes) {
      const fd = openSync(this.#source(row), 'r')
      try {
        const prefix = createHash('sha256')
        const buffer = Buffer.allocUnsafe(Math.min(CHUNK_BYTES, row.uploadedBytes))
        for (let offset = 0; offset < row.uploadedBytes; offset += buffer.length) {
          const length = Math.min(buffer.length, row.uploadedBytes - offset)
          readAt(fd, buffer, 0, length, offset)
          prefix.update(buffer.subarray(0, length))
        }
        prefixSha256 = prefix.digest('hex')
      } finally {
        closeSync(fd)
      }
    }
    return {entry: this.#entry(row), prefixSha256}
  }

  append(id, offset, bytes, sha256) {
    if (
      !Number.isSafeInteger(offset) || offset < 0 ||
      !Buffer.isBuffer(bytes) || !bytes.length || bytes.length > CHUNK_BYTES ||
      typeof sha256 !== 'string' || !SHA256_PATTERN.test(sha256)
    ) {
      throw new QueueError(400, 'Supply a valid offset, chunk, and SHA-256 digest.')
    }
    if (hash(bytes) !== sha256) throw new QueueError(422, 'The chunk checksum did not match.')
    const old = this.#requiredRow(id)
    const end = offset + bytes.length
    if (offset > old.uploadedBytes || end > old.size) {
      throw new QueueError(409, 'This chunk does not match the saved upload position.')
    }
    const sameFinalChunk = old.uploadedBytes === old.size &&
      old.lastChunkOffset === offset && old.lastChunkHash === sha256 && end === old.size
    if (sameFinalChunk) return {entry: this.#entry(old)}

    if (offset < old.uploadedBytes) {
      if (end > old.uploadedBytes || !existsSync(this.sourcePath(id))) {
        throw new QueueError(409, 'This chunk overlaps the saved upload position.')
      }
      const fd = openSync(this.#source(old), 'r')
      try {
        const saved = Buffer.allocUnsafe(bytes.length)
        readAt(fd, saved, 0, saved.length, offset)
        if (!saved.equals(bytes)) throw new QueueError(409, 'This chunk differs from the saved video.')
      } finally {
        closeSync(fd)
      }
      return {entry: this.#entry(old)}
    }

    if (old.status !== 'uploading') throw new QueueError(409, 'This entry cannot receive more data.')
    const fd = openSync(offset ? this.#source(old) : this.sourcePath(id), offset ? 'r+' : 'w')
    try {
      const sourceBytes = fstatSync(fd).size
      if (sourceBytes < offset) {
        throw new QueueError(409, 'The saved video data is incomplete. Import the original file again.')
      }
      // Keep only the SQLite-committed prefix after an interrupted disk write.
      if (sourceBytes > offset) ftruncateSync(fd, offset)
      writeAt(fd, bytes, offset)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    if (!offset && process.platform !== 'win32') {
      // Persist the newly created spool entry before SQLite acknowledges its first bytes.
      const directory = openSync(this.#spool, 'r')
      try {
        fsyncSync(directory)
      } finally {
        closeSync(directory)
      }
    }
    const status = end === old.size ? 'queued' : 'uploading'
    const row = this.#db.prepare(`
      UPDATE queue_entries
      SET uploadedBytes = ?, status = ?, lastChunkOffset = ?, lastChunkHash = ?
      WHERE id = ?
      RETURNING *
    `).get(end, status, offset, sha256, id)
    this.#changed(status !== old.status)
    return {entry: this.#entry(row)}
  }

  #setRunning(running) {
    if (this.#running === running) return
    this.#db.prepare('UPDATE queue_settings SET running = ? WHERE singleton = 1').run(Number(running))
    this.#running = running
    this.#changed()
  }

  start() {
    this.#setRunning(true)
  }

  pause() {
    this.#setRunning(false)
  }

  claim() {
    if (!this.#running) return undefined
    const row = this.#db.prepare(`
      UPDATE queue_entries SET status = 'checking'
      WHERE sequence = (
        SELECT sequence FROM queue_entries WHERE status = 'queued' ORDER BY sequence LIMIT 1
      )
      RETURNING *
    `).get()
    if (!row) return undefined
    this.#active.set(row.id, {progress: null, duration: null})
    this.#changed(true)
    return this.#entry(row)
  }

  progress(id, seconds, duration) {
    if (!this.#active.has(id)) return
    const current = normalizedPosition(seconds)
    const total = normalizedPosition(duration)
    const progress = current !== null && total ? Math.min(100, 100 * current / total) : null
    const prior = this.#active.get(id)
    if (prior.progress === progress && prior.duration === total) return
    this.#active.set(id, {progress, duration: total})
    this.#changed()
  }

  commit(id, {report, error}) {
    const row = this.#requiredRow(id)
    if (row.status !== 'checking') return false
    if (report) validateReport(report)
    else if (typeof error !== 'string' || !error.trim()) {
      throw new QueueError(400, 'Supply the completed analysis report or an error.')
    }
    const eligible = Boolean(report && meetsGuide(report))
    this.#db.prepare(`
      UPDATE queue_entries SET report = ?, error = ?, eligible = ?, status = ? WHERE id = ?
    `).run(
      report ? JSON.stringify(report) : null,
      report ? null : error.slice(0, 1000),
      Number(eligible),
      report ? 'done' : 'error',
      id,
    )
    this.#active.delete(id)
    this.#changed(true)
    this.#removeSource(id)
    return true
  }

  requeue(id) {
    requireId(id)
    const result = this.#db.prepare(
      "UPDATE queue_entries SET status = 'queued' WHERE id = ? AND status = 'checking'",
    ).run(id)
    if (!result.changes) return false
    this.#active.delete(id)
    this.#changed(true)
    return true
  }

  #removeSource(id) {
    try {
      rmSync(this.sourcePath(id), {force: true})
    } catch {
      // Startup and Clear retry terminal-file cleanup after handles are released.
    }
  }

  #cleanSpool() {
    const find = this.#db.prepare('SELECT status FROM queue_entries WHERE id = ?')
    for (const file of readdirSync(this.#spool, {withFileTypes: true})) {
      if (!file.isFile() || !file.name.endsWith('.upload')) continue
      const id = file.name.slice(0, -7)
      if (!ID_PATTERN.test(id)) continue
      const row = find.get(id)
      if (!row || row.status === 'done' || row.status === 'error') this.#removeSource(id)
    }
  }

  clear() {
    if (this.#active.size || this.#imports) {
      throw new QueueError(409, 'Wait for active checks and imports to finish before clearing the queue.')
    }
    this.#atomic(() => {
      this.#db.exec('DELETE FROM queue_entries')
      this.#db.exec('UPDATE queue_settings SET running = 0 WHERE singleton = 1')
    })
    this.#running = false
    this.#changed(true)
    this.#cleanSpool()
  }

  *csv() {
    // A dedicated reader gives the download a stable view while the queue keeps moving.
    const reader = new DatabaseSync(this.#databasePath, {readOnly: true})
    try {
      const rows = reader.prepare(
        'SELECT name, status, report, error FROM queue_entries ORDER BY sequence',
      ).iterate()
      yield CSV_HEADER
      for (const row of rows) yield csvRecord(row)
    } finally {
      reader.close()
    }
  }

  close() {
    this.#db.close()
  }
}

const QUEUE_VERDICTS = {
  uploading: 'Import incomplete',
  queued: 'Queued',
  checking: 'Checking',
  error: 'Couldn’t assess',
}

function csvRecord({name, status, report, error}) {
  if (report) return csvResult({name, report: JSON.parse(report)})
  return csvResult({name, verdict: QUEUE_VERDICTS[status], reason: error ?? ''})
}
