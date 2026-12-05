"""Convert the locked checkpoint and check ONNX output against the original model."""
import hashlib
import json
from pathlib import Path
import sys

import numpy as np
import onnxruntime as ort
import torch
from torchvision.models import shufflenet_v2_x1_0

cache = Path(sys.argv[1])
lock = json.loads((Path(__file__).resolve().parents[1] / "models.lock.json").read_text())
source = lock["sources"]["glasses"]
checkpoint = cache / source["file"]
if hashlib.sha256(checkpoint.read_bytes()).hexdigest() != source["sha256"]:
    raise ValueError("Upstream glasses checkpoint checksum mismatch")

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
output.replace(cache / "glasses.onnx")
