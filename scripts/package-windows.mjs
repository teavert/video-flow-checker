// Packages the Windows queue as a zip that runs without pnpm or build tools.
// Run after `pnpm native:setup`, `pnpm models:setup` and `pnpm build`.
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildWorker } from '../local/build-worker.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
if (process.platform !== 'win32' || process.arch !== 'x64')
	throw new Error('Package the Windows queue on Windows x64.')
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const tag = process.env.GITHUB_REF_NAME
if (tag && tag !== 'v' + version) throw new Error(`Tag ${tag} does not match package version ${version}.`)
if (!process.version.startsWith('v24.')) throw new Error('Package with Node.js 24 so the bundled runtime matches.')

const name = `video-flow-checker-${version}-win-x64`
const out = join(root, 'release', name)
const zip = join(root, 'release', name + '.zip')
rmSync(out, { recursive: true, force: true })
rmSync(zip, { force: true })

const copy = (from, to = from, filter) =>
	cpSync(realpathSync(join(root, from)), join(out, to), { recursive: true, filter })

for (const file of [
	'dist/index.html',
	'.models/native/mediapipe.dll',
	'public/models/glasses/v1/glasses.onnx',
	'public/models/mediapipe/0.10.32/face-landmarker-v1/face_landmarker-pose-v1.task'
])
	if (!existsSync(join(root, file))) throw new Error(`Missing ${file}. Run the setup and build steps first.`)

copy('dist')
for (const file of ['server.mjs', 'api.mjs', 'queue.mjs', 'scheduler.mjs']) copy(join('local', file))
copy('src/shared-rules.mjs')
copy('.models/native/mediapipe.dll')
copy('public/models/glasses/v1/glasses.onnx')
copy('public/models/mediapipe/0.10.32/face-landmarker-v1/face_landmarker-pose-v1.task')
await buildWorker(join(out, 'local'), 'worker')

// Only the Windows x64 binaries of the two native packages, laid out flat for Node resolution.
const nm = (pkg) => join('node_modules', pkg)
const pnpmDir = (id, pkg) => join('node_modules/.pnpm', id, 'node_modules', pkg)
copy(pnpmDir('koffi@3.4.0', 'koffi'), nm('koffi'), (path) => !/[\\/]doc$/.test(path))
copy(pnpmDir('@koromix+koffi-win32-x64@3.4.0', '@koromix/koffi-win32-x64'), nm('@koromix/koffi-win32-x64'))
copy(pnpmDir('onnxruntime-common@1.23.2', 'onnxruntime-common'), nm('onnxruntime-common'))
copy(pnpmDir('onnxruntime-node@1.23.2', 'onnxruntime-node'), nm('onnxruntime-node'), (path) => {
	const bin = path.match(/[\\/]bin[\\/]napi-v6[\\/](.*)$/)
	// The CPU provider needs only these two; DirectML is not used.
	if (bin) return /^(win32([\\/]x64([\\/](onnxruntime\.dll|onnxruntime_binding\.node))?)?)?$/.test(bin[1])
	return !/[\\/](script|lib)([\\/]|$)/.test(path)
})

cpSync(process.execPath, join(out, 'node.exe'))
mkdirSync(join(out, 'licenses'))
cpSync(join(root, 'scripts/licenses'), join(out, 'licenses'), { recursive: true })
cpSync(join(dirname(process.execPath), 'LICENSE'), join(out, 'licenses/Node.js-LICENSE.txt'))
cpSync(realpathSync(join(root, nm('koffi'), 'LICENSE.txt')), join(out, 'licenses/Koffi-LICENSE.txt'))
cpSync(join(root, 'THIRD_PARTY_NOTICES.md'), join(out, 'THIRD_PARTY_NOTICES.md'))

writeFileSync(
	join(out, 'Start Video Flow Checker.cmd'),
	[
		'@echo off',
		'cd /d "%~dp0"',
		'"%~dp0node.exe" local\\server.mjs',
		'echo.',
		'echo The queue has stopped. Press any key to close this window.',
		'pause >nul',
		''
	].join('\r\n')
)
writeFileSync(
	join(out, 'README.txt'),
	[
		`Video Flow Checker ${version} - Windows queue`,
		'',
		'1. Install a Windows build of FFmpeg that includes ffmpeg and ffprobe, and add its bin folder to PATH.',
		'   https://ffmpeg.org/download.html',
		'2. Double-click "Start Video Flow Checker.cmd".',
		'3. Open http://127.0.0.1:5173/ in your browser. Keep the window open while videos are checked.',
		'',
		'The queue keeps its data in %LOCALAPPDATA%\\VideoFlowChecker. Set VIDEO_FLOW_DATA_DIR,',
		'VIDEO_FLOW_PORT or VIDEO_FLOW_WORKERS (1-4) before starting to change the folder, port or parallel checks.',
		'Node.js is included. Third-party terms are in THIRD_PARTY_NOTICES.md and licenses\\.',
		''
	].join('\r\n')
)

// Windows bsdtar writes zip archives; GNU tar from Git does not.
execFileSync(join(process.env.SystemRoot, 'System32/tar.exe'), ['-a', '-c', '-f', zip, '-C', join(root, 'release'), name], { stdio: 'inherit' })
console.log(zip)
