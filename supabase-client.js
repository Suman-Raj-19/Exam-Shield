/*
 * Exam-Shield Cloud Backend Client (Supabase)
 * Works gracefully in Local Mode when no Supabase project URL/key is configured.
 * Configure via the in-app Cloud Settings panel OR copy supabase/config.example.js -> supabase-config.js.
 *
 * SECURITY: Only ever use the public anon / publishable key in browser code — NEVER service_role!
 */
(function () {
  const CFG_KEY = "examguard_supabase_cfg_v1";

  class CloudBackend {
    constructor() {
      this.config = this._loadConfig();
      this.session = null; // { access_token, user, profile }
      this.connected = false;
      this.readyPromise = this._init();
    }

    _loadConfig() {
      if (window.EXAMGUARD_SUPABASE_CONFIG && window.EXAMGUARD_SUPABASE_CONFIG.url && window.EXAMGUARD_SUPABASE_CONFIG.anonKey) {
        return {
          url: window.EXAMGUARD_SUPABASE_CONFIG.url.replace(/\/+$/, ""),
          anonKey: window.EXAMGUARD_SUPABASE_CONFIG.anonKey.trim()
        };
      }
      try {
        const saved = JSON.parse(localStorage.getItem(CFG_KEY));
        if (saved && saved.url && saved.anonKey) {
          return {
            url: String(saved.url).replace(/\/+$/, ""),
            anonKey: String(saved.anonKey).trim()
          };
        }
      } catch {
        // ignore
      }
      return null;
    }

    saveConfig(url, anonKey) {
      const cleanUrl = String(url || "").trim().replace(/\/+$/, "");
      const cleanKey = String(anonKey || "").trim();
      if (!cleanUrl || !cleanKey) {
        this.config = null;
        this.session = null;
        this.connected = false;
        localStorage.removeItem(CFG_KEY);
        return { ok: true, mode: "local" };
      }
      if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(cleanUrl)) {
        return { ok: false, error: "URL should look like https://your-project-ref.supabase.co" };
      }
      if (/service_role/i.test(cleanKey)) {
        return { ok: false, error: "Never paste a service_role key in browser code! Use the anon / publishable key." };
      }
      this.config = { url: cleanUrl, anonKey: cleanKey };
      localStorage.setItem(CFG_KEY, JSON.stringify(this.config));
      return { ok: true, mode: "cloud" };
    }

    isConfigured() {
      return Boolean(this.config && this.config.url && this.config.anonKey);
    }

    _headers(useAuth = true) {
      const h = {
        apikey: this.config.anonKey,
        "Content-Type": "application/json"
      };
      if (useAuth && this.session && this.session.access_token) {
        h.Authorization = `Bearer ${this.session.access_token}`;
      } else {
        h.Authorization = `Bearer ${this.config.anonKey}`;
      }
      return h;
    }

    async _init() {
      if (!this.isConfigured()) {
        this.connected = false;
        return;
      }
      try {
        const res = await fetch(`${this.config.url}/rest/v1/exams?select=id&limit=1`, {
          headers: this._headers(false)
        });
        this.connected = res.ok;
      } catch {
        this.connected = false;
      }
    }

    async testConnection() {
      if (!this.isConfigured()) return { ok: false, error: "Supabase URL and Publishable/Anon key not configured." };
      try {
        const res = await fetch(`${this.config.url}/rest/v1/exams?select=id&limit=1`, {
          headers: this._headers(false)
        });
        if (!res.ok) {
          const text = await res.text();
          this.connected = false;
          return { ok: false, error: `HTTP ${res.status}: ${text.slice(0, 140)} (Did you run supabase/schema.sql?)` };
        }
        this.connected = true;
        return { ok: true };
      } catch (err) {
        this.connected = false;
        return { ok: false, error: err.message || "Network error reaching Supabase." };
      }
    }

    async signInTeacher(email, password) {
      if (!this.isConfigured()) return { ok: false, error: "Configure Supabase first." };
      try {
        const res = await fetch(`${this.config.url}/auth/v1/token?grant_type=password`, {
          method: "POST",
          headers: { apikey: this.config.anonKey, "Content-Type": "application/json" },
          body: JSON.stringify({ email, password })
        });
        const data = await res.json();
        if (!res.ok || !data.access_token) {
          return { ok: false, error: data.error_description || data.msg || "Invalid credentials." };
        }
        this.session = { access_token: data.access_token, user: data.user, profile: null };
        const profRes = await fetch(`${this.config.url}/rest/v1/profiles?id=eq.${data.user.id}&select=id,full_name,role`, {
          headers: this._headers(true)
        });
        if (profRes.ok) {
          const rows = await profRes.json();
          this.session.profile = rows[0] || null;
        }
        return { ok: true, session: this.session };
      } catch (err) {
        return { ok: false, error: err.message || "Sign-in failed." };
      }
    }

    signOut() {
      this.session = null;
    }

    async fetchPublishedExams() {
      if (!this.connected) return null;
      const res = await fetch(
        `${this.config.url}/rest/v1/exams?is_published=eq.true&select=id,code,title,description,mode,duration_mins,max_strikes,shuffle_questions,shuffle_options,allow_audio,exam_questions(id,sort_order,type,prompt,emoji,marks,options,fn_name,starter_code,public_tests)&order=created_at.desc`,
        { headers: this._headers(false) }
      );
      if (!res.ok) return null;
      const rows = await res.json();
      return rows.map((r) => ({
        id: r.id,
        code: r.code,
        title: r.title,
        description: r.description,
        mode: r.mode,
        durationMins: r.duration_mins,
        maxStrikes: r.max_strikes,
        shuffleQuestions: r.shuffle_questions,
        shuffleOptions: r.shuffle_options,
        allowAudio: r.allow_audio,
        source: "cloud",
        questions: (r.exam_questions || [])
          .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0))
          .map((q) => ({
            id: q.id,
            type: q.type,
            marks: q.marks,
            prompt: q.prompt,
            emoji: q.emoji || undefined,
            options: q.options || undefined,
            fnName: q.fn_name || undefined,
            starterCode: q.starter_code || undefined,
            tests: q.public_tests || undefined
          }))
      }));
    }

    async uploadSubmission(report) {
      if (!this.connected || !report.cloudExamId) return { ok: false, reason: "local_only" };
      try {
        const subRes = await fetch(`${this.config.url}/rest/v1/exam_submissions`, {
          method: "POST",
          headers: { ...this._headers(Boolean(this.session)), Prefer: "return=representation" },
          body: JSON.stringify({
            exam_id: report.cloudExamId,
            student_user_id: this.session && this.session.user ? this.session.user.id : null,
            student_name: report.studentName,
            student_roll: report.studentRoll,
            exam_code: report.examCode,
            score_earned: report.scoreEarned,
            score_total: report.scoreTotal,
            percent: report.percent,
            answered_count: report.answeredCount,
            total_questions: report.totalQuestions,
            integrity: report.integrity,
            strikes: report.strikes,
            max_strikes: report.maxStrikes,
            violations_count: report.violationsCount,
            status: report.status,
            time_taken_secs: report.timeTakenSecs,
            review: report.review || []
          })
        });
        if (!subRes.ok) {
          return { ok: false, error: await subRes.text() };
        }
        const [inserted] = await subRes.json();
        if (inserted && report.incidents && report.incidents.length) {
          const payload = report.incidents.map((i) => ({
            submission_id: inserted.id,
            type: i.type,
            message: i.message,
            severity: i.severity || "warning",
            penalty: i.penalty || 0,
            snapshot_data_url: i.snapshot || null,
            occurred_at: i.timestamp
          }));
          await fetch(`${this.config.url}/rest/v1/proctor_incidents`, {
            method: "POST",
            headers: this._headers(Boolean(this.session)),
            body: JSON.stringify(payload)
          });
        }
        return { ok: true, id: inserted ? inserted.id : null };
      } catch (err) {
        return { ok: false, error: err.message };
      }
    }

    async fetchTeacherReports() {
      if (!this.connected || !this.session) return null;
      const res = await fetch(
        `${this.config.url}/rest/v1/exam_submissions?select=*,exams(title,mode),proctor_incidents(type,message,severity,penalty,snapshot_data_url,occurred_at)&order=submitted_at.desc&limit=200`,
        { headers: this._headers(true) }
      );
      if (!res.ok) return null;
      const rows = await res.json();
      return rows.map((r) => ({
        id: r.id,
        examId: r.exam_id,
        examTitle: (r.exams && r.exams.title) || r.exam_code,
        examCode: r.exam_code,
        mode: (r.exams && r.exams.mode) || "school",
        studentName: r.student_name,
        studentRoll: r.student_roll,
        scoreEarned: r.score_earned,
        scoreTotal: r.score_total,
        percent: r.percent,
        answeredCount: r.answered_count,
        totalQuestions: r.total_questions,
        integrity: r.integrity,
        strikes: r.strikes,
        maxStrikes: r.max_strikes,
        violationsCount: r.violations_count,
        status: r.status,
        timeTakenSecs: r.time_taken_secs,
        submittedAt: r.submitted_at,
        review: r.review || [],
        source: "cloud",
        incidents: (r.proctor_incidents || []).map((i) => ({
          type: i.type,
          message: i.message,
          severity: i.severity,
          penalty: i.penalty,
          snapshot: i.snapshot_data_url || null,
          timestamp: i.occurred_at
        }))
      }));
    }
  }

  window.CloudBackend = CloudBackend;
})();
