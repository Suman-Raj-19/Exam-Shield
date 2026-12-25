/*
 * Exam-Shield AI Webcam & Audio Proctoring Engine
 * Runs 100% locally in the browser (zero API cost, privacy-first).
 * Features:
 *   1. Native FaceDetector API when available (Chrome/Edge) for bounding-box face count
 *   2. Lightweight Canvas fallback (Safari/Firefox) using luminance + skin-tone blob clusters
 *   3. Detects: NO_FACE (away from seat), MULTIPLE_FACES (extra person), CAMERA_COVERED (pitch dark)
 *   4. Optional Microphone loudness monitor (Web Audio API) for background talking
 *   5. Compressed JPEG snapshot capture attached directly to violation audit logs
 */
class AIProctorMonitor {
  constructor(options = {}) {
    this.videoEl = options.videoEl || null;
    this.onStatus = options.onStatus || (() => {});
    this.onAnomaly = options.onAnomaly || (() => {});

    this.running = false;
    this.intervalHandle = null;
    this.audioHandle = null;
    this.audioCtx = null;
    this.micStream = null;
    this.detector = null;
    this.canvas = document.createElement("canvas");
    this.ctx = this.canvas.getContext("2d", { willReadFrequently: true });

    this.noFaceStreak = 0;
    this.multiFaceStreak = 0;
    this.darkStreak = 0;
    this.noiseStreak = 0;
    this.lastEventAt = {};
  }

  async start(videoEl, { enableAudio = false } = {}) {
    this.videoEl = videoEl || this.videoEl;
    if (!this.videoEl) return;

    this.running = true;
    this.noFaceStreak = 0;
    this.multiFaceStreak = 0;
    this.darkStreak = 0;
    this.noiseStreak = 0;

    if ("FaceDetector" in window) {
      try {
        this.detector = new window.FaceDetector({ fastMode: true, maxDetectedFaces: 5 });
      } catch {
        this.detector = null;
      }
    }

    // Run lightweight vision check every 1.6s
    this.intervalHandle = setInterval(() => this._inspectFrame(), 1600);
    setTimeout(() => this._inspectFrame(), 700);

    if (enableAudio) {
      await this.startAudioMonitor();
    }
  }

  async startAudioMonitor() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return { ok: false };
    try {
      this.micStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.audioCtx = new AudioCtx();
      const source = this.audioCtx.createMediaStreamSource(this.micStream);
      const analyser = this.audioCtx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);

