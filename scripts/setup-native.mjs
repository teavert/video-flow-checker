import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { unzipSync } from 'fflate'

const root = fileURLToPath(new URL('../', import.meta.url))
const lock = JSON.parse(await readFile(path.join(root, 'native.lock.json'), 'utf8'))
const target = path.join(root, lock.library.path)
const wheelCache = path.join(path.dirname(target), 'mediapipe.whl')

function matches(bytes, expected) {
  return bytes?.length === expected.bytes &&
    createHash('sha256').update(bytes).digest('hex') === expected.sha256
}

async function readExisting(file) {
  try {
    return await readFile(file)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return null
  }
}

async function replaceFile(file, bytes) {
  const temp = `${file}.${randomUUID()}.tmp`
  try {
    await writeFile(temp, bytes)
    await rename(temp, file)
  } finally {
    await rm(temp, { force: true })
  }
}

async function downloadWheel() {
  const cached = await readExisting(wheelCache)
  if (matches(cached, lock.wheel)) return cached
  console.log(`Downloading the MediaPipe ${lock.version} Windows x64 runtime from PyPI.`)
  let bytes
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const response = await fetch(lock.wheel.url, { signal: AbortSignal.timeout(120_000) })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      bytes = Buffer.from(await response.arrayBuffer())
      break
    } catch (error) {
      if (attempt === 2) throw new Error(`Could not download the pinned MediaPipe wheel: ${error.message}`)
    }
  }
  if (!matches(bytes, lock.wheel)) throw new Error('The downloaded MediaPipe wheel failed SHA-256 verification.')
  await replaceFile(wheelCache, bytes)
  return bytes
}

async function setup() {
  if (process.platform !== lock.platform || process.arch !== lock.architecture) {
    throw new Error('The native queue requires a Windows x64 Node.js runtime. Use pnpm dev for browser-only analysis on other systems.')
  }
  const existing = await readExisting(target)
  if (!matches(existing, lock.library)) {
    if (process.argv.includes('--verify')) throw new Error(`Missing or invalid ${lock.library.path}. Run pnpm native:setup.`)
    await mkdir(path.dirname(target), { recursive: true })
    const wheel = await downloadWheel()
    const files = unzipSync(wheel, { filter: ({ name }) => name === lock.library.entry })
    const library = files[lock.library.entry]
    if (!matches(library, lock.library)) throw new Error('The MediaPipe DLL failed SHA-256 verification.')
    await replaceFile(target, library)
    if (!matches(await readFile(target), lock.library)) throw new Error('Installed MediaPipe DLL failed verification.')
  }
  console.log(`Verified MediaPipe ${lock.version} Windows x64 native runtime.`)
}

try {
  await setup()
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
