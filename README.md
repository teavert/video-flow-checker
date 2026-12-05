# Video Flow Checker

Check a batch of saved videos against a five-step capture guide and export the results as a CSV. Your browser analyzes each recording on your device. The batch stays in memory until you clear it or close the page.

[Open Video Flow Checker](https://teavert.github.io/video-flow-checker/)

## Run locally

Install Node.js 24 or later and pnpm 12.10.1. From the project directory, run the following commands.

```sh
pnpm install --frozen-lockfile
pnpm models:setup
pnpm dev
```

Open the local URL printed in the terminal in a current desktop browser. The first setup downloads Google's 3.8 MB Face Landmarker bundle and prepares the browser assets. The glasses classifier ships with the repository.

Once setup finishes, you can run the app with the network disconnected. Files, models, the font, and the analysis worker are all served locally. A prepared copy of `dist/` can also be served with any static HTTP server.

## Check a batch

1. Drop MP4 or WebM recordings into the import area, or choose them with the file picker. A batch holds up to 100 files. Each video must be playable by your browser, up to 32 MiB, and at most three minutes long.
2. Start the check. The browser processes one file at a time. You can stop the batch and resume the remaining files.
3. Expand a result to see the recorded poses, quality counts, and reported issues. Download the CSV to keep the report after closing the page.

A recording **meets the guide** when it completes center → left → right → left → center in order and at least 90% of its sampled frames meet the picture-quality criteria. Center holds last 1.5 seconds and turns last 0.5 seconds. Pose checks require one visible, eye-level face and account for framing, glasses, and image quality. The result describes the recorded capture sequence. Identity verification and liveness require separate evidence.

## Build and publish

```sh
pnpm check
pnpm test
pnpm build
pnpm preview
```

The build verifies the model and runtime checksums before generating `dist/`. With this project in a GitHub repository, select **Settings → Pages → Build and deployment → Source → GitHub Actions**. A push to `main` or a manual run of **Deploy to GitHub Pages** builds and publishes the static app. A visitor's chosen videos and report stay in their browser. [GitHub Pages configuration](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)

## Model assets

`models.lock.json` pins the two original model sources and all eight browser files. Setup verifies and copies `models/glasses.onnx`, prepares the pose model from Google's bundle, and reuses verified local assets. The production site needs only the files under `dist/`.

For an offline integrity check, run `node scripts/setup-models.mjs --verify`. If a checksum fails, remove the affected generated asset or cached source named by the error, then rerun setup. Model provenance, license texts, and transformations are documented in [the third-party notices](THIRD_PARTY_NOTICES.md).

To inspect the original glasses conversion, activate a separate Python 3.12 environment and run the following commands. The optional exporter downloads the pinned upstream checkpoint, checks a test input against PyTorch, and writes a new ONNX file into `.models/export/`. Serialized hashes can vary between environments even when numerical parity passes. The app always uses the checked-in ONNX identified in the manifest.

```sh
python -m pip install --only-binary=:all: -r scripts/export-requirements.txt
python scripts/export-glasses.py .models/export
```
