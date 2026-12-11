# QuizMania architecture

## 1. Assessment of the existing system

Two files were supplied.

**QuizMania (`QuizMania.html` + `QuizMania.css`).** A single-page site with hash routing and these pages: Home, Categories, Quizzes, Quiz, Study Room (flip cards and a 25-minute focus timer), Become a Tutor, Search, Leaderboard, Profile, and Login/Sign up. It has 6 subjects with 5 questions each.

| Problem | Effect |
|---|---|
| Accounts and passwords stored in plain text in `localStorage` | No real security; any script on the page can read them |
| Scores written by the browser | Anyone can edit their own points |
| Leaderboard seeded with invented players | Fake data on a public page |
| No server | Nothing is shared between devices, and all data is lost when browser storage is cleared |
| A background image path pointing outside the project | The image does not load |

Reusable parts: the brand (name, navy and blue colours, tagline), the page set, the subject questions, the Study Room ideas, the tutor application and the hash-router pattern.

**PHMD 111 study guide (`nana_project.html`).** A static question bank: 199 multiple-choice questions in 6 topics, with the correct options marked and worked explanations. It has search, a topic filter, jump-to-question and a self-test mode.

- **Data problem:** questions 20 and 111 each mark two options as correct. Both answers are kept as accepted, and the explanation for question 20 notes the flaw.
- **Reusable parts:** all of the content, and the study features. These became the Study Room in the new application.

**What was preserved:**

- Every original page has a working counterpart: Home, Practice banks (replacing Categories and Quizzes), quizzes, Study Room, Become a Tutor, Search, Leaderboard, Profile, and login and sign-up.
- All 229 original questions are kept.
- The PHMD 111 features are kept: search, topic filter, jump to question, self-test mode and explanations.

**What was removed, and why:**

- **Seeded fake leaderboard players.** The requirements forbid fake data.
- **Passwords in `localStorage`.** This was a security defect.

## 2. Technology choices

| Concern | Choice | Reason |
|---|---|---|
| Server | Node.js 22.13+, `node:http` | Keeps the existing JavaScript stack, with no framework dependency |
| Database | SQLite through `node:sqlite` (WAL mode), with full-text search via FTS5 | Nothing extra to install or run. Transactions, foreign keys and triggers are enforced. All SQL lives in `db.js`, the services and `migrations/`, which keeps a later move to PostgreSQL contained |
| File storage | Local folder, files stored under random keys | Isolated in `services/storage.js`, so it can be replaced by S3-compatible storage |
| Document text | Extractors for PDF, DOCX and PPTX written for this project | Avoids heavy dependencies. Page, slide and section locations are preserved |
| Retrieval for AI | SQLite FTS5 with BM25 ranking over material chunks | Works without an embeddings provider; it can be upgraded to vector search later |
| AI | Provider interface (`services/ai/provider.js`) with Anthropic and OpenAI-compatible transports | No vendor is hard-coded. Timeouts, retries, usage records and a daily allowance per user are built in |
| Frontend | Plain HTML, CSS and ES modules | Matches the original QuizMania, with no build step and no UI framework |

## 3. System design

```
Browser (public/)  ──HTTPS──▶  app.js pipeline ──▶ routes/* ──▶ services/* ──▶ db.js (SQLite) / storage.js (files)
                                    │                                 │
                                    │                                 └──▶ jobs.js (durable queue in SQLite) ──▶ extract/*, ai/features.js ──▶ ai/provider.js ──▶ AI API
                                    └─ security headers, CSRF check, session lookup, rate limits, validation, central error handler
```

### Request pipeline (`server/app.js`)

Every request passes through these steps in order:

1. **Security headers.** A strict Content-Security-Policy with no inline scripts or styles, `X-Frame-Options`, `nosniff`, and HSTS in production.
2. **CSRF check.** Requests that change data must carry `X-Requested-With: quizmania`. If an `Origin` header is present, it must match the host.
3. **General rate limit.** 600 requests per minute per IP address.
4. **Session lookup.** The session cookie is HttpOnly and SameSite=Lax. Its token is stored only as a SHA-256 hash.
5. **Routing.** Route-specific guards and rate limits are applied, and request bodies are validated.
6. **Error handling.** Every error becomes the same JSON shape (`{ error: { code, message, details } }`). Unexpected errors are logged with a request ID, and no internal details are returned to the browser.

### Background jobs (`server/services/jobs.js`)

Jobs are stored in the `jobs` table and handled by the following rules.

| Situation | What happens |
|---|---|
| A job is created | An idempotency key stops the same job from being queued twice |
| Temporary failure (timeout, 429, 5xx) | Retried with exponential backoff |
| Permanent failure (bad input, invalid AI output) | Not retried |
| Final failure | A hook records the reason on the material, exam or resource, so the user sees it |
| Server restarts while a job is running | The job is queued again at start-up |

### Document pipeline

