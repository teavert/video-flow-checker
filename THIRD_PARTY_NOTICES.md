# Third-party notices

The model manifest records byte sizes and SHA-256 digests for each input and browser asset. The source checkout includes the converted glasses classifier. Setup downloads the original MediaPipe bundle and prepares the files used by the browser.

| Component | Source and terms |
| --- | --- |
| MediaPipe Tasks Vision 0.10.32 and Face Landmarker float16 v1 | Google, Apache License 2.0. The pose bundle keeps the original face detector, landmark detector and geometry metadata. The two JavaScript WASM loaders have an added line exposing the module factory to web workers. [MediaPipe](https://github.com/google-ai-edge/mediapipe/tree/v0.10.32) · [Model card, license and input checksum](https://huggingface.co/litert-community/MediaPipe-FaceLandmarker) |
| Glasses classifier | Mantas Birškus, glasses-detector v1.0.0, `anyglasses` medium. The upstream repository supplies an MIT license and publishes the checkpoint as a release asset. This repository distributes the checkpoint converted to ONNX opset 17 using the included ShuffleNet V2 exporter. Dataset sources and their terms are documented by the author. [Release](https://github.com/mantasu/glasses-detector/releases/tag/v1.0.0) · [Repository license](https://github.com/mantasu/glasses-detector/blob/v1.0.0/LICENSE) · [Training datasets](https://github.com/mantasu/glasses-detector#data) |
| ONNX Runtime Web 1.23.2 | Microsoft Corporation, MIT. Its bundled third-party components have additional notices. [Package](https://www.npmjs.com/package/onnxruntime-web/v/1.23.2) |
| Inter | The Inter Project Authors, SIL Open Font License 1.1. The browser loads the font from the app's static files. [Inter](https://rsms.me/inter/) |
| Svelte | Svelte contributors, MIT. [Svelte](https://github.com/sveltejs/svelte) |

The local Windows queue uses the unmodified MediaPipe C API DLL from Google's official 0.10.32 Windows x64 wheel, licensed under Apache 2.0. `native.lock.json` identifies the distribution and extracted binary by SHA-256. The wheel contains the same license text included here for MediaPipe. [MediaPipe wheel distribution](https://pypi.org/project/mediapipe/0.10.32/#files)

The Node service uses Koffi 3.4.0 and ONNX Runtime Node 1.23.2, both distributed under the MIT license. FFmpeg and ffprobe come from the user's operating-system installation. Its distribution supplies the terms for that build. [Koffi](https://github.com/Koromix/koffi) · [ONNX Runtime Node](https://www.npmjs.com/package/onnxruntime-node/v/1.23.2) · [FFmpeg licensing](https://ffmpeg.org/legal.html)

The Windows release zip also bundles the Node.js 24 runtime (OpenJS Foundation and contributors, MIT, with notices for its bundled components) and the Windows x64 CPU binaries of ONNX Runtime Node. Their license texts are in the zip's `licenses/` folder with Koffi's. [Node.js license](https://github.com/nodejs/node/blob/main/LICENSE)

License texts and the ONNX Runtime third-party notices are in `scripts/licenses/` in the repository. A prepared site includes copies in `models/licenses/` alongside this notice.
