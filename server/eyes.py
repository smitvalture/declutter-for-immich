"""Counts faces with both eyes closed, for the burst pick. Started by server/eyes.ts.

One JSON line in: {"image": <base64 JPEG>, "faces": [{"x1","y1","x2","y2","w","h"}]} (Immich's boxes;
w/h are the image size the box refers to). One line out: {"closed": n}, or {"error": text}.
`--check` loads the model, prints ok and exits.
"""
import base64, io, json, os, sys

# Replies own the real stdout; anything a library prints goes to stderr instead.
out = os.fdopen(os.dup(1), 'w')
os.dup2(2, 1)

import numpy as np
import mediapipe as mp
from PIL import Image
from mediapipe.tasks.python import vision, BaseOptions

MODEL = os.environ.get('EYES_MODEL', '/opt/eyes/face_landmarker.task')
det = vision.FaceLandmarker.create_from_options(vision.FaceLandmarkerOptions(
    base_options=BaseOptions(model_asset_path=MODEL), output_face_blendshapes=True, num_faces=1))


def closed(img, f):
    """Crop, pad and upscale exactly as the spike (validated on 662 faces); unreadable faces count as open."""
    W, H = img.size
    sx, sy = W / f['w'], H / f['h']
    x1, y1, x2, y2 = f['x1'] * sx, f['y1'] * sy, f['x2'] * sx, f['y2'] * sy
    pad = max(x2 - x1, y2 - y1) * 0.4
    crop = img.crop((max(0, int(x1 - pad)), max(0, int(y1 - pad)), min(W, int(x2 + pad)), min(H, int(y2 + pad))))
    if min(crop.size) < 2:
        return False
    if min(crop.size) < 256:
        k = 256 / min(crop.size)
        crop = crop.resize((int(crop.width * k), int(crop.height * k)))
    r = det.detect(mp.Image(image_format=mp.ImageFormat.SRGB, data=np.asarray(crop)))
    if not r.face_blendshapes:
        return False
    s = {c.category_name: c.score for c in r.face_blendshapes[0]}
    return min(s['eyeBlinkLeft'], s['eyeBlinkRight']) >= 0.5


def reply(obj):
    out.write(json.dumps(obj) + '\n')
    out.flush()


if '--check' in sys.argv:
    out.write('ok\n')
    out.flush()
    sys.exit(0)

for line in sys.stdin:
    try:
        req = json.loads(line)
        img = Image.open(io.BytesIO(base64.b64decode(req['image']))).convert('RGB')
        reply({'closed': sum(closed(img, f) for f in req['faces'])})
    except Exception as e:  # a bad request; stay up for the next one
        reply({'error': str(e)})
