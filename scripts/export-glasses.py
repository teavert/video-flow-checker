"""Convert the locked checkpoint and check ONNX output against the original model."""
import hashlib
import json
from pathlib import Path
import sys
from urllib.request import urlopen

import numpy as np
import onnxruntime as ort
import torch
from torchvision.models import shufflenet_v2_x1_0

cache = Path(sys.argv[1])
cache.mkdir(parents=True, exist_ok=True)
lock = json.loads((Path(__file__).resolve().parents[1] / "models.lock.json").read_text())
source = lock["sources"]["glasses"]
checkpoint = cache / source["file"]
if checkpoint.exists():
    source_bytes = checkpoint.read_bytes()
else:
    with urlopen(source["url"], timeout=120) as response:
        source_bytes = response.read()
if len(source_bytes) != source["bytes"] or hashlib.sha256(source_bytes).hexdigest() != source["sha256"]:
    raise ValueError("Upstream glasses checkpoint checksum mismatch")
if not checkpoint.exists():
    checkpoint.write_bytes(source_bytes)

torch.manual_seed(0)
model = shufflenet_v2_x1_0(weights=None)
model.fc = torch.nn.Linear(1024, 1)
model.load_state_dict(torch.load(checkpoint, map_location="cpu", weights_only=True))
model.eval()
sample = torch.randn(1, 3, 256, 256)
output = cache / "glasses.tmp.onnx"
torch.onnx.export(
    model, sample, str(output), input_names=["image"], output_names=["logit"],
    opset_version=17, dynamo=False,
)
session = ort.InferenceSession(str(output), providers=["CPUExecutionProvider"])
with torch.no_grad():
    expected = model(sample).numpy()
actual = session.run(None, {"image": sample.numpy()})[0]
np.testing.assert_allclose(actual, expected, rtol=1e-4, atol=1e-4)
print(f"Glasses export parity error: {np.max(np.abs(expected - actual)):.3g}")
print(f"Exported ONNX SHA-256: {hashlib.sha256(output.read_bytes()).hexdigest()}")
output.replace(cache / "glasses.onnx")
