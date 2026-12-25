# Exam-Shield (ExamGuard)

A **Mettl-style online exam & anti-cheat proctoring platform** designed for every student — from **Class 1 kids** to **College / CS coding students**. Works out-of-the-box in Local Mode (zero build step) and connects to **Supabase** for cloud exams, teacher auth, and synced audit logs.

## Features

### Anti-Cheat & Security Shields (`proctor.js`)
- **Copy / Cut / Paste / Drag-Drop Blocked** (`copy`, `cut`, `paste`, `beforeinput`, `drop`)
- **Right-Click & Text Selection Disabled** inside exam questions
- **Keyboard Shortcut & DevTools Shield:** `Ctrl/Cmd+C/V/X/S/P/U`, `Ctrl/Cmd+Shift+I/J/C`, `F12`
- **PrintScreen / Screenshot Blur Shield** with violation strike
- **Fullscreen Lockdown & Tab-Switch / Window Blur Detection**
- **Typing-Burst Anomaly Detection:** flags sudden large text injections (+45 chars in a single event)
- **Auto-Save & Resume:** saves progress every 5 seconds & on every answer; logs `PAGE_RELOAD_DETECTED` if resumed after a refresh
- **Custom In-App Confirmation Modal:** eliminates browser `confirm()` dialogs that trigger false focus-loss strikes
- **Dynamic Roll-ID Watermark** across the exam window
- **Teacher PIN Gate** (SHA-256 hashed; default demo PIN: `1234`, changeable in Teacher Studio)

### AI Webcam & Audio Proctoring (`ai-proctor.js`)
- Runs **100% locally in the browser** (zero API cost)
- Uses native **`FaceDetector` API** (Chromium) with a lightweight Canvas skin-cluster fallback (Safari/Firefox)
- Detects **No Face**, **Multiple Faces (2+)**, and **Camera Covered / Too Dark**
- Optional **Microphone Noise Monitor** (Web Audio API) to flag loud background talking
- **Automatic Violation Evidence Snapshots:** captures a compressed JPEG thumbnail on strikes & AI anomalies and displays them inside the **Evidence Gallery** on the Result & Proctor Reports screen

### Adaptive Student Modes (`questions.js`)
- **Class 1–5 (Junior — `JR101`):** Big colorful buttons, emoji prompts, Audio Read-Aloud
- **Class 6–12 (School — `SC202`):** MCQs + typed Short Answer (keyword-assisted auto-grading)
- **College / CS (`CS301`):** DSA/OS/SQL MCQs + locked **JavaScript Coding Editor** with a sandboxed **Web Worker** test-case runner (timeout-protected against infinite loops)

### Optional Supabase Cloud Backend (`supabase/schema.sql` + `supabase-client.js`)
- Full Postgres schema with **Row Level Security (RLS)** on every table, explicit `TO anon` / `TO authenticated` clauses, `(select auth.uid())` caching, and **separated locked `exam_answer_keys`** so students cannot read correct answers
- Connect from **Teacher Studio → Supabase Cloud Backend** (or copy `supabase/config.example.js` → `supabase-config.js`) using only your **Publishable / Anon key** — never `service_role`

## Quick Start (Local)

```bash
python3 -m http.server 8080
```
Open `http://localhost:8080` in Chrome/Edge/Safari (`localhost` enables webcam & mic permissions).

- **Teacher Studio / Proctor Reports default PIN:** `1234`
- **Sample Exam Codes:** `JR101`, `SC202`, `CS301`

## Connect Your Own Supabase Project (Optional)

1. Create a free Supabase project dedicated to Exam-Shield.
2. Open **SQL Editor** and run [supabase/schema.sql](supabase/schema.sql).
3. Create a teacher user in **Authentication → Users**, then promote them:
   ```sql
   update public.profiles set role = 'teacher' where id = '<your-user-uuid>';
   ```
4. Open Exam-Shield → **Teacher Studio** (PIN `1234`) → **Supabase Cloud Backend**, paste your **Project URL** and **Publishable / Anon Key**, and click **Save & Test**.

## Honest Note on Browser vs Desktop App
A web app strongly blocks copy-paste, shortcuts, tab-switching, and AI-detected webcam violations inside the browser. For OS-level lockdown (blocking system `Alt+Tab`, dual monitors, or virtual machines like **Mettl Secure Browser**), wrap this frontend inside **Electron / Tauri Kiosk Mode**.
