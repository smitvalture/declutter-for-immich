# syntax=docker/dockerfile:1
FROM node:26-slim
WORKDIR /app
# The eye check for bursts (server/eyes.py): Python, MediaPipe and its face model, before the npm layers so they cache.
# MediaPipe's library links EGL and GLES for its GPU path, but we run on CPU and never call them: libegl1's files are
# unpacked without its Mesa dependency (~270 MB of software GPU). MediaPipe also pulls in OpenCV's desktop build, which
# needs X11 libraries; the headless build is the same cv2 without them.
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-venv libgles2 \
  && cd /tmp && apt-get download libegl1 && dpkg-deb -x libegl1_*.deb / && rm libegl1_*.deb && cd / \
  && rm -rf /var/lib/apt/lists/* \
  && python3 -m venv /opt/eyes/venv && /opt/eyes/venv/bin/pip install --no-cache-dir mediapipe==1.3.0 \
  && /opt/eyes/venv/bin/pip uninstall -y opencv-contrib-python \
  && /opt/eyes/venv/bin/pip install --no-cache-dir opencv-python-headless==5.1.0.95
ADD --checksum=sha256:64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff \
  https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/latest/face_landmarker.task /opt/eyes/face_landmarker.task
RUN chmod 644 /opt/eyes/face_landmarker.task
ENV EYES_PYTHON=/opt/eyes/venv/bin/python EYES_MODEL=/opt/eyes/face_landmarker.task
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev
ENV NODE_ENV=production
EXPOSE 4747
RUN mkdir -p /data && chown node:node /data
USER node
CMD ["node", "server/main.ts"]
