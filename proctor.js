/*
 * ExamGuard Anti-Cheat & Proctoring Engine
 * Implements browser-level copy/paste blocking, shortcut lock,
 * fullscreen enforcement, tab-switch / focus-loss detection,
 * PrintScreen shield, dynamic watermark, and optional webcam stream.
 */
class ProctorEngine {
  constructor(options = {}) {
    this.maxStrikes = options.maxStrikes || 3;
    this.onViolation = options.onViolation || (() => {});
    this.onWarning = options.onWarning || (() => {});
    this.onAutoSubmit = options.onAutoSubmit || (() => {});
    this.onPause = options.onPause || (() => {});
    this.captureSnapshot = options.captureSnapshot || (() => null);

    this.active = false;
    this.strikes = 0;
    this.incidents = [];
    this.lastBlurAt = 0;
    this.lastShortcutAt = 0;
    this.mediaStream = null;
    this.startedInFullscreen = false;

    this._bindHandlers();
  }

  _bindHandlers() {
    this._onCopy = (e) => {
      if (!this.active) return;
      e.preventDefault();
      this._recordMinor("COPY_BLOCKED", "Copy attempt blocked (Ctrl/Cmd+C or menu).");
    };

    this._onCut = (e) => {
      if (!this.active) return;
      e.preventDefault();
      this._recordMinor("CUT_BLOCKED", "Cut attempt blocked.");
    };

    this._onPaste = (e) => {
      if (!this.active) return;
      e.preventDefault();
      this._recordStrike("PASTE_BLOCKED", "Paste attempt blocked! Answers must be typed manually.", 10, false);
    };

    this._onBeforeInput = (e) => {
      if (!this.active) return;
      const blockedTypes = ["insertFromPaste", "insertFromDrop", "insertFromYank", "insertFromPasteAsQuotation"];
      if (blockedTypes.includes(e.inputType)) {
        e.preventDefault();
        this._recordStrike("PASTE_INPUT_BLOCKED", `Blocked input event: ${e.inputType}`, 10, false);
      }
    };

    this._onContextMenu = (e) => {
      if (!this.active) return;
      e.preventDefault();
      this._recordMinor("RIGHT_CLICK_BLOCKED", "Right-click context menu is disabled during the exam.");
    };

    this._onDragStart = (e) => {
      if (!this.active) return;
      e.preventDefault();
    };

    this._onDrop = (e) => {
      if (!this.active) return;
      e.preventDefault();
      this._recordMinor("DROP_BLOCKED", "Drag-and-drop text insertion blocked.");
    };

    this._onSelectStart = (e) => {
      if (!this.active) return;
      const tag = (e.target && e.target.tagName) || "";
      if (tag === "TEXTAREA" || tag === "INPUT") return;
      e.preventDefault();
    };

    this._onKeyDown = (e) => {
      if (!this.active) return;
      const key = (e.key || "").toLowerCase();
      const ctrl = e.ctrlKey || e.metaKey;

      // PrintScreen detection
      if (e.key === "PrintScreen" || key === "printscreen") {
        e.preventDefault();
        this._recordStrike("SCREENSHOT_ATTEMPT", "PrintScreen / screenshot key detected.", 15, true);
        return;
      }

      // Mac screenshot shortcuts (Cmd+Shift+3/4/5)
      if (e.metaKey && e.shiftKey && ["3", "4", "5"].includes(key)) {
        e.preventDefault();
        this._recordStrike("SCREENSHOT_SHORTCUT", "Screen capture shortcut detected.", 15, true);
        return;
      }

      // F12 DevTools
      if (e.key === "F12") {
        e.preventDefault();
        this._recordStrike("DEVTOOLS_ATTEMPT", "Developer tools key (F12) blocked.", 12, false);
        return;
      }

      // DevTools combos Ctrl/Cmd + Shift + I/J/C/K
      if (ctrl && e.shiftKey && ["i", "j", "c", "k"].includes(key)) {
        e.preventDefault();
        this._recordStrike("DEVTOOLS_SHORTCUT", `Blocked DevTools shortcut (${key.toUpperCase()}).`, 12, false);
        return;
      }

      // Clipboard & page save/print/source shortcuts
      if (ctrl && ["c", "v", "x", "a", "s", "p", "u"].includes(key)) {
        // Allow Select All inside coding/text inputs? Better to keep copy/cut/paste blocked;
        // allow Ctrl+A inside textarea only so users can edit neatly without copying.
        const tag = (e.target && e.target.tagName) || "";
        if (key === "a" && (tag === "TEXTAREA" || tag === "INPUT")) {
          return;
        }
        e.preventDefault();
        if (Date.now() - this.lastShortcutAt > 800) {
          this.lastShortcutAt = Date.now();
          if (key === "v") {
            this._recordStrike("PASTE_SHORTCUT", "Paste shortcut (Ctrl/Cmd+V) blocked.", 10, false);
          } else {
            this._recordMinor("SHORTCUT_BLOCKED", `Blocked shortcut (Ctrl/Cmd+${key.toUpperCase()}).`);
          }
        }
      }
    };

    this._onVisibilityChange = () => {
      if (!this.active) return;
      if (document.hidden) {
        this._handleFocusLoss("TAB_SWITCH", "You switched away from the exam tab.");
      }
    };

    this._onWindowBlur = () => {
      if (!this.active) return;
      // Slight debounce prevents double-counting with visibilitychange
      setTimeout(() => {
        if (!this.active) return;
        if (!document.hasFocus()) {
          this._handleFocusLoss("WINDOW_BLUR", "Exam window lost focus (Alt+Tab / another app clicked).");
        }
      }, 150);
    };

    this._onFullscreenChange = () => {
      if (!this.active) return;
      if (!document.fullscreenElement && this.startedInFullscreen) {
        this._recordStrike(
          "FULLSCREEN_EXIT",
          "You exited fullscreen mode. Return immediately to continue.",
          20,
          true
        );
      }
    };
  }

