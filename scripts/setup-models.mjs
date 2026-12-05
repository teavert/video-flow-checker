import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { unzipSync, zipSync } from 'fflate'

const root = fileURLToPath(new URL('../', import.meta.url))
const cache = path.join(root, '.models')
const publicModels = path.join(root, 'public/models')
const lock = JSON.parse(await readFile(path.join(root, 'models.lock.json'), 'utf8'))
const verifyOnly = process.argv.includes('--verify')

function verify(bytes, record) {
  const digest = createHash('sha256').update(bytes).digest('hex')
  if (bytes.length !== record.bytes || digest !== record.sha256) {
    throw new Error(`Checksum mismatch for ${record.path || record.file || record.name}. Expected ${record.sha256}, got ${digest}.`)
  }
  return bytes
}

async function readExisting(file) {
  try {
    return await readFile(file)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return null
  }
}

async function writeAsset(file, bytes) {
  await mkdir(path.dirname(file), { recursive: true })
  const temp = `${file}.${randomUUID()}.tmp`
  try {
    await writeFile(temp, bytes)
    await rename(temp, file)
  } finally {
    await rm(temp, { force: true })
  }
}

async function download(record) {
  const file = path.join(cache, record.file)
  const cached = await readExisting(file)
  if (cached) return verify(cached, record)
  console.log(`Downloading ${record.file}`)
  const res = await fetch(record.url, { signal: AbortSignal.timeout(120_000) })
  if (!res.ok) throw new Error(`Download failed for ${record.file} (HTTP ${res.status}).`)
  const bytes = verify(Buffer.from(await res.arrayBuffer()), record)
  await writeAsset(file, bytes)
  return bytes
}

function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${command} exited with status ${result.status}.`)
}

function selectPython() {
  const candidates = process.env.VIDEO_FLOW_PYTHON
    ? [[process.env.VIDEO_FLOW_PYTHON]]
    : [['python3.12'], ['python3'], ['python'], ['py', '-3.12']]
  for (const [command, ...args] of candidates) {
    const check = spawnSync(command, [...args, '-c', 'import sys; sys.exit(sys.version_info[:2] != (3, 12))'])
    if (check.status === 0) return [command, ...args]
  }
  throw new Error('Install Python 3.12 with venv, or set VIDEO_FLOW_PYTHON to its executable path, then rerun pnpm models:setup.')
}

async function exportGlasses() {
  await download(lock.sources.glasses)
  const envDir = path.join(cache, 'venv')
  const python = path.join(envDir, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
  const ready = spawnSync(python, ['--version'])
  if (ready.status !== 0) {
    const [command, ...args] = selectPython()
    run(command, [...args, '-m', 'venv', envDir])
  }
  run(python, ['-m', 'pip', 'install', '--disable-pip-version-check', '--timeout', '120', '--only-binary=:all:',
    '-r', path.join(root, 'scripts/export-requirements.txt')])
  run(python, [path.join(root, 'scripts/export-glasses.py'), cache])
  return readFile(path.join(cache, 'glasses.onnx'))
}

async function materialize(record) {
  if (record.packageFile) {
    const bytes = await readFile(path.join(root, 'node_modules', record.packageFile))
    // The pinned Emscripten loaders require this bridge inside ES module workers.
    if (record.name.startsWith('vision_') && record.name.endsWith('.js')) {
      return Buffer.concat([bytes, Buffer.from('\nglobalThis.ModuleFactory = ModuleFactory;\n')])
    }
    return bytes
  }
  if (record.name === 'landmarker-pose-v1') {
    const full = unzipSync(await download(lock.sources.landmarker))
    const entries = {}
    for (const part of record.entries) {
      entries[part.name] = [verify(full[part.name], part), { level: 0, mtime: new Date(1980, 0, 1) }]
    }
    return zipSync(entries)
  }
  if (record.name === 'glasses') {
    return await readExisting(path.join(cache, 'glasses.onnx')) ?? await exportGlasses()
  }
  throw new Error(`Unknown model asset ${record.name}.`)
}

try {
  for (const record of lock.assets) {
    const file = path.join(publicModels, record.path)
    const existing = await readExisting(file)
    if (existing) {
      verify(existing, record)
      continue
    }
    if (verifyOnly) throw new Error(`Missing ${record.path}. Run pnpm models:setup first.`)
    await writeAsset(file, verify(await materialize(record), record))
  }
  const licenses = await readdir(path.join(root, 'scripts/licenses'))
  for (const relative of ['THIRD_PARTY_NOTICES.md', ...licenses.map((file) => `licenses/${file}`)]) {
    const source = relative.startsWith('licenses/') ? path.join('scripts', relative) : relative
    const expected = await readFile(path.join(root, source))
    const target = path.join(publicModels, relative)
    if ((await readExisting(target))?.equals(expected)) continue
    if (verifyOnly) throw new Error(`Missing or outdated ${relative}. Run pnpm models:setup.`)
    await writeAsset(target, expected)
  }
  console.log(`Verified ${lock.assets.length} pinned browser model and runtime assets.`)
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
