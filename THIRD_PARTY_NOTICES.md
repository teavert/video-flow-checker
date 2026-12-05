# Third-party notices

The model manifest records byte sizes and SHA-256 digests for each input and browser asset. The source checkout includes the converted glasses classifier. Setup downloads the original MediaPipe bundle and prepares the files used by the browser.

| Component | Source and terms |
| --- | --- |
| MediaPipe Tasks Vision 0.10.32 and Face Landmarker float16 v1 | Google, Apache License 2.0. The pose bundle keeps the original face detector, landmark detector and geometry metadata. The two JavaScript WASM loaders have an added line exposing the module factory to web workers. [MediaPipe](https://github.com/google-ai-edge/mediapipe/tree/v0.10.32) · [Model card, license and input checksum](https://huggingface.co/litert-community/MediaPipe-FaceLandmarker) |
| Glasses classifier | Mantas Birškus, glasses-detector v1.0.0, `anyglasses` medium. The upstream repository supplies an MIT license and publishes the checkpoint as a release asset. This repository distributes the checkpoint converted to ONNX opset 17 using the included ShuffleNet V2 exporter. Dataset sources and their terms are documented by the author. [Release](https://github.com/mantasu/glasses-detector/releases/tag/v1.0.0) · [Repository license](https://github.com/mantasu/glasses-detector/blob/v1.0.0/LICENSE) · [Training datasets](https://github.com/mantasu/glasses-detector#data) |
| ONNX Runtime Web 1.23.2 | Microsoft Corporation, MIT. Its bundled third-party components have additional notices. [Package](https://www.npmjs.com/package/onnxruntime-web/v/1.23.2) |
| Inter | The Inter Project Authors, SIL Open Font License 1.1. The browser loads the font from the app's static files. [Inter](https://rsms.me/inter/) |
| Svelte | Svelte contributors, MIT. [Svelte](https://github.com/sveltejs/svelte) |

License texts and the ONNX Runtime third-party notices are in `scripts/licenses/` in the repository. A prepared site includes copies in `models/licenses/` alongside this notice.
