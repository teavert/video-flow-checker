# Video Flow Checker

Check a batch of saved videos against a five-step capture guide and export the results as a CSV. Your browser analyzes each recording on your device. The batch stays in memory until you clear it or close the page.

[Open Video Flow Checker](https://teavert.github.io/video-flow-checker/)

## Run locally

Install Node.js 24 or later, pnpm 12.10.1, and Python 3.12 with `venv`. From the project directory, run the following commands.

```sh
pnpm install --frozen-lockfile
pnpm models:setup
pnpm dev
```

Open the local URL printed in the terminal in a current desktop browser. The first setup downloads the two model sources and installs CPU-only conversion tools in `.models/venv`. Allow several minutes for setup. If Python 3.12 has a custom installation path, set `VIDEO_FLOW_PYTHON` to its executable before running setup.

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

`models.lock.json` pins both source downloads and the eight generated or copied browser files. `pnpm models:setup` reuses verified local assets. The production site needs only the files under `dist/`. The Python environment and original checkpoints stay in the ignored `.models/` directory.

For an offline integrity check, run `node scripts/setup-models.mjs --verify`. If a checksum fails, remove the affected generated asset or cached source named by the error, then rerun setup. Model provenance, license texts, and transformations are documented in [the third-party notices](THIRD_PARTY_NOTICES.md).
