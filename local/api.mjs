import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { CHUNK_BYTES, QueueError } from './queue.mjs'

const MANIFEST_BYTES = 512 * 1024

function json(res, status, body) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  res.end(JSON.stringify(body))
}

function contentType(req, expected) {
  const actual = req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase()
  if (actual !== expected) throw new QueueError(415, 'Unexpected request content type.')
}

async function readBody(req, limit) {
  const declaredLength = Number(req.headers['content-length'])
  if (declaredLength > limit) {
    req.resume()
    throw new QueueError(413, 'The request body is too large.')
  }
  const chunks = []
  let length = 0
  for await (const chunk of req.iterator({destroyOnReturn: false})) {
    length += chunk.length
    if (length > limit) {
      req.resume()
      throw new QueueError(413, 'The request body is too large.')
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, length)
}

async function manifest(req) {
  contentType(req, 'application/json')
  const body = await readBody(req, MANIFEST_BYTES)
  try {
    return JSON.parse(body.toString('utf8'))
  } catch {
    throw new QueueError(400, 'Invalid JSON manifest.')
  }
}

function intParam(url, key, {defaultValue, min = 0, max = Number.MAX_SAFE_INTEGER} = {}) {
  const raw = url.searchParams.get(key)
  if (raw === null && defaultValue !== undefined) return defaultValue
  const number = Number(raw)
  if (raw === null || !/^\d+$/.test(raw) || !Number.isSafeInteger(number) || number < min || number > max) {
    throw new QueueError(400, 'Invalid ' + key + '.')
  }
  return number
}

function pageParams(url) {
  return [
    intParam(url, 'offset', {defaultValue: 0}),
    intParam(url, 'limit', {defaultValue: 100, min: 1, max: 100}),
  ]
}

function method(req, res, ...allowed) {
  if (!allowed.includes(req.method)) {
    res.setHeader('Allow', allowed.join(', '))
    throw new QueueError(405, 'Method not allowed.')
  }
}

function diskError(error) {
  return ['ENOSPC', 'EDQUOT'].includes(error?.code) ||
    (error?.code === 'ERR_SQLITE_ERROR' && (error.errcode & 255) === 13)
}

export function createQueueApi(queue, {wake = () => {}} = {}) {
  return async function handleQueueApi(req, res) {
    const url = new URL(req.url, 'http://localhost')
    const path = url.pathname
    const matchedImport = /^\/api\/imports\/([^/]+)$/.exec(path)
    const control = /^\/api\/queue\/(start|pause|clear)$/.exec(path)?.[1]
    try {
      if (path === '/api/queue') {
        method(req, res, 'GET')
        json(res, 200, queue.list(...pageParams(url)))
      } else if (path === '/api/imports') {
        method(req, res, 'GET', 'POST')
        if (req.method === 'GET') {
          json(res, 200, queue.listImports(...pageParams(url)))
        } else {
          const release = queue.beginImport()
          try {
            const body = await manifest(req)
            json(res, 200, queue.importManifest(body?.files))
          } finally {
            release()
          }
        }
      } else if (matchedImport) {
        method(req, res, 'GET', 'PUT')
        const id = matchedImport[1]
        if (req.method === 'GET') {
          json(res, 200, queue.getImport(id))
        } else {
          contentType(req, 'application/octet-stream')
          const offset = intParam(url, 'offset')
          const release = queue.beginImport()
          try {
            const body = await readBody(req, CHUNK_BYTES)
            const result = queue.append(id, offset, body, req.headers['x-chunk-sha256'])
            json(res, 200, result)
            if (result.entry.status === 'queued') wake()
          } finally {
            release()
          }
        }
      } else if (control) {
        method(req, res, 'POST')
        queue[control]()
        json(res, 200, queue.list())
        if (control === 'start') wake()
      } else if (path === '/api/results.csv') {
        method(req, res, 'GET')
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="video-flow-results.csv"',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        })
        await pipeline(Readable.from(queue.csv()), res)
      } else {
        return false
      }
    } catch (error) {
      if (res.destroyed || res.writableEnded) return true
      if (res.headersSent) {
        res.destroy()
      } else if (error instanceof QueueError) {
        json(res, error.status, {error: error.message})
      } else if (diskError(error)) {
        json(res, 507, {error: 'There is not enough disk space. Free some space and resume the import.'})
      } else {
        console.error('Local queue request failed', error)
        json(res, 500, {error: 'The local queue could not complete the request. Try again.'})
      }
    }
    return true
  }
}
