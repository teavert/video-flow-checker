# Video Flow Checker

Check saved MP4 or WebM recordings against a five-step capture guide and export the results as CSV. The Windows desktop queue keeps working after you close its browser tab. The GitHub Pages edition runs entirely in your browser.

[Open Video Flow Checker](https://teavert.github.io/video-flow-checker/)

## Download the Windows desktop queue

Download `video-flow-checker-<version>-win-x64.zip` from the [latest release](https://github.com/teavert/video-flow-checker/releases/latest) and extract it. Node.js and the analysis models are included. Install a Windows build of FFmpeg that includes `ffmpeg` and `ffprobe`, add its `bin` directory to your PATH, then double-click **Start Video Flow Checker.cmd** and open [the local queue](http://127.0.0.1:5173/). The queue works as described below.

To publish a release, set the version in `package.json`, then push a matching tag such as `v1.0.0`. The **Release Windows queue** workflow tests, packages and attaches the zip. To build the zip yourself on Windows x64 with Node.js 24, run `pnpm native:setup`, `pnpm models:setup` and `pnpm build`, then `node scripts/package-windows.mjs`.

## Run the Windows desktop queue from source

Use Windows x64, x64 Node.js 24 or later, and pnpm 12.10.1. Install a Windows build of FFmpeg that includes both `ffmpeg` and `ffprobe` and add its `bin` directory to your PATH. Open a new PowerShell window in the project directory. [Node.js downloads](https://nodejs.org/en/download/) · [FFmpeg Windows builds](https://ffmpeg.org/download.html)

```powershell
ffmpeg -version
ffprobe -version
pnpm install --frozen-lockfile
pnpm local
```

Open [the local queue](http://127.0.0.1:5173/) or the address printed by the launcher. First launch prepares the pinned Windows analysis runtime and browser models, then builds the app. Subsequent launches reuse the verified assets. Keep the terminal running while processing. Closing it stops the service. Running `pnpm local` again reopens the saved queue.

1. Drop files or choose them with the file picker. You can keep adding recordings across batches. Each recording must be an MP4 or WebM video, up to 256 MiB and at most three minutes long. The native decoder accepts up to 37,748,736 pixels per frame (for example, 6,144 × 6,144).
2. Let the browser finish transferring the files to the local service. If you refresh or close the tab during an import, reopen the queue, select **Resume imports**, and choose the original files. The service checks the saved portion of each interrupted file before continuing. Fully transferred files stay available to the queue.
3. Select **Start queue**. The service decodes videos with FFmpeg and runs MediaPipe and the glasses classifier on the local CPU. Pausing lets checks already in progress finish. Service restarts recover unfinished work from the saved queue.
4. Download the CSV to keep a report. The service deletes its working copy of each video after it saves a result or terminal error. Results remain available until you clear the batch. Your original files remain in their original directories.

The queue stores its database and pending files in `%LOCALAPPDATA%\VideoFlowChecker`. To choose a drive with more space, set `$env:VIDEO_FLOW_DATA_DIR = 'D:\VideoFlowChecker'` before launching. Each data directory has its own queue. `VIDEO_FLOW_PORT` changes the loopback port and `VIDEO_FLOW_WORKERS` selects one to four parallel analysis workers.

To release disk space for unfinished transfers or clear saved reports, pause the queue, let active checks and transfers finish, and select **Clear batch**. Export the CSV first if you need the results.

## Use the browser edition

Open the GitHub Pages link above in a current desktop browser. Choose playable MP4 or WebM files, start the check, and export the CSV before closing the page. The tab processes recordings sequentially and holds results in memory. To run this edition locally after installing the pnpm dependencies, use the following commands.

```sh
pnpm models:setup
pnpm dev
```

Once the local setup finishes, files, models, fonts, and the analysis worker can all be accessed with the network disconnected.

## Reading a result

A recording **meets the guide** when it completes center → left → right → left → center in order and at least 90% of its sampled frames meet the picture-quality criteria. Center holds last 1.5 seconds and turns last 0.5 seconds. Pose checks require one visible, eye-level face and account for framing, glasses, and image quality. The result describes the recorded capture sequence. Identity verification and liveness require separate evidence.

## Build and publish

```sh
pnpm check
pnpm test
pnpm build
pnpm preview
```

The browser build verifies the model and runtime checksums before generating `dist/`. With this project in a GitHub repository, select **Settings → Pages → Build and deployment → Source → GitHub Actions**. A push to `main` or a manual run of **Deploy to GitHub Pages** builds and publishes the static browser edition. A visitor's chosen videos and report stay in their browser. [GitHub Pages configuration](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)

## Model assets

`models.lock.json` pins the two original model sources and all eight browser files. Setup verifies and copies `models/glasses.onnx`, prepares the pose model from Google's bundle, and reuses verified local assets. The production site needs only the files under `dist/`.

For an offline integrity check, run `node scripts/setup-models.mjs --verify`. If a checksum fails, remove the affected generated asset or cached source named by the error, then rerun setup. Model provenance, license texts, and transformations are documented in [the third-party notices](THIRD_PARTY_NOTICES.md).

For the Windows queue, `pnpm native:setup` verifies the official MediaPipe 0.10.32 wheel, then extracts and verifies its C API DLL in `.models/native/`. Both digests are pinned in `native.lock.json`. Use `node scripts/setup-native.mjs --verify` to check the installed DLL offline. The native queue requires the platform-specific optional dependencies from `pnpm install`.

To inspect the original glasses conversion, activate a separate Python 3.12 environment and run the following commands. The optional exporter downloads the pinned upstream checkpoint, checks a test input against PyTorch, and writes a new ONNX file into `.models/export/`. Serialized hashes can vary between environments even when numerical parity passes. The app always uses the checked-in ONNX identified in the manifest.

```sh
python -m pip install --only-binary=:all: -r scripts/export-requirements.txt
python scripts/export-glasses.py .models/export
```