1. **Upload checks.** The file type is detected from its content, not its name. Empty and oversized files are rejected. A file that is already in the course is reported as a duplicate (SHA-256 per course).
2. **Storage.** The original file is stored under a random key, and the material is saved with the status `uploaded`, then `queued`.
3. **Processing job.**
   - The file's integrity is checked against its hash.
   - Text is extracted.
   - The text is split into chunks of about 1,400 characters. Each chunk keeps its location ("Page 3", "Slide 7" or "Section 2").
   - Learning items are identified with rules: headings, definitions, formulas, examples, learning objectives and tables.
   - The status becomes `completed`, or `failed` with a reason.
4. **Other file types.** Images, audio and video are stored but marked as having no extractable text. They are never silently dropped.
5. **Deletion.** Deleting a material is a soft delete. The stored file is purged after 7 days.

### Examination engine

**Snapshots.** Exams copy their questions into the `questions` table. Later edits to a question bank therefore never change past results.

**Timing.**

- Starting an attempt records `started_at` and `deadline_at` on the server.
- Every read of an attempt, and a sweep every 30 seconds, submits expired attempts with `submit_reason = 'time_expired'`.
- Answers are accepted for 5 seconds after the deadline, to allow for requests already on their way.

**Saving answers.**

- Each answer is saved with an idempotent upsert.
- The browser keeps a backup of unsaved answers in `localStorage` and retries with backoff when the network fails.
- When the page reloads, the attempt resumes with its saved answers.

**Submission.**

- Submission runs in a transaction and is idempotent. Two submits at the same moment produce one result.
- Database triggers make a submitted attempt immutable: its answers cannot change, and its final results cannot be edited.

**Answer keys** are never sent to the browser before the attempt is submitted.

### Marking

**Deterministic marking (no AI):**

| Question type | How it is marked |
|---|---|
| Multiple choice | Accepted option indexes; optional negative marking |
| True or false | Exact value; optional negative marking |
| Fill in the blank | Normalised comparison with the accepted answers |
| Numerical | Within a tolerance; formats like `1.25 × 10^-2` are accepted |
| Matching | Partial credit for each correct pair |

**Written answers** (short answer, long answer, essay, problem solving and programming) are handled like this:

- With AI enabled, they are marked by the AI against the model answer and the rubric. The result is labelled "AI-assisted marking", and the mark is checked to be within the allowed range.
- Without AI, they stay "Not marked yet". The student sees the model answer and the marking guide.

Results always show which marking method was used for each question.

### AI subsystem

**Isolation.** AI is called only from `services/ai/*`. If no provider is configured, AI endpoints return `503 ai_disabled` and nothing else is affected.

**Examination generation:**

1. Text chunks are retrieved from the selected materials. They are passed inside `<source id="C…">` blocks, and the system prompt tells the model to treat them as data and never follow instructions inside them.
2. The model must return JSON. Every question is validated before it is saved:
   - the structure is correct for its type;
   - the answer key is consistent with the question;
   - multiple-choice options are distinct, and "all/none of the above" is rejected as ambiguous;
   - a numerical answer must match its own `calculation`;
   - the difficulty label must match the requested difficulty;
   - no near-duplicate questions are allowed (Jaccard similarity ≥ 0.8);
   - source references must point to chunks that were actually supplied;
   - support must be "direct" or "inferred".
3. Malformed output gets one corrective retry. If questions are missing after validation, one more round tries to replace them.
4. If fewer questions pass than were requested, the exam says so ("Generated 7 of 10…"). If generation fails, the reason is shown and the student's materials are untouched.

**Marks allocation** is set by the user for each question type. The AI's own marks are ignored.

**Study assistant:**

- It retrieves the best-matching passages from the student's materials.
- It cites sources as `[C12]`. Citations to sources that were not supplied are removed before the reply is shown.
- Answers without citations are labelled as general knowledge.
- The question and the reply are stored together only when the reply succeeds, so a retry never creates duplicates.

**Learning resources:**

- Each resource type has its own JSON schema, and the output is validated against it.
- Source references are kept with each item.
- Students can edit, regenerate and export (Markdown) a resource.
- Audio lessons are played by the browser's built-in speech; no audio provider is used.
- **Video is not generated.** No video provider was chosen, and the app does not pretend to have one.

**Usage.** Every AI call is recorded in `ai_usage` with tokens, latency and any error. Each user has a daily limit of AI requests.

### Leaderboard rules

These rules are enforced by the server and published on the Leaderboard page:

- 10 points for each correct objective answer, on the first attempt at an exam only.
- An exam needs at least 5 objective questions to earn points.
- A question-bank question earns points only the first time you answer it correctly.
- At most 300 exam points per day.
- Winning a challenge earns 20 points.

Points are stored as unique `score_events`, so the same event can never be counted twice. Leaderboards are ranked by SQL window functions and paginated, and they respect each user's privacy setting.

## 4. Database

The schema is in `server/migrations/001_initial.sql`. The main entities are:

