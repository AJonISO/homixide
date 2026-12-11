# QuizMania

QuizMania is a web application for students. You upload your lecture materials, practise with timed examinations, keep notes and track your progress. It can also use an AI provider for generated examinations, study resources and a study assistant. The AI is optional: without it, courses, uploads, question-bank examinations, notebooks, social features and analytics all keep working.

- **Backend:** Node.js 22.13+ with the built-in SQLite (`node:sqlite`). There are **no npm dependencies**.
- **Frontend:** plain HTML, CSS and JavaScript modules, kept in separate files (`public/index.html`, `public/css/styles.css`, `public/js/…`).
- **Included data:** the original QuizMania subject quizzes (30 questions) and the PHMD 111 question bank (199 questions with worked explanations). Both are imported from the files you supplied.

## Quick start

```bash
# 1. Install Node.js 22.13 or newer (the current LTS works): https://nodejs.org/
# 2. In this folder:
cp .env.example .env        # optional; every setting has a safe default
npm start                   # http://localhost:3000
```

The first start creates `data/quizmania.db`, applies the migrations and imports the question banks. Then:

1. Open http://localhost:3000 and create an account.
2. To make yourself an administrator, run `npm run make-admin -- you@example.com`.

**Email.** If `SMTP_HOST` is not set, verification and password-reset emails are saved in `data/outbox/` as `.eml` files, and in development they are also printed in the terminal. To send real email, set the `SMTP_*` values in `.env`.

**AI.** To turn on AI features, set `AI_PROVIDER` in `.env`:

| Provider | Settings |
|---|---|
| Anthropic | `AI_PROVIDER=anthropic`, `AI_API_KEY=…`, optional `AI_MODEL` |
| OpenAI | `AI_PROVIDER=openai`, `AI_API_KEY=…`, optional `AI_MODEL` |
| Local (Ollama or another OpenAI-compatible server) | `AI_PROVIDER=openai`, `AI_BASE_URL=http://localhost:11434`, `AI_MODEL=llama3.1` |

## Commands

| Command | What it does |
|---|---|
| `npm start` | Runs the server |
| `npm run dev` | Runs the server and restarts it when files change |
| `npm test` | Runs all automated tests (unit, API, AI with a fake provider, restart and failure tests) |
| `npm run migrate` | Applies database migrations |
| `npm run seed` | Imports the bundled question banks again; `npm run seed -- bank.json` imports your own bank |
| `npm run make-admin -- email` | Gives an existing account the administrator role |

## Project layout

```
public/                  Frontend (served as static files)
  index.html             Page shell
  css/styles.css         The only stylesheet (design system + components)
  js/app.js              Router, header, sidebar, session state
  js/api.js, js/ui.js    API client and UI helpers (escaping, dialogs, forms, Markdown)
  js/pages/*.js          One module per screen
server/
  index.js               Start-up, background worker, graceful shutdown
  app.js                 HTTP pipeline: security headers, CSRF, sessions, rate limits, routing, errors
  config.js              Environment variables, validated at start-up
  db.js                  SQLite access, transactions, migration runner
  migrations/*.sql       Database schema
  http/                  Router, validation, errors, rate limiting
  routes/*.js            API endpoints (/api/v1/…)
  services/              Business logic: auth, courses, materials, exams, scoring, notebooks, social, analytics, jobs
  services/extract/      PDF, DOCX, PPTX and text extraction (written for this project; no external libraries)
  services/ai/           Provider abstraction and AI features (generation, marking, assistant, resources)
  seed/*.json            Question banks
scripts/                 migrate, seed, make-admin
tests/                   node:test suites and fixtures
docs/                    Architecture, API and operations documentation
```

## Bank file format (for `npm run seed -- file.json`)

```json
{ "slug": "my-bank", "title": "My bank", "description": "…", "questions": [
  { "number": 1, "topic": "Topic name", "stem": "Question text", "options": ["A", "B", "C", "D"], "answer": [1], "explanation": "Why B is right" } ] }
```

`answer` lists the accepted option indexes. Starting from 0, so `[1]` means option B. Stems, options and explanations can use `<sup> <sub> <strong> <em> <p> <br>`. Any other HTML is removed.

## Deployment

See [docs/OPERATIONS.md](docs/OPERATIONS.md). In short:

- Run behind a reverse proxy that provides HTTPS, with `NODE_ENV=production`, `APP_URL=https://…` and `TRUST_PROXY=1`.
- Back up `data/` regularly.
- Monitor `/health` and `/health/ready`.

## Troubleshooting

| Problem | Fix |
|---|---|
| "QuizMania needs Node.js 22.13 or newer" | Upgrade Node.js. |
| A PDF shows "No readable text was found" | The PDF is scanned (it contains only images). Upload a version with selectable text, or the original slides. |
| A PDF is reported as password-protected | Save an unprotected copy and upload it again. |
| AI pages say AI is not enabled | Set `AI_PROVIDER` (and `AI_API_KEY`) in `.env`, then restart. |
| Emails do not arrive | Without `SMTP_HOST`, they are in `data/outbox/`. With SMTP, check the server log for `job_failed` or SMTP errors. |
| "Missing request header" errors | The API is being called from outside the app. Requests that change data must send `X-Requested-With: quizmania`. |
