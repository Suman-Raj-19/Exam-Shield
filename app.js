/*
 * Exam-Shield Main Application Logic (v2)
 * Includes:
 *   - Quick Security Patch: custom in-app confirm modal (no native confirm() blur),
 *     auto-save & resume interrupted exam, typing-burst anomaly detector, SHA-256 Teacher PIN lock
 *   - AI Webcam & Audio Proctoring: face count / no-face / dark-camera / mic noise + violation snapshots
 *   - Supabase Cloud Backend integration with graceful Local Mode fallback
 */
(() => {
  const STORAGE_EXAMS = "examguard_exams_v1";
  const STORAGE_REPORTS = "examguard_reports_v1";
  const STORAGE_ATTEMPT = "examguard_active_attempt_v1";
  const STORAGE_PIN_HASH = "examguard_teacher_pin_hash_v1";
  const DEFAULT_PIN = "1234";

  const cloud = new window.CloudBackend();

  const state = {
    exams: [],
    reports: [],
    filter: "all",
    currentView: "lobby",
    student: { name: "", roll: "", grade: "all" },
    selectedExam: null,
    activeAttempt: null,
    proctor: null,
    aiMonitor: null,
    timerHandle: null,
    camTimerHandle: null,
    webcamEnabled: false,
    micEnabled: false,
    draftQuestions: [],
    lastResultReport: null,
    teacherUnlocked: false,
    pendingProtectedView: null,
    lastInputLen: {},
    confirmResolver: null
  };

  // ==================== HELPERS ====================
  const $ = (id) => document.getElementById(id);
  const esc = (s) =>
    String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");

  function shuffle(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  function formatTime(secs) {
    const s = Math.max(0, Math.floor(secs));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
  }

  function formatClock(iso) {
    return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  }

  function formatDateTime(iso) {
    return new Date(iso).toLocaleString([], {
      day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit"
    });
  }

  function modeLabel(mode) {
    if (mode === "junior") return "Class 1–5 (Junior)";
    if (mode === "school") return "Class 6–12 (School)";
    return "College / CS";
  }

  function modePillClass(mode) {
    if (mode === "junior") return "pill-junior";
    if (mode === "school") return "pill-school";
    return "pill-cs";
  }

  function toast(msg, kind = "warning") {
    const box = $("toastContainer");
    const el = document.createElement("div");
    el.className = `toast ${kind}`;
    el.textContent = msg;
    box.appendChild(el);
    setTimeout(() => el.remove(), 3400);
  }

  async function sha256Hex(text) {
    const raw = `examshield:${text}`;
    if (window.crypto && window.crypto.subtle) {
      const buf = await window.crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw));
      return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
    }
    // Simple deterministic fallback for insecure non-localhost origins
    let h = 2166136261;
    for (let i = 0; i < raw.length; i++) {
      h ^= raw.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return `fnv-${(h >>> 0).toString(16)}`;
  }

  function showConfirm(title, message, okText = "Confirm") {
    return new Promise((resolve) => {
      state.confirmResolver = resolve;
      $("confirmTitle").textContent = title;
      $("confirmMessage").textContent = message;
      $("confirmOkBtn").textContent = okText;
      $("confirmModal").classList.remove("hidden");
    });
  }

  function resolveConfirm(answer) {
    $("confirmModal").classList.add("hidden");
    if (state.confirmResolver) {
      const fn = state.confirmResolver;
      state.confirmResolver = null;
      fn(answer);
    }
  }

  // ==================== STORAGE & AUTO-SAVE ====================
  function loadData() {
    try {
      const savedExams = JSON.parse(localStorage.getItem(STORAGE_EXAMS));
      state.exams = Array.isArray(savedExams) && savedExams.length ? savedExams : structuredClone(window.DEFAULT_EXAMS);
    } catch {
      state.exams = structuredClone(window.DEFAULT_EXAMS);
    }
    try {
      const savedReports = JSON.parse(localStorage.getItem(STORAGE_REPORTS));
      state.reports = Array.isArray(savedReports) ? savedReports : [];
    } catch {
      state.reports = [];
    }
  }

  function saveExams() {
    localStorage.setItem(STORAGE_EXAMS, JSON.stringify(state.exams));
    updateStats();
  }

  function saveReports() {
    localStorage.setItem(STORAGE_REPORTS, JSON.stringify(state.reports));
    updateStats();
  }

  function persistActiveAttempt() {
    if (!state.activeAttempt) return;
    try {
      const pState = state.proctor ? state.proctor.getState() : { strikes: 0, incidents: [] };
      const lightIncidents = pState.incidents.slice(0, 30).map((i) => ({
        ...i,
        // Avoid blowing up localStorage quota with giant base64 arrays during live ticks
        snapshot: i.snapshot && i.snapshot.length < 28000 ? i.snapshot : null
      }));
      localStorage.setItem(
        STORAGE_ATTEMPT,
        JSON.stringify({
          student: state.student,
          exam: state.activeAttempt.exam,
          questions: state.activeAttempt.questions,
          answers: state.activeAttempt.answers,
          marked: state.activeAttempt.marked,
          currentIndex: state.activeAttempt.currentIndex,
          startedAt: state.activeAttempt.startedAt,
          remainingSecs: state.activeAttempt.remainingSecs,
          strikes: pState.strikes,
          incidents: lightIncidents,
          savedAt: new Date().toISOString()
        })
      );
    } catch {
      // Ignore quota errors cleanly
    }
  }

  function clearSavedAttempt() {
    localStorage.removeItem(STORAGE_ATTEMPT);
    renderResumeBanner();
  }

  function getSavedAttempt() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_ATTEMPT));
      if (raw && raw.exam && Array.isArray(raw.questions) && raw.remainingSecs > 0) return raw;
    } catch {
      // ignore
    }
    return null;
  }

  function renderResumeBanner() {
    const saved = getSavedAttempt();
    const banner = $("resumeBanner");
    if (!saved || state.activeAttempt) {
      banner.classList.add("hidden");
      return;
    }
    $("resumeBannerText").textContent =
      `${saved.student.name} (${saved.student.roll}) — "${saved.exam.title}" • ${formatTime(saved.remainingSecs)} remaining • ${saved.strikes || 0} strikes`;
    banner.classList.remove("hidden");
  }

  function updateStats() {
    $("statExamsCount").textContent = state.exams.length;
    $("statSubmissionsCount").textContent = state.reports.length;
    $("reportsCountBadge").textContent = state.reports.length;
  }

  function updateCloudPill() {
    const pill = $("cloudStatusPill");
    if (cloud.connected) {
      pill.className = "cloud-pill online";
      pill.textContent = "☁️ Cloud Live";
    } else if (cloud.isConfigured()) {
      pill.className = "cloud-pill";
      pill.textContent = "⚠️ Cloud Offline";
    } else {
      pill.className = "cloud-pill";
      pill.textContent = "💾 Local Mode";
    }
    if (cloud.config) {
      $("sbUrlInput").value = cloud.config.url || "";
      $("sbKeyInput").value = cloud.config.anonKey || "";
    }
  }

  // ==================== TEACHER ACCESS GATE ====================
  function requestProtectedView(viewName) {
    if (state.teacherUnlocked || (cloud.connected && cloud.session)) {
      switchView(viewName);
      return;
    }
    state.pendingProtectedView = viewName;
    $("teacherAuthError").classList.add("hidden");
    $("teacherPinInput").value = "";
    $("teacherAuthModal").classList.remove("hidden");
    setTimeout(() => $("teacherPinInput").focus(), 60);
  }

  async function verifyLocalPin() {
    const entered = $("teacherPinInput").value.trim();
    if (!entered) {
      $("teacherAuthError").textContent = "Please enter the Teacher PIN.";
      $("teacherAuthError").classList.remove("hidden");
      return;
    }
    const storedHash = localStorage.getItem(STORAGE_PIN_HASH) || (await sha256Hex(DEFAULT_PIN));
    const enteredHash = await sha256Hex(entered);
    if (enteredHash === storedHash) {
      state.teacherUnlocked = true;
      $("teacherAuthModal").classList.add("hidden");
      toast("🔓 Teacher access unlocked.", "success");
      if (state.pendingProtectedView) switchView(state.pendingProtectedView);
      state.pendingProtectedView = null;
    } else {
      $("teacherAuthError").textContent = "Incorrect PIN. (Default demo PIN is 1234)";
      $("teacherAuthError").classList.remove("hidden");
    }
  }

  // ==================== NAVIGATION ====================
  function switchView(name) {
    if ((name === "teacher" || name === "reports") && !state.teacherUnlocked && !(cloud.connected && cloud.session)) {
      requestProtectedView(name);
      return;
    }

    state.currentView = name;
    document.querySelectorAll(".view").forEach((v) => v.classList.remove("active"));
    const target = $(`view-${name}`);
    if (target) target.classList.add("active");

    document.querySelectorAll(".nav-btn[data-view]").forEach((b) => {
      b.classList.toggle("active", b.dataset.view === name);
    });

    if (name === "exam") {
      document.body.classList.add("exam-active");
    } else {
      document.body.classList.remove("exam-active");
      $("watermarkOverlay").classList.add("hidden");
      $("privacyShield").classList.add("hidden");
    }

    if (name === "lobby") {
      renderLobby();
      renderResumeBanner();
    }
    if (name === "teacher") {
      renderTeacherExams();
      updateCloudPill();
    }
    if (name === "reports") {
      renderReports();
      if (cloud.connected && cloud.session) {
        cloud.fetchTeacherReports().then((cloudReps) => {
          if (cloudReps && cloudReps.length) {
            const existingIds = new Set(state.reports.map((r) => r.id));
            cloudReps.forEach((cr) => {
              if (!existingIds.has(cr.id)) state.reports.push(cr);
            });
            state.reports.sort((a, b) => new Date(b.submittedAt) - new Date(a.submittedAt));
            renderReports();
          }
        });
      }
    }
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  // ==================== SANDBOXED JS CODE RUNNER ====================
  function runCodeTests(userCode, fnName, tests) {
    return new Promise((resolve) => {
      const workerSource = `
        self.onmessage = function(e) {
          const { code, fnName, tests } = e.data;
          try {
            const factory = new Function(code + "\\nreturn typeof " + fnName + " === 'function' ? " + fnName + " : null;");
            const fn = factory();
            if (!fn) {
              self.postMessage({ ok: false, error: "Function '" + fnName + "' not found. Keep the starter function name." });
              return;
            }
            const results = tests.map((t) => {
              try {
                const actual = fn.apply(null, JSON.parse(JSON.stringify(t.args)));
                const passed = JSON.stringify(actual) === JSON.stringify(t.expected);
                return { args: t.args, expected: t.expected, actual, passed };
              } catch (err) {
                return { args: t.args, expected: t.expected, actual: "Error: " + err.message, passed: false };
              }
            });
            self.postMessage({ ok: true, results });
          } catch (err) {
            self.postMessage({ ok: false, error: err.message });
          }
        };
      `;
      const blob = new Blob([workerSource], { type: "application/javascript" });
      const url = URL.createObjectURL(blob);
      const worker = new Worker(url);
      let done = false;

      const timer = setTimeout(() => {
        if (!done) {
          done = true;
          worker.terminate();
          URL.revokeObjectURL(url);
          resolve({ ok: false, error: "Execution timed out (possible infinite loop)." });
        }
      }, 1500);

      worker.onmessage = (ev) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        worker.terminate();
        URL.revokeObjectURL(url);
        resolve(ev.data);
      };

      worker.onerror = (err) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        worker.terminate();
        URL.revokeObjectURL(url);
        resolve({ ok: false, error: err.message || "Runtime error." });
      };

      worker.postMessage({ code: userCode, fnName: fnName || "solve", tests: tests || [] });
    });
  }

  // ==================== VIEW 1: LOBBY ====================
  function renderLobby() {
    updateStats();
    const grid = $("examGrid");
    const filtered = state.filter === "all" ? state.exams : state.exams.filter((e) => e.mode === state.filter);

    if (!filtered.length) {
      grid.innerHTML = `<div class="panel-card" style="grid-column:1/-1;text-align:center;">No exams found for this class level yet. Create one in <strong>Teacher Studio</strong>!</div>`;
      return;
    }

    grid.innerHTML = filtered
      .map((ex) => {
        const totalMarks = ex.questions.reduce((s, q) => s + Number(q.marks || 10), 0);
        const hasCode = ex.questions.some((q) => q.type === "code");
        return `
          <article class="exam-card">
            <div>
              <div class="exam-card-top">
                <span class="pill ${modePillClass(ex.mode)}">${modeLabel(ex.mode)}</span>
                <span class="code-tag">${esc(ex.code)}${ex.source === "cloud" ? " ☁️" : ""}</span>
              </div>
              <h3>${esc(ex.title)}</h3>
              <p>${esc(ex.description || "Proctored online exam with anti-cheat lockdown.")}</p>
            </div>
            <div>
              <div class="exam-meta-row">
                <span>📝 ${ex.questions.length} Qs</span>
                <span>⏱ ${ex.durationMins} mins</span>
                <span>🏆 ${totalMarks} pts</span>
                <span>⚠️ ${ex.maxStrikes} strikes</span>
                ${hasCode ? `<span>💻 Live Code</span>` : ""}
                ${ex.allowAudio ? `<span>🔊 Audio</span>` : ""}
              </div>
              <button class="btn btn-primary btn-block" data-start-exam="${esc(ex.id)}">Start Secure Exam →</button>
            </div>
          </article>
        `;
      })
      .join("");

    grid.querySelectorAll("[data-start-exam]").forEach((btn) => {
      btn.addEventListener("click", () => beginPrecheck(btn.dataset.startExam));
    });
  }

  function validateStudentInfo() {
    const name = $("studentName").value.trim();
    const roll = $("studentRoll").value.trim();
    const grade = $("studentGrade").value;
    const errEl = $("lobbyError");

    if (!name) {
      errEl.textContent = "Please enter your full name before starting an exam.";
      errEl.classList.remove("hidden");
      $("studentName").focus();
      return false;
    }
    errEl.classList.add("hidden");
    state.student = {
      name,
      roll: roll || `STU-${String(Math.floor(1000 + Math.random() * 9000))}`,
      grade
    };
    return true;
  }

  // ==================== VIEW 2: PRE-CHECK ====================
  function beginPrecheck(examId) {
    if (!validateStudentInfo()) return;
    const exam = state.exams.find((e) => e.id === examId);
    if (!exam) return;

    state.selectedExam = exam;
    state.webcamEnabled = false;
    state.micEnabled = false;

    const pill = $("precheckModePill");
    pill.className = `pill ${modePillClass(exam.mode)}`;
    pill.textContent = modeLabel(exam.mode);

    $("precheckTitle").textContent = exam.title;
    $("precheckMeta").textContent = `${exam.durationMins} minutes • ${exam.questions.length} questions • Auto-submit at ${exam.maxStrikes} strikes`;
    $("precheckStudentName").textContent = state.student.name;
    $("precheckStudentRoll").textContent = state.student.roll;
    $("precheckExamCode").textContent = exam.code;
    $("precheckMaxStrikes").textContent = `${exam.maxStrikes} strikes`;

    $("acceptRulesCheck").checked = false;
    $("enableWebcamCheck").checked = false;
    $("enableMicCheck").checked = false;
    $("precheckCamBox").classList.add("hidden");
    $("webcamStatusIcon").textContent = "○";
    $("webcamStatusText").textContent = "Optional";
    $("launchExamBtn").disabled = true;

    if (state.proctor) state.proctor.stopCamera();
    state.proctor = new window.ProctorEngine({ maxStrikes: exam.maxStrikes });

    switchView("precheck");
  }

  // ==================== VIEW 3: SECURE EXAM ROOM ====================
  async function launchSecureExam(resumedAttempt = null) {
    const exam = resumedAttempt ? resumedAttempt.exam : state.selectedExam;
    if (!exam) return;
    state.selectedExam = exam;

    if (resumedAttempt) {
      state.student = resumedAttempt.student;
      state.activeAttempt = {
        exam,
        questions: resumedAttempt.questions,
        answers: resumedAttempt.answers || {},
        marked: resumedAttempt.marked || {},
        codeEval: {},
        currentIndex: resumedAttempt.currentIndex || 0,
        startedAt: resumedAttempt.startedAt || Date.now(),
        remainingSecs: resumedAttempt.remainingSecs
      };
      state.proctor = new window.ProctorEngine({ maxStrikes: exam.maxStrikes });
    } else {
      let qs = structuredClone(exam.questions);
      if (exam.shuffleQuestions) qs = shuffle(qs);
      qs = qs.map((q) => {
        if (q.type === "mcq" && exam.shuffleOptions && Array.isArray(q.options)) {
          const indexed = q.options.map((text, idx) => ({ text, isCorrect: idx === q.correctIndex }));
          const mixed = shuffle(indexed);
          return {
            ...q,
            options: mixed.map((m) => m.text),
            correctIndex: mixed.findIndex((m) => m.isCorrect)
          };
        }
        return q;
      });

      const answers = {};
      qs.forEach((q) => {
        if (q.type === "code") answers[q.id] = q.starterCode || "";
      });

      state.activeAttempt = {
        exam,
        questions: qs,
        answers,
        marked: {},
        codeEval: {},
        currentIndex: 0,
        startedAt: Date.now(),
        remainingSecs: exam.durationMins * 60
      };
    }

    // Wire Proctor + AI snapshot hook
    if (state.aiMonitor) state.aiMonitor.stop();
    state.aiMonitor = new window.AIProctorMonitor({
      videoEl: $("examCamVideo"),
      onStatus: (st) => {
        const badge = $("aiCamStatus");
        badge.className = `ai-cam-status ${st.level}`;
        badge.textContent = st.label;
      },
      onAnomaly: (inc) => {
        if (state.proctor) state.proctor.recordExternalIncident(inc);
      }
    });

    state.proctor.maxStrikes = exam.maxStrikes;
    state.proctor.captureSnapshot = () => (state.webcamEnabled && state.aiMonitor ? state.aiMonitor.captureSnapshot() : null);
    state.proctor.onWarning = (inc, pState) => {
      toast(`⚠️ ${inc.message}`, "warning");
      updateProctorHud(pState);
      persistActiveAttempt();
    };
    state.proctor.onViolation = (inc, pState) => {
      toast(`🚨 Strike ${pState.strikes}/${pState.maxStrikes}: ${inc.message}`, "danger");
      updateProctorHud(pState);
      persistActiveAttempt();
    };
    state.proctor.onPause = (inc, pState) => {
      $("shieldTitle").textContent = "Exam Paused — Security Alert";
      $("shieldMessage").textContent = inc.message;
      $("shieldStrikeCount").textContent = `${pState.strikes} / ${pState.maxStrikes}`;
      $("shieldIntegrity").textContent = `${pState.integrity}%`;
      $("privacyShield").classList.remove("hidden");
    };
    state.proctor.onAutoSubmit = () => {
      toast("🚨 Maximum violations reached! Exam auto-submitted.", "danger");
      finalizeExam("AUTO_SUBMITTED_VIOLATION");
    };

    switchView("exam");
    $("examHudTitle").textContent = exam.title;
    $("examHudStudent").textContent = `${state.student.name} • ${state.student.roll}`;
    buildWatermark();

    await state.proctor.requestFullscreen();
    state.proctor.start();

    if (resumedAttempt) {
      state.proctor.restoreState(resumedAttempt.strikes, resumedAttempt.incidents);
      state.proctor.recordExternalIncident({
        type: "PAGE_RELOAD_DETECTED",
        message: "Student resumed exam after page refresh/interruption.",
        severity: "warning",
        penalty: 6
      });
    }

    // Start AI webcam + optional mic monitor
    if (state.webcamEnabled && state.proctor.mediaStream) {
      $("proctorCamPip").classList.remove("hidden");
      state.proctor.attachCameraStream($("examCamVideo"));
      state.aiMonitor.start($("examCamVideo"), { enableAudio: state.micEnabled });
      clearInterval(state.camTimerHandle);
      state.camTimerHandle = setInterval(() => {
        $("camPipTime").textContent = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
      }, 1000);
    } else {
      $("proctorCamPip").classList.add("hidden");
      if (state.micEnabled) {
        state.aiMonitor.startAudioMonitor();
      }
    }

    state.lastInputLen = {};
    updateProctorHud(state.proctor.getState());
    renderQuestion();
    renderPalette();
    persistActiveAttempt();
    startTimer();
    toast(resumedAttempt ? "↩ Resumed your auto-saved exam!" : "🛡️ Secure Exam Mode active (AI & Auto-Save ON).", "success");
  }

  function buildWatermark() {
    const overlay = $("watermarkOverlay");
    const stamp = `${state.student.name} • ${state.student.roll} • ${state.selectedExam.code}`;
    overlay.innerHTML = Array.from({ length: 24 }, () => `<div class="wm-item">${esc(stamp)}</div>`).join("");
    overlay.classList.remove("hidden");
  }

  function startTimer() {
    clearInterval(state.timerHandle);
    const tick = () => {
      if (!state.activeAttempt) return;
      const el = $("examTimer");
      const r = state.activeAttempt.remainingSecs;
      el.textContent = formatTime(r);
      el.classList.toggle("warn", r <= 120 && r > 30);
      el.classList.toggle("crit", r <= 30);

      if (r % 5 === 0) persistActiveAttempt();

      if (r <= 0) {
        clearInterval(state.timerHandle);
        toast("⏱ Time is up! Submitting your exam automatically.", "warning");
        finalizeExam("AUTO_SUBMITTED_TIMEOUT");
        return;
      }
      state.activeAttempt.remainingSecs -= 1;
    };
    tick();
    state.timerHandle = setInterval(tick, 1000);
  }

  function updateProctorHud(pState) {
    $("examStrikes").textContent = `${pState.strikes} / ${pState.maxStrikes}`;
    $("examIntegrity").textContent = `${pState.integrity}%`;
    const list = $("liveIncidentList");
    if (!pState.incidents.length) {
      list.innerHTML = `<div class="muted xs">No violations detected. Keep it up!</div>`;
      return;
    }
    list.innerHTML = pState.incidents
      .slice(0, 8)
      .map(
        (i) => `
          <div class="inc-mini">
            <strong>${esc(i.type.replace(/_/g, " "))}${i.snapshot ? " 📸" : ""}</strong> — ${esc(i.message)}
            <span>${formatClock(i.timestamp)}</span>
          </div>
        `
      )
      .join("");
  }

  function checkTypingBurst(qId, newValue) {
    const prevLen = state.lastInputLen[qId] ?? newValue.length;
    const delta = newValue.length - prevLen;
    state.lastInputLen[qId] = newValue.length;
    if (delta > 45 && state.proctor) {
      state.proctor.recordExternalIncident({
        type: "TYPING_BURST_ANOMALY",
        message: `Unusual sudden text insertion (+${delta} chars at once) detected.`,
        severity: "strike",
        penalty: 12
      });
    }
  }

  function isAnswered(q) {
    const val = state.activeAttempt.answers[q.id];
    if (q.type === "mcq") return val !== undefined && val !== null;
    if (q.type === "short") return typeof val === "string" && val.trim().length > 0;
    if (q.type === "code") return typeof val === "string" && val.trim() !== (q.starterCode || "").trim();
    return false;
  }

  function renderPalette() {
    const pal = $("questionPalette");
    const att = state.activeAttempt;
    pal.innerHTML = att.questions
      .map((q, i) => {
        const cls = ["pal-btn"];
        if (i === att.currentIndex) cls.push("current");
        if (att.marked[q.id]) cls.push("review");
        else if (isAnswered(q)) cls.push("answered");
        return `<button class="${cls.join(" ")}" data-pal-idx="${i}">${i + 1}</button>`;
      })
      .join("");

    pal.querySelectorAll("[data-pal-idx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        att.currentIndex = Number(btn.dataset.palIdx);
        renderQuestion();
        renderPalette();
        persistActiveAttempt();
      });
    });
  }

  function renderQuestion() {
    const att = state.activeAttempt;
    const q = att.questions[att.currentIndex];
    $("questionStage").classList.toggle("junior-mode", att.exam.mode === "junior");

    $("qBadgeNumber").textContent = `Question ${att.currentIndex + 1} of ${att.questions.length}`;
    $("qBadgeType").textContent = q.type === "mcq" ? "MCQ" : q.type === "short" ? "SHORT ANSWER" : "CS CODING";
    $("qBadgeMarks").textContent = `${q.marks || 10} pts`;

    $("btnReadAloud").classList.toggle("hidden", !(att.exam.allowAudio && "speechSynthesis" in window));
    const markBtn = $("btnMarkReview");
    const isMarked = Boolean(att.marked[q.id]);
    markBtn.classList.toggle("is-marked", isMarked);
    markBtn.textContent = isMarked ? "★ Marked for Review" : "☆ Mark for Review";

    $("btnPrevQ").disabled = att.currentIndex === 0;
    $("btnNextQ").textContent = att.currentIndex === att.questions.length - 1 ? "Save & Finish →" : "Save & Next →";

    const body = $("questionBody");
    const saved = att.answers[q.id];

    if (q.type === "mcq") {
      const letters = ["A", "B", "C", "D", "E"];
      body.innerHTML = `
        ${q.emoji ? `<div class="q-emoji">${esc(q.emoji)}</div>` : ""}
        <p class="q-prompt">${esc(q.prompt)}</p>
        <div class="options-grid">
          ${q.options
            .map(
              (opt, idx) => `
              <button type="button" class="opt-card ${saved === idx ? "selected" : ""}" data-opt-idx="${idx}">
                <span class="opt-letter">${letters[idx]}</span>
                <span>${esc(opt)}</span>
              </button>
            `
            )
            .join("")}
        </div>
      `;
      body.querySelectorAll("[data-opt-idx]").forEach((btn) => {
        btn.addEventListener("click", () => {
          att.answers[q.id] = Number(btn.dataset.optIdx);
          renderQuestion();
          renderPalette();
          persistActiveAttempt();
        });
      });
    } else if (q.type === "short") {
      const text = typeof saved === "string" ? saved : "";
      state.lastInputLen[q.id] = text.length;
      const words = text.trim() ? text.trim().split(/\s+/).length : 0;
      body.innerHTML = `
        ${q.emoji ? `<div class="q-emoji">${esc(q.emoji)}</div>` : ""}
        <p class="q-prompt">${esc(q.prompt)}</p>
        <textarea id="shortAnsInput" class="answer-textarea" placeholder="Type your answer here (paste & bot-burst are blocked)..." spellcheck="true">${esc(text)}</textarea>
        <div class="anti-paste-note">
          <span>🔒 Clipboard paste, cut, copy, drop &amp; burst-typing blocked</span>
          <span id="shortWordCount">${words} words • Auto-saved</span>
        </div>
      `;
      const ta = $("shortAnsInput");
      ta.addEventListener("input", () => {
        checkTypingBurst(q.id, ta.value);
        att.answers[q.id] = ta.value;
        const wc = ta.value.trim() ? ta.value.trim().split(/\s+/).length : 0;
        $("shortWordCount").textContent = `${wc} words • Auto-saved`;
        renderPalette();
        persistActiveAttempt();
      });
    } else if (q.type === "code") {
      const code = typeof saved === "string" ? saved : q.starterCode || "";
      state.lastInputLen[q.id] = code.length;
      const evalState = att.codeEval[q.id];
      body.innerHTML = `
        <p class="q-prompt">${esc(q.prompt)}</p>
        <div class="code-editor-shell">
          <div class="code-editor-bar">
            <span>💻 JavaScript Editor • Function: <code>${esc(q.fnName || "solve")}</code></span>
            <span>🔒 Paste &amp; Burst Blocked</span>
          </div>
          <textarea id="codeEditorInput" class="code-editor-area" spellcheck="false" autocomplete="off" autocorrect="off" autocapitalize="off">${esc(code)}</textarea>
          <div class="code-actions">
            <span class="xs muted">Press Tab for 2-space indent</span>
            <div class="btn-group">
              <button type="button" id="btnResetCode" class="btn btn-ghost btn-sm">Reset Starter</button>
              <button type="button" id="btnRunTests" class="btn btn-primary btn-sm">▶ Run Test Cases</button>
            </div>
          </div>
        </div>
        <div id="codeTestOutput" class="test-results-box ${evalState ? "" : "hidden"}">
          ${evalState ? renderCodeEvalHtml(evalState) : ""}
        </div>
      `;
      const ed = $("codeEditorInput");
      ed.addEventListener("input", () => {
        checkTypingBurst(q.id, ed.value);
        att.answers[q.id] = ed.value;
        renderPalette();
        persistActiveAttempt();
      });
      ed.addEventListener("keydown", (e) => {
        if (e.key === "Tab") {
          e.preventDefault();
          const start = ed.selectionStart;
          const end = ed.selectionEnd;
          ed.value = ed.value.substring(0, start) + "  " + ed.value.substring(end);
          ed.selectionStart = ed.selectionEnd = start + 2;
          state.lastInputLen[q.id] = ed.value.length;
          att.answers[q.id] = ed.value;
        }
      });
      $("btnResetCode").addEventListener("click", () => {
        ed.value = q.starterCode || "";
        state.lastInputLen[q.id] = ed.value.length;
        att.answers[q.id] = ed.value;
        delete att.codeEval[q.id];
        $("codeTestOutput").classList.add("hidden");
        renderPalette();
        persistActiveAttempt();
      });
      $("btnRunTests").addEventListener("click", async () => {
        const out = $("codeTestOutput");
        out.classList.remove("hidden");
        out.innerHTML = `<span class="muted">Running tests inside sandboxed worker...</span>`;
        const res = await runCodeTests(ed.value, q.fnName || "solve", q.tests || []);
        att.codeEval[q.id] = res;
        out.innerHTML = renderCodeEvalHtml(res);
      });
    }
  }

  function renderCodeEvalHtml(res) {
    if (!res.ok) return `<div class="test-row fail"><span>Error</span><span>${esc(res.error)}</span></div>`;
    const passed = res.results.filter((r) => r.passed).length;
    return `
      <div><strong>Test Cases: ${passed} / ${res.results.length} Passed</strong></div>
      ${res.results
        .map(
          (r, i) => `
          <div class="test-row ${r.passed ? "pass" : "fail"}">
            <span>Test #${i + 1} (${esc(JSON.stringify(r.args))})</span>
            <span>Expected: ${esc(JSON.stringify(r.expected))} | Got: ${esc(JSON.stringify(r.actual))}</span>
          </div>
        `
        )
        .join("")}
    `;
  }

  // ==================== FINALIZE & GRADE ====================
  async function finalizeExam(reason = "SUBMITTED_CLEAN") {
    if (!state.activeAttempt) return;
    clearInterval(state.timerHandle);
    clearInterval(state.camTimerHandle);
    if (state.aiMonitor) state.aiMonitor.stop();
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();

    const att = state.activeAttempt;
    const pState = state.proctor.getState();
    state.proctor.stop();
    clearSavedAttempt();

    const timeTakenSecs = Math.max(1, Math.round((Date.now() - att.startedAt) / 1000));
    let earned = 0;
    let total = 0;
    let answeredCount = 0;
    const review = [];

    for (const q of att.questions) {
      const marks = Number(q.marks || 10);
      total += marks;
      const ans = att.answers[q.id];

      if (q.type === "mcq") {
        const attempted = ans !== undefined && ans !== null;
        if (attempted) answeredCount++;
        const correct = attempted && ans === q.correctIndex;
        const pts = correct ? marks : 0;
        earned += pts;
        review.push({
          prompt: q.prompt,
          type: "MCQ",
          status: correct ? "correct" : "wrong",
          pts,
          marks,
          detail: q.correctIndex !== undefined
            ? (attempted
              ? `Your answer: ${q.options[ans]} | Correct: ${q.options[q.correctIndex]}`
              : `Not answered | Correct: ${q.options[q.correctIndex]}`)
            : "Submitted for server-side grading."
        });
      } else if (q.type === "short") {
        const text = (ans || "").trim();
        if (text) answeredCount++;
        const keywords = Array.isArray(q.keywords) ? q.keywords : [];
        let pts = 0;
        let detail = "";
        if (!text) detail = "Not answered.";
        else if (keywords.length) {
          const lower = text.toLowerCase();
          const matched = keywords.filter((k) => lower.includes(k.toLowerCase()));
          const ratio = Math.min(1, matched.length / Math.max(1, Math.ceil(keywords.length * 0.5)));
          pts = Math.round(marks * ratio);
          detail = `Matched keywords (${matched.length}/${keywords.length}): ${matched.join(", ") || "none"}`;
        } else {
          pts = marks;
          detail = "Saved for teacher review.";
        }
        earned += pts;
        review.push({ prompt: q.prompt, type: "Short Answer", status: pts >= marks * 0.8 ? "correct" : pts > 0 ? "partial" : "wrong", pts, marks, detail });
      } else if (q.type === "code") {
        const code = (ans || "").trim();
        if (code && code !== (q.starterCode || "").trim()) answeredCount++;
        const res = await runCodeTests(code, q.fnName || "solve", q.tests || []);
        let pts = 0;
        let detail = "";
        if (res.ok && res.results.length) {
          const passed = res.results.filter((r) => r.passed).length;
          pts = Math.round(marks * (passed / res.results.length));
          detail = `Passed ${passed} / ${res.results.length} test cases.`;
        } else {
          detail = res.error || "Code did not run.";
        }
        earned += pts;
        review.push({ prompt: q.prompt, type: "Coding", status: pts === marks ? "correct" : pts > 0 ? "partial" : "wrong", pts, marks, detail });
      }
    }

    const percent = total ? Math.round((earned / total) * 100) : 0;
    const report = {
      id: `rep-${Date.now()}`,
      examId: att.exam.id,
      cloudExamId: att.exam.source === "cloud" ? att.exam.id : null,
      examTitle: att.exam.title,
      examCode: att.exam.code,
      mode: att.exam.mode,
      studentName: state.student.name,
      studentRoll: state.student.roll,
      scoreEarned: earned,
      scoreTotal: total,
      percent,
      answeredCount,
      totalQuestions: att.questions.length,
      integrity: pState.integrity,
      strikes: pState.strikes,
      maxStrikes: pState.maxStrikes,
      violationsCount: pState.incidents.length,
      incidents: pState.incidents,
      status: reason,
      timeTakenSecs,
      submittedAt: new Date().toISOString(),
      review
    };

    state.reports.unshift(report);
    saveReports();
    state.activeAttempt = null;
    state.lastResultReport = report;

    if (cloud.connected && report.cloudExamId) {
      cloud.uploadSubmission(report).then((res) => {
        if (res.ok) toast("☁️ Report & violation evidence synced to Supabase!", "success");
      });
    }

    showResultReport(report);
  }

  function showResultReport(rep) {
    const statusBadge = $("resultStatusBadge");
    if (rep.status === "AUTO_SUBMITTED_VIOLATION") {
      statusBadge.className = "pill pill-danger";
      statusBadge.textContent = "Auto-Submitted (Violation Limit)";
    } else if (rep.status === "AUTO_SUBMITTED_TIMEOUT") {
      statusBadge.className = "pill pill-amber";
      statusBadge.textContent = "Auto-Submitted (Time Up)";
    } else if (rep.integrity >= 80) {
      statusBadge.className = "pill pill-emerald";
      statusBadge.textContent = "Submitted Cleanly";
    } else {
      statusBadge.className = "pill pill-amber";
      statusBadge.textContent = "Flagged for Review";
    }

    $("resultExamTitle").textContent = rep.examTitle;
    $("resultStudentMeta").textContent = `${rep.studentName} • ${rep.studentRoll} • ${formatDateTime(rep.submittedAt)}`;
    $("resultPercent").textContent = rep.percent;
    $("resultMarksText").textContent = `${rep.scoreEarned} / ${rep.scoreTotal} pts`;

    const intColor = rep.integrity >= 80 ? "emerald" : rep.integrity >= 50 ? "amber" : "danger";
    const intEl = $("resIntegrity");
    intEl.textContent = `${rep.integrity}%`;
    intEl.className = `metric-val ${intColor}`;
    const bar = $("resIntegrityBar");
    bar.style.width = `${rep.integrity}%`;
    bar.className = `progress-fill ${intColor}`;

    $("resAnswered").textContent = `${rep.answeredCount} / ${rep.totalQuestions}`;
    $("resViolations").textContent = `${rep.violationsCount} (${rep.strikes} strikes)`;
    $("resStrikeLimitNote").textContent = `Max allowed: ${rep.maxStrikes} strikes`;
    $("resTimeTaken").textContent = formatTime(rep.timeTakenSecs);

    const logEl = $("resultIncidentLog");
    if (!rep.incidents.length) {
      logEl.innerHTML = `<div class="clean-box">✅ Zero violations recorded. Clean attempt!</div>`;
    } else {
      logEl.innerHTML = rep.incidents
        .map(
          (i) => `
          <div class="timeline-item">
            <strong>${i.severity === "strike" ? "🚨 STRIKE" : "⚠️ WARNING"} — ${esc(i.type.replace(/_/g, " "))}${i.snapshot ? " 📸" : ""}</strong>
            <div>${esc(i.message)}</div>
            <span>${formatClock(i.timestamp)} • Integrity penalty: -${i.penalty || 0}%</span>
          </div>
        `
        )
        .join("");
    }

    // Render Violation Evidence Snapshots
    const snaps = (rep.incidents || []).filter((i) => i.snapshot);
    const snapSection = $("resultSnapshotSection");
    if (snaps.length) {
      snapSection.classList.remove("hidden");
      $("resultSnapshotGallery").innerHTML = snaps
        .map(
          (s) => `
          <div class="snap-card">
            <img src="${s.snapshot}" alt="Violation snapshot ${esc(s.type)}" />
            <div class="snap-meta">
              <strong>${esc(s.type.replace(/_/g, " "))}</strong>
              <span class="muted">${formatClock(s.timestamp)}</span>
            </div>
          </div>
        `
        )
        .join("");
    } else {
      snapSection.classList.add("hidden");
    }

    $("resultReviewList").innerHTML = (rep.review || [])
      .map(
        (r, i) => `
        <div class="review-item ${r.status}">
          <div><strong>Q${i + 1} (${esc(r.type)}):</strong> ${esc(r.prompt)}</div>
          <div class="muted xs mt-8">${esc(r.detail)} — <strong>${r.pts}/${r.marks} pts</strong></div>
        </div>
      `
      )
      .join("");

    // Allow result screen right after submit without forcing Teacher PIN on the candidate
    state.currentView = "result";
    document.querySelectorAll(".view").forEach((v) => v.classList.remove("active"));
    $("view-result").classList.add("active");
    document.body.classList.remove("exam-active");
    $("watermarkOverlay").classList.add("hidden");
    $("privacyShield").classList.add("hidden");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  // ==================== VIEW 5: TEACHER STUDIO ====================
  function renderDraftQuestions() {
    const el = $("draftQuestionsList");
    if (!state.draftQuestions.length) {
      el.innerHTML = "";
      return;
    }
    el.innerHTML = state.draftQuestions
      .map(
        (q, i) => `
        <div class="draft-q-item">
          <div><strong>Q${i + 1} [${q.type.toUpperCase()} • ${q.marks}pts]</strong> ${esc(q.prompt.slice(0, 72))}${q.prompt.length > 72 ? "…" : ""}</div>
          <button type="button" class="btn btn-ghost btn-sm" data-rm-draft="${i}">✕</button>
        </div>
      `
      )
      .join("");
    el.querySelectorAll("[data-rm-draft]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.draftQuestions.splice(Number(btn.dataset.rmDraft), 1);
        renderDraftQuestions();
      });
    });
  }

  function renderTeacherExams() {
    const el = $("teacherExamsList");
    if (!state.exams.length) {
      el.innerHTML = `<div class="muted small">No exams published yet.</div>`;
      return;
    }
    el.innerHTML = state.exams
      .map(
        (ex) => `
        <div class="t-exam-item">
          <div class="t-exam-head">
            <span class="pill ${modePillClass(ex.mode)}">${modeLabel(ex.mode)}</span>
            <button class="code-tag" style="cursor:pointer" data-copy-code="${esc(ex.code)}" title="Click to copy">${esc(ex.code)} 📋</button>
          </div>
          <strong>${esc(ex.title)}</strong>
          <span class="muted xs">${ex.questions.length} Qs • ${ex.durationMins} mins • ${ex.maxStrikes} max strikes</span>
          <div class="btn-group mt-8">
            <button class="btn btn-soft btn-sm" data-preview-exam="${esc(ex.id)}">Open in Lobby</button>
            <button class="btn btn-ghost btn-sm" data-del-exam="${esc(ex.id)}">Delete</button>
          </div>
        </div>
      `
      )
      .join("");

    el.querySelectorAll("[data-copy-code]").forEach((b) => {
      b.addEventListener("click", () => {
        navigator.clipboard?.writeText(b.dataset.copyCode).catch(() => {});
        toast(`Copied exam code: ${b.dataset.copyCode}`, "success");
      });
    });
    el.querySelectorAll("[data-preview-exam]").forEach((b) => {
      b.addEventListener("click", () => switchView("lobby"));
    });
    el.querySelectorAll("[data-del-exam]").forEach((b) => {
      b.addEventListener("click", () => {
        state.exams = state.exams.filter((e) => e.id !== b.dataset.delExam);
        saveExams();
        renderTeacherExams();
        toast("Exam deleted.", "warning");
      });
    });
  }

  // ==================== VIEW 6: PROCTOR REPORTS ====================
  function renderReports() {
    const tbody = $("reportsTableBody");
    const empty = $("reportsEmptyState");
    if (!state.reports.length) {
      tbody.innerHTML = "";
      empty.classList.remove("hidden");
      return;
    }
    empty.classList.add("hidden");

    tbody.innerHTML = state.reports
      .map((r) => {
        const badgeClass =
          r.status === "AUTO_SUBMITTED_VIOLATION"
            ? "pill-danger"
            : r.integrity >= 80
            ? "pill-emerald"
            : "pill-amber";
        const badgeText =
          r.status === "AUTO_SUBMITTED_VIOLATION"
            ? "Auto-Submitted"
            : r.status === "AUTO_SUBMITTED_TIMEOUT"
            ? "Time Up"
            : r.integrity >= 80
            ? "Clean"
            : "Flagged";
        const snapCount = (r.incidents || []).filter((i) => i.snapshot).length;
        return `
          <tr>
            <td><strong>${esc(r.studentName)}</strong><br><span class="muted xs">${esc(r.studentRoll)}</span></td>
            <td>${esc(r.examTitle)}<br><span class="code-tag">${esc(r.examCode)}</span></td>
            <td><strong>${r.percent}%</strong> (${r.scoreEarned}/${r.scoreTotal})</td>
            <td><strong>${r.integrity}%</strong></td>
            <td>${r.violationsCount} (${r.strikes}/${r.maxStrikes})${snapCount ? ` • 📸 ${snapCount}` : ""}</td>
            <td><span class="pill ${badgeClass}">${badgeText}</span></td>
            <td class="xs muted">${formatDateTime(r.submittedAt)}</td>
            <td><button class="btn btn-soft btn-sm" data-open-rep="${esc(r.id)}">Audit Log</button></td>
          </tr>
        `;
      })
      .join("");

    tbody.querySelectorAll("[data-open-rep]").forEach((b) => {
      b.addEventListener("click", () => {
        const rep = state.reports.find((x) => x.id === b.dataset.openRep);
        if (rep) showResultReport(rep);
      });
    });
  }

  // ==================== WIRE EVENTS ====================
  function bindEvents() {
    // Confirm Modal
    $("confirmCancelBtn").addEventListener("click", () => resolveConfirm(false));
    $("confirmOkBtn").addEventListener("click", () => resolveConfirm(true));
    $("confirmModal").addEventListener("click", (e) => {
      if (e.target === $("confirmModal")) resolveConfirm(false);
    });

    // Nav
    document.querySelectorAll(".nav-btn[data-view]").forEach((b) => {
      b.addEventListener("click", () => switchView(b.dataset.view));
    });
    $("brandHome").addEventListener("click", () => switchView("lobby"));
    $("cloudStatusPill").addEventListener("click", () => switchView("teacher"));

    // Auto-Save Resume Banner
    $("btnResumeSavedAttempt").addEventListener("click", () => {
      const saved = getSavedAttempt();
      if (saved) launchSecureExam(saved);
    });
    $("btnDiscardSavedAttempt").addEventListener("click", async () => {
      const ok = await showConfirm("Discard Saved Exam?", "Your interrupted attempt progress will be permanently deleted.", "Discard");
      if (ok) {
        clearSavedAttempt();
        toast("Saved session discarded.", "warning");
      }
    });

    // Teacher Auth Modal
    $("closeTeacherAuthModal").addEventListener("click", () => $("teacherAuthModal").classList.add("hidden"));
    $("teacherAuthModal").querySelectorAll("[data-auth-tab]").forEach((tab) => {
      tab.addEventListener("click", () => {
        $("teacherAuthModal").querySelectorAll("[data-auth-tab]").forEach((t) => t.classList.remove("active"));
        tab.classList.add("active");
        const mode = tab.dataset.authTab;
        $("authTabPin").classList.toggle("hidden", mode !== "pin");
        $("authTabCloud").classList.toggle("hidden", mode !== "cloud");
        $("teacherAuthError").classList.add("hidden");
      });
    });
    $("btnUnlockWithPin").addEventListener("click", verifyLocalPin);
    $("teacherPinInput").addEventListener("keydown", (e) => {
      if (e.key === "Enter") verifyLocalPin();
    });
    $("btnUnlockWithCloud").addEventListener("click", async () => {
      const email = $("cloudEmailInput").value.trim();
      const pass = $("cloudPasswordInput").value;
      const res = await cloud.signInTeacher(email, pass);
      if (!res.ok) {
        $("teacherAuthError").textContent = res.error;
        $("teacherAuthError").classList.remove("hidden");
        return;
      }
      if (!res.session.profile || res.session.profile.role !== "teacher") {
        cloud.signOut();
        $("teacherAuthError").textContent = "This account does not have role = 'teacher' in profiles.";
        $("teacherAuthError").classList.remove("hidden");
        return;
      }
      state.teacherUnlocked = true;
      $("teacherAuthModal").classList.add("hidden");
      toast(`☁️ Signed in as ${res.session.profile.full_name}`, "success");
      if (state.pendingProtectedView) switchView(state.pendingProtectedView);
      state.pendingProtectedView = null;
    });
    $("btnLockTeacher").addEventListener("click", () => {
      state.teacherUnlocked = false;
      cloud.signOut();
      toast("🔒 Teacher Studio locked.", "warning");
      switchView("lobby");
    });

    // Update Teacher PIN
    $("btnUpdatePin").addEventListener("click", async () => {
      const np = $("newTeacherPin").value.trim();
      if (np.length < 4 || np.length > 8) {
        toast("PIN must be 4 to 8 characters.", "warning");
        return;
      }
      localStorage.setItem(STORAGE_PIN_HASH, await sha256Hex(np));
      $("newTeacherPin").value = "";
      toast("🔐 Teacher PIN updated securely (SHA-256).", "success");
    });

    // Supabase Cloud Settings
    $("btnSaveSupabase").addEventListener("click", async () => {
      const url = $("sbUrlInput").value.trim();
      const key = $("sbKeyInput").value.trim();
      const saved = cloud.saveConfig(url, key);
      if (!saved.ok) {
        $("sbStatusMsg").textContent = saved.error;
        toast(saved.error, "danger");
        return;
      }
      if (saved.mode === "local") {
        $("sbStatusMsg").textContent = "Switched back to Local Mode.";
        updateCloudPill();
        return;
      }
      $("sbStatusMsg").textContent = "Testing connection...";
      const test = await cloud.testConnection();
      updateCloudPill();
      if (test.ok) {
        $("sbStatusMsg").textContent = "✅ Connected to Supabase! You can sync exams and sign in as teacher.";
        toast("☁️ Supabase connected!", "success");
      } else {
        $("sbStatusMsg").textContent = `❌ ${test.error}`;
        toast("Supabase connection failed.", "danger");
      }
    });
    $("btnSyncCloudExams").addEventListener("click", async () => {
      if (!cloud.connected) {
        toast("Connect Supabase first.", "warning");
        return;
      }
      const cloudExams = await cloud.fetchPublishedExams();
      if (!cloudExams || !cloudExams.length) {
        toast("No published cloud exams found yet.", "warning");
        return;
      }
      const locals = state.exams.filter((e) => e.source !== "cloud");
      state.exams = [...cloudExams, ...locals];
      saveExams();
      renderTeacherExams();
      toast(`☁️ Synced ${cloudExams.length} exam(s) from Supabase!`, "success");
    });
    $("btnClearSupabase").addEventListener("click", () => {
      cloud.saveConfig("", "");
      $("sbUrlInput").value = "";
      $("sbKeyInput").value = "";
      $("sbStatusMsg").textContent = "Switched to Local Mode.";
      updateCloudPill();
      toast("Switched to Local Mode.", "warning");
    });

    // Filter chips
    $("examFilterChips").querySelectorAll(".chip").forEach((chip) => {
      chip.addEventListener("click", () => {
        $("examFilterChips").querySelectorAll(".chip").forEach((c) => c.classList.remove("active"));
        chip.classList.add("active");
        state.filter = chip.dataset.filter;
        renderLobby();
      });
    });

    $("studentGrade").addEventListener("change", () => {
      state.filter = $("studentGrade").value;
      $("examFilterChips").querySelectorAll(".chip").forEach((c) => {
        c.classList.toggle("active", c.dataset.filter === state.filter);
      });
      renderLobby();
    });

    // Join by Exam Code
    $("joinByCodeBtn").addEventListener("click", () => {
      const code = $("joinCodeInput").value.trim().toUpperCase();
      if (!code) {
        $("lobbyError").textContent = "Enter an exam code (e.g., JR101, SC202, CS301).";
        $("lobbyError").classList.remove("hidden");
        return;
      }
      const match = state.exams.find((e) => e.code.toUpperCase() === code);
      if (!match) {
        $("lobbyError").textContent = `No exam found with code "${code}".`;
        $("lobbyError").classList.remove("hidden");
        return;
      }
      beginPrecheck(match.id);
    });

    // Pre-check
    $("backToLobbyFromPrecheck").addEventListener("click", () => {
      if (state.proctor) state.proctor.stopCamera();
      switchView("lobby");
    });
    $("acceptRulesCheck").addEventListener("change", (e) => {
      $("launchExamBtn").disabled = !e.target.checked;
    });
    $("enableWebcamCheck").addEventListener("change", async (e) => {
      const box = $("precheckCamBox");
      if (e.target.checked) {
        box.classList.remove("hidden");
        $("precheckCamMsg").textContent = "Requesting camera permission...";
        const res = await state.proctor.startCamera($("precheckVideo"));
        if (res.ok) {
          state.webcamEnabled = true;
          $("precheckCamMsg").textContent = "AI Proctor Camera Ready";
          $("webcamStatusIcon").textContent = "✓";
          $("webcamStatusText").textContent = "AI Live";
        } else {
          state.webcamEnabled = false;
          e.target.checked = false;
          box.classList.add("hidden");
          $("webcamStatusIcon").textContent = "○";
          $("webcamStatusText").textContent = res.reason;
          toast(res.reason, "warning");
        }
      } else {
        state.webcamEnabled = false;
        state.proctor.stopCamera();
        box.classList.add("hidden");
        $("webcamStatusIcon").textContent = "○";
        $("webcamStatusText").textContent = "Optional";
      }
    });
    $("enableMicCheck").addEventListener("change", (e) => {
      state.micEnabled = e.target.checked;
    });
    $("launchExamBtn").addEventListener("click", () => launchSecureExam(null));

    // Privacy shield resume
    $("resumeExamBtn").addEventListener("click", async () => {
      if (state.proctor) await state.proctor.requestFullscreen();
      $("privacyShield").classList.add("hidden");
    });

    // Exam controls (using custom in-app modal — zero native confirm() blur!)
    $("btnReadAloud").addEventListener("click", () => {
      if (!state.activeAttempt || !("speechSynthesis" in window)) return;
      const q = state.activeAttempt.questions[state.activeAttempt.currentIndex];
      window.speechSynthesis.cancel();
      let speech = q.prompt;
      if (q.type === "mcq") speech += " Options are: " + q.options.map((o, i) => `Option ${i + 1}: ${o}`).join(". ");
      window.speechSynthesis.speak(new SpeechSynthesisUtterance(speech));
    });
    $("btnMarkReview").addEventListener("click", () => {
      const att = state.activeAttempt;
      const q = att.questions[att.currentIndex];
      att.marked[q.id] = !att.marked[q.id];
      renderQuestion();
      renderPalette();
      persistActiveAttempt();
    });
    $("btnClearResponse").addEventListener("click", () => {
      const att = state.activeAttempt;
      const q = att.questions[att.currentIndex];
      if (q.type === "code") att.answers[q.id] = q.starterCode || "";
      else delete att.answers[q.id];
      renderQuestion();
      renderPalette();
      persistActiveAttempt();
    });
    $("btnPrevQ").addEventListener("click", () => {
      if (state.activeAttempt.currentIndex > 0) {
        state.activeAttempt.currentIndex -= 1;
        renderQuestion();
        renderPalette();
        persistActiveAttempt();
      }
    });
    $("btnNextQ").addEventListener("click", async () => {
      const att = state.activeAttempt;
      if (att.currentIndex < att.questions.length - 1) {
        att.currentIndex += 1;
        renderQuestion();
        renderPalette();
        persistActiveAttempt();
      } else {
        const ok = await showConfirm("Submit Exam?", "You have reached the last question. Do you want to finish and submit now?", "Submit Exam");
        if (ok) finalizeExam("SUBMITTED_CLEAN");
      }
    });
    $("btnSubmitExam").addEventListener("click", async () => {
      const ok = await showConfirm("Finish & Submit Exam?", "Once submitted, you cannot change your answers.", "Finish & Submit");
      if (ok) finalizeExam("SUBMITTED_CLEAN");
    });
    $("btnToggleLockInfo").addEventListener("click", () => {
      toast("Active Shields: Copy/Paste OFF • Burst-Typing Detection ON • Auto-Save ON • AI Cam Ready", "success");
    });

    // Result actions
    $("btnPrintResult").addEventListener("click", () => window.print());
    $("btnGoToReports").addEventListener("click", () => switchView("reports"));
    $("btnBackToLobbyAfterResult").addEventListener("click", () => switchView("lobby"));

    // Teacher Studio
    $("tQType").addEventListener("change", (e) => {
      const t = e.target.value;
      $("tMcqFields").classList.toggle("hidden", t !== "mcq");
      $("tShortFields").classList.toggle("hidden", t !== "short");
      $("tCodeFields").classList.toggle("hidden", t !== "code");
    });
    $("btnAddDraftQ").addEventListener("click", () => {
      const type = $("tQType").value;
      const prompt = $("tQPrompt").value.trim();
      const marks = Math.max(1, Number($("tQMarks").value) || 10);
      const emoji = $("tQEmoji").value.trim();
      if (!prompt) {
        toast("Enter question text first.", "warning");
        return;
      }
      const q = { id: `q-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, type, prompt, marks };
      if (emoji) q.emoji = emoji;
      if (type === "mcq") {
        const opts = [0, 1, 2, 3].map((i) => $(`tOpt${i}`).value.trim()).filter(Boolean);
        if (opts.length < 2) {
          toast("Provide at least 2 options for an MCQ.", "warning");
          return;
        }
        q.options = opts;
        q.correctIndex = Math.min(Number($("tCorrectIdx").value) || 0, opts.length - 1);
      } else if (type === "short") {
        const raw = $("tShortKeywords").value.trim();
        q.keywords = raw ? raw.split(",").map((k) => k.trim()).filter(Boolean) : [];
      } else if (type === "code") {
        q.starterCode = $("tCodeStarter").value;
        q.fnName = "solve";
        try {
          q.tests = JSON.parse($("tCodeTests").value || "[]");
        } catch {
          toast("Test Cases JSON is invalid.", "danger");
          return;
        }
      }
      state.draftQuestions.push(q);
      $("tQPrompt").value = "";
      $("tQEmoji").value = "";
      [0, 1, 2, 3].forEach((i) => ($(`tOpt${i}`).value = ""));
      renderDraftQuestions();
      toast(`Added question #${state.draftQuestions.length} to draft.`, "success");
    });

    $("btnPublishExam").addEventListener("click", () => {
      const title = $("tExamTitle").value.trim();
      const code = ($("tExamCode").value.trim() || `EX${Math.floor(100 + Math.random() * 899)}`).toUpperCase();
      if (!title) { toast("Please enter an Exam Title.", "warning"); return; }
      if (!state.draftQuestions.length) { toast("Add at least 1 question before publishing.", "warning"); return; }
      const newExam = {
        id: `exam-${Date.now()}`,
        code,
        title,
        mode: $("tExamMode").value,
        durationMins: Math.max(1, Number($("tExamDuration").value) || 10),
        maxStrikes: Math.max(1, Number($("tExamStrikes").value) || 3),
        shuffleQuestions: $("tShuffleQ").checked,
        shuffleOptions: $("tShuffleOpt").checked,
        allowAudio: $("tAllowAudio").checked,
        description: $("tExamDesc").value.trim() || "Custom proctored exam created in Teacher Studio.",
        questions: state.draftQuestions.slice()
      };
      state.exams.unshift(newExam);
      saveExams();
      state.draftQuestions = [];
      $("tExamTitle").value = "";
      $("tExamCode").value = "";
      $("tExamDesc").value = "";
      renderDraftQuestions();
      renderTeacherExams();
      toast(`Published "${title}" with code ${code}!`, "success");
    });

    $("btnExportExamsJson").addEventListener("click", () => {
      downloadFile("examguard-exams.json", JSON.stringify(state.exams, null, 2), "application/json");
    });
    $("importExamsInput").addEventListener("change", (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(reader.result);
          if (!Array.isArray(parsed)) throw new Error("Expected array of exams.");
          state.exams = parsed;
          saveExams();
          renderTeacherExams();
          toast("Imported exams successfully!", "success");
        } catch (err) {
          toast(`Import failed: ${err.message}`, "danger");
        }
      };
      reader.readAsText(file);
      e.target.value = "";
    });
    $("btnResetDemoData").addEventListener("click", async () => {
      const ok = await showConfirm("Reset Demo Exams?", "This restores the default Class 1, Class 10, and CS exams.", "Reset");
      if (!ok) return;
      state.exams = structuredClone(window.DEFAULT_EXAMS);
      saveExams();
      renderTeacherExams();
      toast("Demo exams restored.", "success");
    });

    // Reports export/clear
    $("btnExportCsv").addEventListener("click", () => {
      if (!state.reports.length) { toast("No reports to export.", "warning"); return; }
      const header = ["Student", "Roll", "Exam", "Code", "Percent", "Score", "Total", "Integrity", "Violations", "Strikes", "Status", "SubmittedAt"];
      const rows = state.reports.map((r) =>
        [
          r.studentName, r.studentRoll, r.examTitle, r.examCode,
          r.percent, r.scoreEarned, r.scoreTotal, r.integrity,
          r.violationsCount, r.strikes, r.status, r.submittedAt
        ].map((v) => `"${String(v).replace(/"/g, '""')}"`).join(",")
      );
      downloadFile("examguard-proctor-reports.csv", [header.join(","), ...rows].join("\n"), "text/csv");
    });
    $("btnClearReports").addEventListener("click", async () => {
      const ok = await showConfirm("Clear All Reports?", "All locally saved student audit reports will be deleted.", "Clear All");
      if (!ok) return;
      state.reports = [];
      saveReports();
      renderReports();
      toast("Reports cleared.", "warning");
    });

    // Mettl Guide Modal
    $("openMettlGuideBtn").addEventListener("click", () => $("mettlModal").classList.remove("hidden"));
    $("closeMettlModal").addEventListener("click", () => $("mettlModal").classList.add("hidden"));
    $("mettlModal").addEventListener("click", (e) => {
      if (e.target === $("mettlModal")) $("mettlModal").classList.add("hidden");
    });
  }

  function downloadFile(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  // ==================== BOOT ====================
  loadData();
  bindEvents();
  renderLobby();
  renderResumeBanner();
  updateCloudPill();
  cloud.readyPromise.then(async () => {
    updateCloudPill();
    if (cloud.connected) {
      const cloudExams = await cloud.fetchPublishedExams();
      if (cloudExams && cloudExams.length) {
        const locals = state.exams.filter((e) => e.source !== "cloud");
        state.exams = [...cloudExams, ...locals];
        renderLobby();
      }
    }
  });
})();
