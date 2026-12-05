import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import fs, { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, request } from 'node:http'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createQueueApi } from '../local/api.mjs'
import { CHUNK_BYTES, Queue, QueueError } from '../local/queue.mjs'

const sample = Buffer.from('fake media data')
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
const file = (fields = {}) => ({
  id: randomUUID(),
  name: 'clip.webm',
  size: sample.length,
  type: 'video/webm',
  lastModified: 42,
  ...fields,
})
const report = (usable, completedSteps = ['center', 'left', 'right', 'left', 'center']) => ({
  version: 1,
  durationMs: 6500,
  samples: 10,
  usable,
  completedSteps,
  issues: {blur: 1},
  warnings: {pixelated: 2},
})

let directory
let queue
let server
let origin

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'video-flow-queue-'))
  queue = new Queue(directory)
})

afterEach(async () => {
  if (server) {
    server.close()
    await once(server, 'close')
    server = undefined
  }
  queue.close()
  rmSync(directory, {recursive: true, force: true})
})

function append(id, start = 0, end = sample.length) {
  const bytes = sample.subarray(start, end)
  return queue.append(id, start, bytes, digest(bytes)).entry
}

function restart() {
  queue.close()
  queue = new Queue(directory)
}

async function listen(wake) {
  const api = createQueueApi(queue, {wake})
  server = createServer(async (req, res) => {
    if (!await api(req, res)) res.writeHead(404).end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  origin = 'http://127.0.0.1:' + server.address().port
}

describe('durable video queue', () => {
  it('keeps manifests ordered and idempotent and rejects conflicting IDs atomically', () => {
    const first = file()
    const invalid = file({name: 'empty.webm', size: 0})
    const third = file({name: 'bad.txt', type: 'text/plain'})
    expect(queue.importManifest([first, invalid, third]).entries.map(({status}) => status))
      .toEqual(['uploading', 'error', 'error'])
    queue.importManifest([first])
    expect(() => queue.importManifest([file(), {...first, size: first.size + 1}]))
      .toThrow('already belongs to a different file')
    expect(queue.list(1, 1)).toMatchObject({running: false, total: 3, entries: [{id: invalid.id}]})
    expect(queue.listImports()).toMatchObject({total: 1, entries: [{id: first.id}]})
  })

  it('recovers committed upload offsets and proves the saved prefix after a restart', () => {
    const clip = file()
    queue.importManifest([clip])
    expect(append(clip.id, 0, 4)).toMatchObject({uploadedBytes: 4, status: 'uploading'})
    // Simulate a process stopping after writing bytes and before saving the offset.
    appendFileSync(queue.sourcePath(clip.id), 'uncommitted bytes')
    restart()
    expect(queue.getImport(clip.id)).toMatchObject({
      prefixSha256: digest(sample.subarray(0, 4)),
      entry: {uploadedBytes: 4},
    })
    expect(append(clip.id, 0, 4).uploadedBytes).toBe(4)
    const other = Buffer.from('bad!')
    expect(() => queue.append(clip.id, 0, other, digest(other))).toThrow('differs')
    expect(() => append(clip.id, 5)).toThrow('saved upload position')
    expect(append(clip.id, 4)).toMatchObject({uploadedBytes: sample.length, status: 'queued'})
    expect(append(clip.id, 4).status).toBe('queued')
    expect(readFileSync(queue.sourcePath(clip.id))).toEqual(sample)
  })

  it('handles a final chunk retry after the report commits and its source is released', () => {
    const clip = file()
    queue.importManifest([clip])
    append(clip.id)
    queue.start()
    expect(queue.claim()).toMatchObject({id: clip.id, status: 'checking'})
    queue.commit(clip.id, {report: report(9)})
    expect(existsSync(queue.sourcePath(clip.id))).toBe(false)
    expect(append(clip.id)).toMatchObject({id: clip.id, status: 'done', eligible: true})
    const other = Buffer.alloc(sample.length)
    expect(() => queue.append(clip.id, 0, other, digest(other))).toThrow(QueueError)
  })

  it('retains running state, restores an interrupted claim, and lets paused checks finish', () => {
    const first = file()
    const second = file()
    queue.importManifest([first, second])
    append(first.id)
    append(second.id)
    expect(queue.claim()).toBeUndefined()
    queue.start()
    expect(queue.claim().id).toBe(first.id)
    restart()
    expect(queue.running).toBe(true)
    expect(queue.claim().id).toBe(first.id)
    queue.progress(first.id, 2, 8)
    expect(queue.list(1, 1).active[0]).toMatchObject({id: first.id, progress: 25, duration: 8})
    queue.pause()
    expect(queue.claim()).toBeUndefined()
    expect(() => queue.clear()).toThrow('active checks')
    queue.commit(first.id, {error: 'Video could not decode.'})
    restart()
    expect(queue.list()).toMatchObject({running: false, counts: {queued: 1, error: 1}, active: []})
    queue.clear()
    expect(queue.list()).toMatchObject({running: false, total: 0})
    expect(existsSync(queue.sourcePath(second.id))).toBe(false)
  })

  it('exports pending rows, reasons and the exact eligible percentage boundary', () => {
    const passing = file({name: '=SUM(1,2).mp4'})
    const failing = file({name: 'too soft.mp4'})
    const partial = file()
    queue.importManifest([passing, failing, partial])
    append(passing.id)
    append(failing.id)
    queue.start()
    queue.commit(queue.claim().id, {report: report(9)})
    queue.commit(queue.claim().id, {report: report(8, ['center'])})
    expect(queue.list()).toMatchObject({eligible: 1, counts: {done: 2, uploading: 1}})
    const csv = [...queue.csv()].join('')
    expect(csv).toContain(`"'=SUM(1,2).mp4","Meets guide","6.5","center → left → right → left → center","9","10","90"`)
    expect(csv).toContain('Doesn’t meet guide')
    expect(csv).toContain('Completed 1 of 5 poses | Fewer than 90% of sampled frames were usable')
    expect(csv).toContain('blur (1)')
    expect(csv).toContain('pixelated (2)')
    expect(csv).toContain('Import incomplete')
  })

  it('recovers from a simulated disk-full error halfway through a chunk write', () => {
    const previous = file()
    const interrupted = file()
    queue.importManifest([previous, interrupted])
    append(previous.id)
    append(interrupted.id, 0, 4)
    const remaining = sample.subarray(4)
    const realWrite = fs.writeSync
    fs.writeSync = (fd, buffer, offset, length, position) => {
      if (buffer !== remaining) return realWrite(fd, buffer, offset, length, position)
      if (!offset) return realWrite(fd, buffer, offset, 3, position)
      throw Object.assign(new Error('Simulated disk is full'), {code: 'ENOSPC'})
    }
    syncBuiltinESMExports()
    try {
      expect(() => queue.append(interrupted.id, 4, remaining, digest(remaining)))
        .toThrow('Simulated disk is full')
    } finally {
      fs.writeSync = realWrite
      syncBuiltinESMExports()
    }
    expect(readFileSync(queue.sourcePath(interrupted.id))).toEqual(sample.subarray(0, 7))
    expect(queue.getImport(interrupted.id)).toMatchObject({
      entry: {uploadedBytes: 4, status: 'uploading'},
      prefixSha256: digest(sample.subarray(0, 4)),
    })
    expect(readFileSync(queue.sourcePath(previous.id))).toEqual(sample)
    expect(queue.getImport(previous.id).entry).toMatchObject({
      uploadedBytes: sample.length, status: 'queued',
    })
    restart()
    expect(append(interrupted.id, 4)).toMatchObject({uploadedBytes: sample.length, status: 'queued'})
    expect(readFileSync(queue.sourcePath(interrupted.id))).toEqual(sample)
    expect(readFileSync(queue.sourcePath(previous.id))).toEqual(sample)
  })

  it('keeps the committed prefix after a rejected hash and reports missing source data', () => {
    const clip = file()
    queue.importManifest([clip])
    append(clip.id, 0, 4)
    expect(() => queue.append(clip.id, 4, sample.subarray(4), digest(sample))).toThrow('checksum')
    expect(queue.getImport(clip.id).entry.uploadedBytes).toBe(4)
    writeFileSync(queue.sourcePath(clip.id), sample.subarray(0, 2))
    expect(() => queue.getImport(clip.id)).toThrow('saved video data could not be read')
    expect(() => append(clip.id, 4)).toThrow('saved video data is incomplete')
  })
})

describe('queue HTTP API', () => {
  it('accepts resumable chunks, rejects impossible offsets and body sizes, and exports CSV', async () => {
    let wakes = 0
    await listen(() => wakes++)
    const clip = file()
    const start = await fetch(origin + '/api/queue/start', {method: 'POST'})
    expect(start.status).toBe(200)
    const manifest = await fetch(origin + '/api/imports', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({files: [clip]}),
    })
    expect(await manifest.json()).toMatchObject({entries: [{id: clip.id, status: 'uploading'}]})
    const put = (offset, body, checksum = digest(body)) => fetch(
      origin + '/api/imports/' + clip.id + '?offset=' + offset,
      {method: 'PUT', headers: {'Content-Type': 'application/octet-stream', 'X-Chunk-SHA256': checksum}, body},
    )
    expect((await put(0, Buffer.alloc(CHUNK_BYTES + 1))).status).toBe(413)
    expect((await put(30, sample)).status).toBe(409)
    expect((await put(0, sample, 'f'.repeat(64))).status).toBe(422)
    expect(await (await put(0, sample.subarray(0, 4))).json()).toMatchObject({
      entry: {uploadedBytes: 4, status: 'uploading'},
    })
    expect(await (await fetch(origin + '/api/imports/' + clip.id)).json()).toMatchObject({
      entry: {uploadedBytes: 4},
      prefixSha256: digest(sample.subarray(0, 4)),
    })
    expect(await (await put(4, sample.subarray(4))).json()).toMatchObject({
      entry: {uploadedBytes: sample.length, status: 'queued'},
    })
    expect(wakes).toBe(2)
    expect((await fetch(origin + '/api/queue?limit=101')).status).toBe(400)
    const csv = await fetch(origin + '/api/results.csv')
    expect(csv.headers.get('content-disposition')).toContain('video-flow-results.csv')
    expect(await csv.text()).toContain('Queued')
  })

  it('blocks clear while a request body is active and releases the guard after abort', async () => {
    await listen()
    const clip = file()
    queue.importManifest([clip])
    const opened = once(server, 'request')
    const pending = request(origin + '/api/imports/' + clip.id + '?offset=0', {
      method: 'PUT',
      headers: {
        'Content-Length': sample.length,
        'Content-Type': 'application/octet-stream',
        'X-Chunk-SHA256': digest(sample),
      },
    })
    pending.on('error', () => {})
    pending.flushHeaders()
    const [incoming] = await opened
    expect((await fetch(origin + '/api/queue/clear', {method: 'POST'})).status).toBe(409)
    const closed = once(incoming, 'close')
    pending.destroy()
    try {
      await closed
    } catch {
      // IncomingMessage emits an abort error before closing.
    }
    await new Promise((resolve) => setImmediate(resolve))
    const clear = await fetch(origin + '/api/queue/clear', {method: 'POST'})
    expect(await clear.json()).toMatchObject({running: false, total: 0})
  })
})