      this.audioHandle = setInterval(() => {
        if (!this.running) return;
        analyser.getByteFrequencyData(data);
        const avg = data.reduce((s, v) => s + v, 0) / data.length;
        if (avg > 48) {
          this.noiseStreak += 1;
          if (this.noiseStreak >= 3) {
            this.noiseStreak = 0;
            this._emitAnomaly("AUDIO_NOISE_DETECTED", "Loud background speech/noise detected by mic proctor.", "warning", 5);
          }
        } else {
          this.noiseStreak = Math.max(0, this.noiseStreak - 1);
        }
      }, 900);
      return { ok: true };
    } catch {
      return { ok: false };
    }
  }

  stop() {
    this.running = false;
    clearInterval(this.intervalHandle);
    clearInterval(this.audioHandle);
    if (this.micStream) {
      this.micStream.getTracks().forEach((t) => t.stop());
      this.micStream = null;
    }
    if (this.audioCtx) {
      this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
  }

  captureSnapshot() {
    try {
      const v = this.videoEl;
      if (!v || !v.videoWidth || !v.videoHeight) return null;
      const w = 240;
      const h = Math.round((v.videoHeight / v.videoWidth) * w) || 135;
      const snapCanvas = document.createElement("canvas");
      snapCanvas.width = w;
      snapCanvas.height = h;
      const sctx = snapCanvas.getContext("2d");
      sctx.save();
      sctx.scale(-1, 1);
      sctx.drawImage(v, -w, 0, w, h);
      sctx.restore();
      return snapCanvas.toDataURL("image/jpeg", 0.58);
    } catch {
      return null;
    }
  }

  _canFire(type, cooldownMs = 12000) {
    const now = Date.now();
    if (this.lastEventAt[type] && now - this.lastEventAt[type] < cooldownMs) return false;
    this.lastEventAt[type] = now;
    return true;
  }

  _emitAnomaly(type, message, severity = "warning", penalty = 8) {
    const snapshot = this.captureSnapshot();
    this.onAnomaly({
      type,
      message,
      severity,
      penalty,
      snapshot,
      timestamp: new Date().toISOString()
    });
  }

  async _inspectFrame() {
    if (!this.running || !this.videoEl) return;
    const v = this.videoEl;
    if (v.readyState < 2 || !v.videoWidth) return;

    const w = 160;
    const h = 120;
    this.canvas.width = w;
    this.canvas.height = h;
    this.ctx.drawImage(v, 0, 0, w, h);
    const frame = this.ctx.getImageData(0, 0, w, h).data;

    // 1. Check darkness / covered camera
    let totalLum = 0;
    const step = 4 * 4;
    let count = 0;
    for (let i = 0; i < frame.length; i += step) {
      totalLum += 0.299 * frame[i] + 0.587 * frame[i + 1] + 0.114 * frame[i + 2];
      count++;
    }
    const avgLum = totalLum / Math.max(1, count);

    if (avgLum < 16) {
      this.darkStreak += 1;
      this.onStatus({ level: "warn", label: "🌑 Camera Dark", faces: 0 });
      if (this.darkStreak >= 3 && this._canFire("CAMERA_COVERED", 14000)) {
        this.darkStreak = 0;
        this._emitAnomaly("CAMERA_COVERED", "Camera lens appears covered or room is too dark.", "warning", 8);
      }
      return;
    }
    this.darkStreak = 0;

    // 2. Native FaceDetector (highest accuracy on Chromium)
    let faceCount = null;
    let engine = "AI";
    if (this.detector) {
      try {
        const faces = await this.detector.detect(v);
        faceCount = faces.length;
        engine = "FaceDetector";
      } catch {
        faceCount = null;
      }
    }

    // 3. Lightweight local fallback (works in Safari / Firefox)
    if (faceCount === null) {
      engine = "Vision";
      faceCount = this._estimateFacesFallback(frame, w, h);
    }

    if (faceCount === 0) {
      this.multiFaceStreak = 0;
      this.noFaceStreak += 1;
      this.onStatus({ level: "warn", label: `⚠️ No Face (${engine})`, faces: 0 });
      if (this.noFaceStreak >= 4 && this._canFire("NO_FACE_DETECTED", 15000)) {
        this.noFaceStreak = 0;
        this._emitAnomaly("NO_FACE_DETECTED", "Candidate face not visible in webcam frame.", "warning", 8);
      }
    } else if (faceCount >= 2) {
      this.noFaceStreak = 0;
      this.multiFaceStreak += 1;
      this.onStatus({ level: "danger", label: `🚨 ${faceCount} Faces!`, faces: faceCount });
      if (this.multiFaceStreak >= 2 && this._canFire("MULTIPLE_FACES", 14000)) {
        this.multiFaceStreak = 0;
        this._emitAnomaly(
          "MULTIPLE_FACES",
          `AI Proctor detected ${faceCount} people in front of the camera.`,
          "strike",
          15
        );
      }
    } else {
      this.noFaceStreak = 0;
      this.multiFaceStreak = 0;
      this.onStatus({ level: "ok", label: `✅ 1 Face OK`, faces: 1 });
    }
  }

  _estimateFacesFallback(rgba, w, h) {
    // Divide frame into a 4x3 grid and identify skin-tone dense clusters (YCbCr range)
    const cols = 4;
    const rows = 3;
    const cellW = Math.floor(w / cols);
    const cellH = Math.floor(h / rows);
    const grid = Array.from({ length: rows }, () => Array(cols).fill(0));
    let totalSkin = 0;

    for (let y = 0; y < h; y += 2) {
      for (let x = 0; x < w; x += 2) {
        const idx = (y * w + x) * 4;
        const r = rgba[idx];
        const g = rgba[idx + 1];
        const b = rgba[idx + 2];
        const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
        const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
        if (cb >= 77 && cb <= 127 && cr >= 133 && cr <= 173 && r > 45 && g > 28 && b > 18) {
          const cx = Math.min(cols - 1, Math.floor(x / cellW));
          const cy = Math.min(rows - 1, Math.floor(y / cellH));
          grid[cy][cx] += 1;
          totalSkin += 1;
        }
      }
    }

    if (totalSkin < 18) return 0;

    // Count separated active regions (left/right horizontal peaks -> conservative multi-face check)
    const visited = Array.from({ length: rows }, () => Array(cols).fill(false));
    const threshold = Math.max(10, Math.round((cellW * cellH) / 4 * 0.16));
    let regions = 0;

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (visited[r][c] || grid[r][c] < threshold) continue;
        regions += 1;
        const stack = [[r, c]];
        visited[r][c] = true;
        while (stack.length) {
          const [cr, cc] = stack.pop();
          for (const [dr, dc] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const nr = cr + dr;
            const nc = cc + dc;
            if (nr >= 0 && nr < rows && nc >= 0 && nc < cols && !visited[nr][nc] && grid[nr][nc] >= threshold) {
              visited[nr][nc] = true;
              stack.push([nr, nc]);
            }
          }
        }
      }
    }
    return regions >= 2 ? 2 : 1;
  }
}

window.AIProctorMonitor = AIProctorMonitor;
