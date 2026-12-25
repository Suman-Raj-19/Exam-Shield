/*
 * ExamGuard Main Application Logic
 * Supports Junior (Class 1-5), School (Class 6-12), and CS Student modes
 * with Teacher Studio, Proctor Reports, and sandboxed JS Coding Test Runner.
 */
(() => {
  const STORAGE_EXAMS = "examguard_exams_v1";
  const STORAGE_REPORTS = "examguard_reports_v1";

  const state = {
    exams: [],
    reports: [],
    filter: "all",
    currentView: "lobby",
    student: { name: "", roll: "", grade: "all" },
    selectedExam: null,
    activeAttempt: null,
    proctor: null,
    timerHandle: null,
    camTimerHandle: null,
    webcamEnabled: false,
    draftQuestions: [],
    lastResultReport: null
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
    const d = new Date(iso);
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  }

  function formatDateTime(iso) {
    const d = new Date(iso);
    return d.toLocaleString([], {
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit"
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
    setTimeout(() => el.remove(), 3200);
  }

  // ==================== STORAGE ====================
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

  function updateStats() {
    $("statExamsCount").textContent = state.exams.length;
    $("statSubmissionsCount").textContent = state.reports.length;
    $("reportsCountBadge").textContent = state.reports.length;
  }

  // ==================== NAVIGATION ====================
  function switchView(name) {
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

    if (name === "lobby") renderLobby();
    if (name === "teacher") renderTeacherExams();
    if (name === "reports") renderReports();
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
                <span class="code-tag">${esc(ex.code)}</span>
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
    $("precheckCamBox").classList.add("hidden");
    $("webcamStatusIcon").textContent = "○";
    $("webcamStatusText").textContent = "Optional";
    $("launchExamBtn").disabled = true;

    if (state.proctor) {
      state.proctor.stopCamera();
    }
    state.proctor = new window.ProctorEngine({ maxStrikes: exam.maxStrikes });

    switchView("precheck");
  }

  // ==================== VIEW 3: SECURE EXAM ROOM ====================
  async function launchSecureExam() {
    const exam = state.selectedExam;
    if (!exam) return;

    // Prepare shuffled questions & options copy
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
    const marked = {};
    const codeEval = {};
    qs.forEach((q) => {
      if (q.type === "code") answers[q.id] = q.starterCode || "";
    });

    state.activeAttempt = {
      exam,
      questions: qs,
      answers,
      marked,
      codeEval,
      currentIndex: 0,
      startedAt: Date.now(),
      remainingSecs: exam.durationMins * 60
    };

    // Configure Proctor Engine callbacks
    state.proctor.maxStrikes = exam.maxStrikes;
    state.proctor.onWarning = (inc, pState) => {
      toast(`⚠️ ${inc.message}`, "warning");
      updateProctorHud(pState);
    };
    state.proctor.onViolation = (inc, pState) => {
      toast(`🚨 Strike ${pState.strikes}/${pState.maxStrikes}: ${inc.message}`, "danger");
      updateProctorHud(pState);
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

    // Fullscreen + start listeners
    await state.proctor.requestFullscreen();
    state.proctor.start();

    // Webcam PIP
    if (state.webcamEnabled && state.proctor.mediaStream) {
      $("proctorCamPip").classList.remove("hidden");
      state.proctor.attachCameraStream($("examCamVideo"));
      clearInterval(state.camTimerHandle);
      state.camTimerHandle = setInterval(() => {
        $("camPipTime").textContent = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
      }, 1000);
    } else {
      $("proctorCamPip").classList.add("hidden");
    }

    updateProctorHud(state.proctor.getState());
    renderQuestion();
    renderPalette();
    startTimer();
    toast("🛡️ Secure Exam Mode active. Copy-paste & right-click are locked.", "success");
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
            <strong>${esc(i.type.replace(/_/g, " "))}</strong> — ${esc(i.message)}
            <span>${formatClock(i.timestamp)}</span>
          </div>
        `
      )
      .join("");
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
      });
    });
  }

  function renderQuestion() {
    const att = state.activeAttempt;
    const q = att.questions[att.currentIndex];
    const stage = $("questionStage");
    stage.classList.toggle("junior-mode", att.exam.mode === "junior");

    $("qBadgeNumber").textContent = `Question ${att.currentIndex + 1} of ${att.questions.length}`;
    $("qBadgeType").textContent = q.type === "mcq" ? "MCQ" : q.type === "short" ? "SHORT ANSWER" : "CS CODING";
    $("qBadgeMarks").textContent = `${q.marks || 10} pts`;

    const audioBtn = $("btnReadAloud");
    audioBtn.classList.toggle("hidden", !(att.exam.allowAudio && "speechSynthesis" in window));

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
        });
      });
    } else if (q.type === "short") {
      const text = typeof saved === "string" ? saved : "";
      const words = text.trim() ? text.trim().split(/\s+/).length : 0;
      body.innerHTML = `
        ${q.emoji ? `<div class="q-emoji">${esc(q.emoji)}</div>` : ""}
        <p class="q-prompt">${esc(q.prompt)}</p>
        <textarea id="shortAnsInput" class="answer-textarea" placeholder="Type your answer here (paste is strictly blocked)..." spellcheck="true">${esc(text)}</textarea>
        <div class="anti-paste-note">
          <span>🔒 Clipboard paste, cut, copy &amp; drop are disabled</span>
          <span id="shortWordCount">${words} words</span>
        </div>
      `;
      const ta = $("shortAnsInput");
      ta.addEventListener("input", () => {
        att.answers[q.id] = ta.value;
        const wc = ta.value.trim() ? ta.value.trim().split(/\s+/).length : 0;
        $("shortWordCount").textContent = `${wc} words`;
        renderPalette();
      });
    } else if (q.type === "code") {
      const code = typeof saved === "string" ? saved : q.starterCode || "";
      const evalState = att.codeEval[q.id];
      body.innerHTML = `
        <p class="q-prompt">${esc(q.prompt)}</p>
        <div class="code-editor-shell">
          <div class="code-editor-bar">
            <span>💻 JavaScript Editor • Function: <code>${esc(q.fnName || "solve")}</code></span>
            <span>🔒 Paste Blocked</span>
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
        att.answers[q.id] = ed.value;
        renderPalette();
      });
      ed.addEventListener("keydown", (e) => {
        if (e.key === "Tab") {
          e.preventDefault();
          const start = ed.selectionStart;
          const end = ed.selectionEnd;
          ed.value = ed.value.substring(0, start) + "  " + ed.value.substring(end);
          ed.selectionStart = ed.selectionEnd = start + 2;
          att.answers[q.id] = ed.value;
        }
      });
      $("btnResetCode").addEventListener("click", () => {
        ed.value = q.starterCode || "";
        att.answers[q.id] = ed.value;
        delete att.codeEval[q.id];
        $("codeTestOutput").classList.add("hidden");
        renderPalette();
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
    if (!res.ok) {
      return `<div class="test-row fail"><span>Error</span><span>${esc(res.error)}</span></div>`;
    }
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
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();

    const att = state.activeAttempt;
    const pState = state.proctor.getState();
    state.proctor.stop();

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
          detail: attempted
            ? `Your answer: ${q.options[ans]} | Correct: ${q.options[q.correctIndex]}`
            : `Not answered | Correct: ${q.options[q.correctIndex]}`
        });
      } else if (q.type === "short") {
        const text = (ans || "").trim();
        if (text) answeredCount++;
        const keywords = Array.isArray(q.keywords) ? q.keywords : [];
        let pts = 0;
        let detail = "";
        if (!text) {
          detail = "Not answered.";
        } else if (keywords.length) {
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
        review.push({
          prompt: q.prompt,
          type: "Short Answer",
          status: pts >= marks * 0.8 ? "correct" : pts > 0 ? "partial" : "wrong",
          pts,
          marks,
          detail
        });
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
        review.push({
          prompt: q.prompt,
          type: "Coding",
          status: pts === marks ? "correct" : pts > 0 ? "partial" : "wrong",
          pts,
          marks,
          detail
        });
      }
    }

    const percent = total ? Math.round((earned / total) * 100) : 0;
    const report = {
      id: `rep-${Date.now()}`,
      examId: att.exam.id,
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
            <strong>${i.severity === "strike" ? "🚨 STRIKE" : "⚠️ WARNING"} — ${esc(i.type.replace(/_/g, " "))}</strong>
            <div>${esc(i.message)}</div>
            <span>${formatClock(i.timestamp)} • Integrity penalty: -${i.penalty || 0}%</span>
          </div>
        `
        )
        .join("");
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

    switchView("result");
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
        return `
          <tr>
            <td><strong>${esc(r.studentName)}</strong><br><span class="muted xs">${esc(r.studentRoll)}</span></td>
            <td>${esc(r.examTitle)}<br><span class="code-tag">${esc(r.examCode)}</span></td>
            <td><strong>${r.percent}%</strong> (${r.scoreEarned}/${r.scoreTotal})</td>
            <td><strong>${r.integrity}%</strong></td>
            <td>${r.violationsCount} (${r.strikes}/${r.maxStrikes} strikes)</td>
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
    // Nav
    document.querySelectorAll(".nav-btn[data-view]").forEach((b) => {
      b.addEventListener("click", () => switchView(b.dataset.view));
    });
    $("brandHome").addEventListener("click", () => switchView("lobby"));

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
          $("precheckCamMsg").textContent = "Camera Live (Local Only)";
          $("webcamStatusIcon").textContent = "✓";
          $("webcamStatusText").textContent = "Live";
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

    $("launchExamBtn").addEventListener("click", launchSecureExam);

    // Privacy shield resume
    $("resumeExamBtn").addEventListener("click", async () => {
      if (state.proctor) await state.proctor.requestFullscreen();
      $("privacyShield").classList.add("hidden");
    });

    // Exam controls
    $("btnReadAloud").addEventListener("click", () => {
      if (!state.activeAttempt || !("speechSynthesis" in window)) return;
      const q = state.activeAttempt.questions[state.activeAttempt.currentIndex];
      window.speechSynthesis.cancel();
      let speech = q.prompt;
      if (q.type === "mcq") {
        speech += " Options are: " + q.options.map((o, i) => `Option ${i + 1}: ${o}`).join(". ");
      }
      window.speechSynthesis.speak(new SpeechSynthesisUtterance(speech));
    });

    $("btnMarkReview").addEventListener("click", () => {
      const att = state.activeAttempt;
      const q = att.questions[att.currentIndex];
      att.marked[q.id] = !att.marked[q.id];
      renderQuestion();
      renderPalette();
    });

    $("btnClearResponse").addEventListener("click", () => {
      const att = state.activeAttempt;
      const q = att.questions[att.currentIndex];
      if (q.type === "code") att.answers[q.id] = q.starterCode || "";
      else delete att.answers[q.id];
      renderQuestion();
      renderPalette();
    });

    $("btnPrevQ").addEventListener("click", () => {
      if (state.activeAttempt.currentIndex > 0) {
        state.activeAttempt.currentIndex -= 1;
        renderQuestion();
        renderPalette();
      }
    });

    $("btnNextQ").addEventListener("click", () => {
      const att = state.activeAttempt;
      if (att.currentIndex < att.questions.length - 1) {
        att.currentIndex += 1;
        renderQuestion();
        renderPalette();
      } else {
        if (confirm("You reached the last question. Submit your exam now?")) {
          finalizeExam("SUBMITTED_CLEAN");
        }
      }
    });

    $("btnSubmitExam").addEventListener("click", () => {
      if (confirm("Are you sure you want to finish and submit your exam?")) {
        finalizeExam("SUBMITTED_CLEAN");
      }
    });

    $("btnToggleLockInfo").addEventListener("click", () => {
      toast("Active Shields: Copy/Cut/Paste OFF • Right-Click OFF • Fullscreen & Tab Monitor ON", "success");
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
      if (!title) {
        toast("Please enter an Exam Title.", "warning");
        return;
      }
      if (!state.draftQuestions.length) {
        toast("Add at least 1 question before publishing.", "warning");
        return;
      }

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

    $("btnResetDemoData").addEventListener("click", () => {
      if (!confirm("Reset all exams back to default Class 1, Class 10, and CS demos?")) return;
      state.exams = structuredClone(window.DEFAULT_EXAMS);
      saveExams();
      renderTeacherExams();
      toast("Demo exams restored.", "success");
    });

    // Reports export/clear
    $("btnExportCsv").addEventListener("click", () => {
      if (!state.reports.length) {
        toast("No reports to export.", "warning");
        return;
      }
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

    $("btnClearReports").addEventListener("click", () => {
      if (!confirm("Clear all saved proctor reports?")) return;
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
})();