| Area | Tables |
|---|---|
| Users | users, user_settings, sessions, email_tokens |
| Files and materials | files, courses, topics, materials, material_chunks (+ chunks_fts full-text index), content_items |
| Question banks | banks, bank_topics, bank_questions |
| Examinations | exams, exam_sections, questions, attempts, attempt_answers, question_results |
| Scoring | score_events, user_achievements |
| Social | friendships, challenges |
| Notes and goals | goals, notebook_folders, notebooks, notebook_pages, page_versions, page_materials |
| AI | ai_conversations, ai_messages, generated_resources, ai_usage |
| System | jobs, notifications, activities, tutor_applications, audit_logs |

Rules built into the schema:

- **Foreign keys** with cascades. Deleting an account removes all of its rows, and the route also deletes its stored files.
- **Unique constraints** where duplicates must not happen: duplicate material per course, one open attempt per exam and user, one friendship per pair (an expression index), and score events.
- **CHECK constraints** on every status and enum column.
- **Immutability triggers** on submitted attempts and final results.

## 5. Security summary

- **Passwords.** scrypt with a per-user salt. A dummy hash runs for unknown emails, so response timing does not reveal which accounts exist.
- **Login protection.** The account locks after 5 failures in a row. Login is also rate-limited per IP address and per email.
- **Email tokens** (verification and reset) are single-use, hashed and expire. A password reset revokes every session.
- **Data isolation.** Every query is scoped to the user who owns the data. Another user's IDs return 404, so they cannot be probed.
- **Uploads.** Content is sniffed, files are stored under random keys and size limits apply. ZIP-based files have a zip-bomb guard. Files are downloaded with a sandboxed Content-Security-Policy.
- **No inline code.** The frontend escapes every interpolated value by default (`html` tag template). Rich content from question banks is sanitised on the server when imported and again in the browser.
- **Logging and secrets.** Logs redact password, token, cookie and key fields. Secrets come only from environment variables. Security events (registration, logins, lockouts, resets, role changes, account deletion) are written to `audit_logs`.

## 6. Testing strategy

Run `npm test`. The suite has 35 tests in 4 files:

| File | What it covers |
|---|---|
| `unit.test.js` | Validators, arithmetic checking, every marking rule, the sanitiser, extraction from real DOCX, PPTX and PDF fixtures (including PDFs exported by LibreOffice), file sniffing and JSON extraction |
| `api.test.js` | Registration, login and logout, email verification and password reset through the outbox, brute-force lockout, CSRF, security headers, path traversal, isolation between users on every resource type, the upload pipeline, the examination engine (resume, persistence, concurrent duplicate submit, edits after submission, immutability triggers, server-side expiry, negative marking), leaderboard rules, friends, privacy, challenges, notebooks, AI-disabled behaviour, account deletion and health checks |
| `ai.test.js` | Uses a scripted fake provider to test: rejection of invalid generated questions, source attribution, corrective retry, permanent and temporary outages, AI marking with range checks and prompt injection in student answers, assistant citations, and resource generate, edit, export and regenerate |
| `failure.test.js` | A server restart while a job is running and while an attempt is open |

The user interface was also checked in Chrome with a full walkthrough. It used a local fake OpenAI-compatible server and ran on desktop and mobile widths. No console errors or Content-Security-Policy violations were reported.

## 7. Scaling path

The 100,000-concurrent-user target needs infrastructure that was not tested here. The current build runs as one process with SQLite, which suits a single server serving one institution. Moving to more servers takes these steps:

1. **Database.** Move to PostgreSQL by porting `migrations/*.sql` and keeping the service SQL. FTS5 maps to `tsvector`. Use connection pooling, for example PgBouncer.
2. **Files.** Replace `services/storage.js` with S3-compatible object storage, and serve static files through a CDN.
3. **Shared counters.** Move rate-limit counters (`http/rateLimit.js`) into Redis.
4. **Workers.** Run job workers as separate processes, and claim jobs with `SELECT … FOR UPDATE SKIP LOCKED`.
5. **Scale out.** The application servers are already stateless (sessions live in the database), so more instances can run behind a load balancer.
6. **Load-test before launch.** Test the exam-answer path, which is the hottest write path, and the dashboard queries.

## 8. Roadmap

| Status | Work |
|---|---|
| Done in this build | All modules A–M, at the scope described above |
| Next | Moderator review queue for written answers when AI is off; study groups; OCR for scanned PDFs and transcription for audio (both need a provider decision); vector retrieval; PostgreSQL migration; mobile apps against the existing versioned API |

## 9. Main risks

- **Quality of AI questions.** The structural checks cannot prove factual correctness. That is why every question shows its sources and whether it is "direct" or "inferred".
- **PDF extraction.** Unusual encodings, scanned PDFs and PDFs with fonts that have no text mapping produce little or no text. This is reported to the user with a clear message.
- **SQLite write concurrency.** SQLite has a single writer. This is fine for one institution; follow the scaling path for more.
- **Email deliverability.** It depends on the SMTP provider and DNS records (SPF, DKIM).