  _handleFocusLoss(type, message) {
    const now = Date.now();
    if (now - this.lastBlurAt < 1800) return;
    this.lastBlurAt = now;
    this._recordStrike(type, message, 20, true);
  }

  _recordMinor(type, message, snapshot = null) {
    const incident = {
      type,
      message,
      severity: "warning",
      penalty: 4,
      snapshot: snapshot || null,
      timestamp: new Date().toISOString()
    };
    this.incidents.unshift(incident);
    this.onWarning(incident, this.getState());
  }

  _recordStrike(type, message, penalty = 15, shouldPause = false, snapshot = null) {
    this.strikes += 1;
    const snap = snapshot !== null ? snapshot : this.captureSnapshot();
    const incident = {
      type,
      message,
      severity: "strike",
      strikeNumber: this.strikes,
      penalty,
      snapshot: snap || null,
      timestamp: new Date().toISOString()
    };
    this.incidents.unshift(incident);
    this.onViolation(incident, this.getState());

    if (this.strikes >= this.maxStrikes) {
      this.onAutoSubmit(incident, this.getState());
      return;
    }

    if (shouldPause) {
      this.onPause(incident, this.getState());
    }
  }

  recordExternalIncident(inc) {
    if (!this.active) return;
    if (inc.severity === "strike") {
      this._recordStrike(inc.type, inc.message, inc.penalty || 12, false, inc.snapshot || null);
    } else {
      const incident = {
        type: inc.type,
        message: inc.message,
        severity: "warning",
        penalty: inc.penalty || 6,
        snapshot: inc.snapshot || null,
        timestamp: inc.timestamp || new Date().toISOString()
      };
      this.incidents.unshift(incident);
      this.onWarning(incident, this.getState());
    }
  }

  restoreState(savedStrikes = 0, savedIncidents = []) {
    this.strikes = Number(savedStrikes) || 0;
    this.incidents = Array.isArray(savedIncidents) ? savedIncidents : [];
  }

  getIntegrityScore() {
    const totalPenalty = this.incidents.reduce((sum, item) => sum + (item.penalty || 0), 0);
    return Math.max(0, Math.min(100, 100 - totalPenalty));
  }

  getState() {
    return {
      strikes: this.strikes,
      maxStrikes: this.maxStrikes,
      integrity: this.getIntegrityScore(),
      incidents: this.incidents
    };
  }

  async requestFullscreen() {
    try {
      const el = document.documentElement;
      if (!document.fullscreenElement && el.requestFullscreen) {
        await el.requestFullscreen();
        this.startedInFullscreen = true;
      }
    } catch {
      // Browser may block fullscreen in some embedded panes; continue safely
      this.startedInFullscreen = false;
    }
  }

  async exitFullscreen() {
    try {
      if (document.fullscreenElement && document.exitFullscreen) {
        await document.exitFullscreen();
      }
    } catch {
      // Ignore
    }
  }

  start() {
    this.active = true;
    this.strikes = 0;
    this.incidents = [];
    this.startedInFullscreen = Boolean(document.fullscreenElement);

    document.addEventListener("copy", this._onCopy, true);
    document.addEventListener("cut", this._onCut, true);
    document.addEventListener("paste", this._onPaste, true);
    document.addEventListener("beforeinput", this._onBeforeInput, true);
    document.addEventListener("contextmenu", this._onContextMenu, true);
    document.addEventListener("dragstart", this._onDragStart, true);
    document.addEventListener("drop", this._onDrop, true);
    document.addEventListener("selectstart", this._onSelectStart, true);
    document.addEventListener("keydown", this._onKeyDown, true);
    document.addEventListener("visibilitychange", this._onVisibilityChange, true);
    window.addEventListener("blur", this._onWindowBlur, true);
    document.addEventListener("fullscreenchange", this._onFullscreenChange, true);
  }

  stop() {
    this.active = false;
    document.removeEventListener("copy", this._onCopy, true);
    document.removeEventListener("cut", this._onCut, true);
    document.removeEventListener("paste", this._onPaste, true);
    document.removeEventListener("beforeinput", this._onBeforeInput, true);
    document.removeEventListener("contextmenu", this._onContextMenu, true);
    document.removeEventListener("dragstart", this._onDragStart, true);
    document.removeEventListener("drop", this._onDrop, true);
    document.removeEventListener("selectstart", this._onSelectStart, true);
    document.removeEventListener("keydown", this._onKeyDown, true);
    document.removeEventListener("visibilitychange", this._onVisibilityChange, true);
    window.removeEventListener("blur", this._onWindowBlur, true);
    document.removeEventListener("fullscreenchange", this._onFullscreenChange, true);
    this.stopCamera();
    this.exitFullscreen();
  }

  async startCamera(videoEl) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      return { ok: false, reason: "Camera API unavailable in this browser." };
    }
    try {
      this.mediaStream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 320 }, height: { ideal: 180 }, facingMode: "user" },
        audio: false
      });
      if (videoEl) {
        videoEl.srcObject = this.mediaStream;
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, reason: err.name === "NotAllowedError" ? "Camera permission denied." : "No camera detected." };
    }
  }

  attachCameraStream(videoEl) {
    if (this.mediaStream && videoEl) {
      videoEl.srcObject = this.mediaStream;
    }
  }

  stopCamera() {
    if (this.mediaStream) {
      this.mediaStream.getTracks().forEach((t) => t.stop());
      this.mediaStream = null;
    }
  }
}

window.ProctorEngine = ProctorEngine;
