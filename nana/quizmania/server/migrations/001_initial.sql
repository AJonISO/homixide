-- QuizMania initial schema. All timestamps are ISO-8601 UTC strings.

CREATE TABLE users (
  id               INTEGER PRIMARY KEY,
  email            TEXT NOT NULL UNIQUE COLLATE NOCASE,
  username         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name     TEXT NOT NULL,
  password_hash    TEXT NOT NULL,
  role             TEXT NOT NULL DEFAULT 'student' CHECK (role IN ('student','moderator','admin')),
  email_verified_at TEXT,
  avatar_file_id   INTEGER,
  bio              TEXT NOT NULL DEFAULT '',
  failed_logins    INTEGER NOT NULL DEFAULT 0,
  locked_until     TEXT,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);

CREATE TABLE user_settings (
  user_id            INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  profile_visibility TEXT NOT NULL DEFAULT 'friends' CHECK (profile_visibility IN ('everyone','friends','nobody')),
  show_on_leaderboard INTEGER NOT NULL DEFAULT 1 CHECK (show_on_leaderboard IN (0,1)),
  share_activity     INTEGER NOT NULL DEFAULT 1 CHECK (share_activity IN (0,1)),
  allow_friend_requests INTEGER NOT NULL DEFAULT 1 CHECK (allow_friend_requests IN (0,1)),
  exam_default_minutes INTEGER NOT NULL DEFAULT 30
);

CREATE TABLE sessions (
  id          INTEGER PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash  TEXT NOT NULL UNIQUE,
  created_at  TEXT NOT NULL,
  expires_at  TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  ip          TEXT,
  user_agent  TEXT
);
CREATE INDEX idx_sessions_user ON sessions(user_id);

CREATE TABLE email_tokens (
  id         INTEGER PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose    TEXT NOT NULL CHECK (purpose IN ('verify','reset')),
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  used_at    TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_email_tokens_user ON email_tokens(user_id, purpose);

CREATE TABLE files (
  id           INTEGER PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  storage_key  TEXT NOT NULL UNIQUE,
  original_name TEXT NOT NULL,
  mime         TEXT NOT NULL,
  size         INTEGER NOT NULL,
  sha256       TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('material','avatar','note_image')),
  created_at   TEXT NOT NULL
);
CREATE INDEX idx_files_user ON files(user_id, kind);

CREATE TABLE courses (
  id          INTEGER PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  code        TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  semester    TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE INDEX idx_courses_user ON courses(user_id, semester);

CREATE TABLE topics (
  id         INTEGER PRIMARY KEY,
  course_id  INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  position   INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  UNIQUE (course_id, title)
);

CREATE TABLE materials (
  id          INTEGER PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  course_id   INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  topic_id    INTEGER REFERENCES topics(id) ON DELETE SET NULL,
  file_id     INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  file_type   TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'uploaded' CHECK (status IN ('uploaded','queued','processing','completed','failed')),
  status_detail TEXT NOT NULL DEFAULT '',
  page_count  INTEGER NOT NULL DEFAULT 0,
  char_count  INTEGER NOT NULL DEFAULT 0,
  sha256      TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  processed_at TEXT,
  deleted_at  TEXT
);
CREATE INDEX idx_materials_course ON materials(course_id, deleted_at);
CREATE UNIQUE INDEX idx_materials_dup ON materials(user_id, course_id, sha256) WHERE deleted_at IS NULL;

CREATE TABLE material_chunks (
  id          INTEGER PRIMARY KEY,
  material_id INTEGER NOT NULL REFERENCES materials(id) ON DELETE CASCADE,
  seq         INTEGER NOT NULL,
  location    TEXT NOT NULL,          -- e.g. "Page 3", "Slide 7", "Section 2"
  heading     TEXT NOT NULL DEFAULT '',
  text        TEXT NOT NULL,
  UNIQUE (material_id, seq)
);

CREATE VIRTUAL TABLE chunks_fts USING fts5(text, heading, content='material_chunks', content_rowid='id', tokenize='porter unicode61');
CREATE TRIGGER chunks_ai AFTER INSERT ON material_chunks BEGIN
  INSERT INTO chunks_fts(rowid, text, heading) VALUES (new.id, new.text, new.heading);
END;
CREATE TRIGGER chunks_ad AFTER DELETE ON material_chunks BEGIN
  INSERT INTO chunks_fts(chunks_fts, rowid, text, heading) VALUES ('delete', old.id, old.text, old.heading);
END;

CREATE TABLE content_items (
  id          INTEGER PRIMARY KEY,
  material_id INTEGER NOT NULL REFERENCES materials(id) ON DELETE CASCADE,
  chunk_id    INTEGER REFERENCES material_chunks(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('heading','definition','formula','example','objective','table')),
  text        TEXT NOT NULL
);
CREATE INDEX idx_content_items_material ON content_items(material_id, kind);

CREATE TABLE jobs (
  id            INTEGER PRIMARY KEY,
  type          TEXT NOT NULL,
  payload       TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','processing','completed','failed')),
  attempts      INTEGER NOT NULL DEFAULT 0,
  max_attempts  INTEGER NOT NULL DEFAULT 3,
  run_after     TEXT NOT NULL,
  locked_at     TEXT,
  last_error    TEXT,
  idempotency_key TEXT UNIQUE,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX idx_jobs_ready ON jobs(status, run_after);

-- Question banks (shared practice material, e.g. the original QuizMania subjects and PHMD 111)
CREATE TABLE banks (
  id          INTEGER PRIMARY KEY,
  slug        TEXT NOT NULL UNIQUE,
  title       TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL
);
CREATE TABLE bank_topics (
  id      INTEGER PRIMARY KEY,
  bank_id INTEGER NOT NULL REFERENCES banks(id) ON DELETE CASCADE,
  name    TEXT NOT NULL,
  UNIQUE (bank_id, name)
);
CREATE TABLE bank_questions (
  id          INTEGER PRIMARY KEY,
  bank_id     INTEGER NOT NULL REFERENCES banks(id) ON DELETE CASCADE,
  topic_id    INTEGER NOT NULL REFERENCES bank_topics(id) ON DELETE CASCADE,
  number      INTEGER NOT NULL,
  stem        TEXT NOT NULL,          -- limited, sanitised HTML
  options     TEXT NOT NULL,          -- JSON array of limited HTML strings
  answer      TEXT NOT NULL,          -- JSON array of accepted option indexes
  explanation TEXT NOT NULL DEFAULT '',
  UNIQUE (bank_id, number)
);

CREATE TABLE exams (
  id            INTEGER PRIMARY KEY,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  course_id     INTEGER REFERENCES courses(id) ON DELETE SET NULL,
  bank_id       INTEGER REFERENCES banks(id) ON DELETE SET NULL,
  title         TEXT NOT NULL,
  source        TEXT NOT NULL CHECK (source IN ('bank','ai')),
  style         TEXT NOT NULL DEFAULT 'standard',
  difficulty    TEXT NOT NULL DEFAULT 'medium' CHECK (difficulty IN ('easy','medium','hard')),
  duration_minutes INTEGER NOT NULL CHECK (duration_minutes BETWEEN 1 AND 600),
  negative_marking REAL NOT NULL DEFAULT 0 CHECK (negative_marking >= 0 AND negative_marking <= 1),
  instructions  TEXT NOT NULL DEFAULT '',
  status        TEXT NOT NULL DEFAULT 'ready' CHECK (status IN ('generating','ready','failed')),
  status_detail TEXT NOT NULL DEFAULT '',
  settings      TEXT NOT NULL DEFAULT '{}',
  total_marks   REAL NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL
);
CREATE INDEX idx_exams_user ON exams(user_id, created_at);

CREATE TABLE exam_sections (
  id       INTEGER PRIMARY KEY,
  exam_id  INTEGER NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  title    TEXT NOT NULL,
  position INTEGER NOT NULL
);

CREATE TABLE questions (
  id          INTEGER PRIMARY KEY,
  exam_id     INTEGER NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  section_id  INTEGER REFERENCES exam_sections(id) ON DELETE CASCADE,
  position    INTEGER NOT NULL,
  type        TEXT NOT NULL CHECK (type IN ('mcq','true_false','short_answer','long_answer','fill_blank','matching','problem','numerical','programming','essay')),
  stem        TEXT NOT NULL,
  stem_is_html INTEGER NOT NULL DEFAULT 0,
  data        TEXT NOT NULL DEFAULT '{}',  -- options / pairs shown to the student (JSON)
  answer_key  TEXT NOT NULL,               -- never sent before submission (JSON)
  explanation TEXT NOT NULL DEFAULT '',
  explanation_is_html INTEGER NOT NULL DEFAULT 0,
  marks       REAL NOT NULL CHECK (marks > 0),
  topic       TEXT NOT NULL DEFAULT '',
  support     TEXT NOT NULL DEFAULT 'bank' CHECK (support IN ('bank','direct','inferred')),
  source_refs TEXT NOT NULL DEFAULT '[]',
  bank_question_id INTEGER REFERENCES bank_questions(id) ON DELETE SET NULL,
  UNIQUE (exam_id, position)
);

CREATE TABLE attempts (
  id           INTEGER PRIMARY KEY,
  exam_id      INTEGER NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  started_at   TEXT NOT NULL,
  deadline_at  TEXT NOT NULL,
  submitted_at TEXT,
  submit_reason TEXT CHECK (submit_reason IN ('manual','time_expired')),
  status       TEXT NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress','submitted')),
  score        REAL,
  max_score    REAL,
  pending_marks REAL NOT NULL DEFAULT 0,
  attempt_no   INTEGER NOT NULL
);
CREATE UNIQUE INDEX idx_attempts_open ON attempts(exam_id, user_id) WHERE status = 'in_progress';
CREATE UNIQUE INDEX idx_attempts_no ON attempts(exam_id, user_id, attempt_no);
CREATE INDEX idx_attempts_user ON attempts(user_id, submitted_at);

CREATE TABLE attempt_answers (
  attempt_id  INTEGER NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
  question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  response    TEXT,
  flagged     INTEGER NOT NULL DEFAULT 0,
  updated_at  TEXT NOT NULL,
  PRIMARY KEY (attempt_id, question_id)
);
-- A submitted attempt is immutable.
CREATE TRIGGER attempt_answers_locked_upd BEFORE UPDATE ON attempt_answers
WHEN (SELECT status FROM attempts WHERE id = old.attempt_id) = 'submitted'
BEGIN SELECT RAISE(ABORT, 'attempt is submitted'); END;
CREATE TRIGGER attempt_answers_locked_ins BEFORE INSERT ON attempt_answers
WHEN (SELECT status FROM attempts WHERE id = new.attempt_id) = 'submitted'
BEGIN SELECT RAISE(ABORT, 'attempt is submitted'); END;
CREATE TRIGGER attempts_locked BEFORE UPDATE OF exam_id, user_id, started_at, deadline_at, submitted_at, status, max_score ON attempts
WHEN old.status = 'submitted'
BEGIN SELECT RAISE(ABORT, 'attempt is submitted'); END;

CREATE TABLE question_results (
  attempt_id  INTEGER NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
  question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  method      TEXT NOT NULL CHECK (method IN ('deterministic','ai','pending')),
  outcome     TEXT NOT NULL CHECK (outcome IN ('correct','partial','incorrect','unanswered','pending')),
  awarded     REAL NOT NULL DEFAULT 0,
  max_marks   REAL NOT NULL,
  feedback    TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (attempt_id, question_id)
);
-- Deterministic results never change; only pending results may be completed.
CREATE TRIGGER question_results_locked BEFORE UPDATE ON question_results
WHEN old.method <> 'pending'
BEGIN SELECT RAISE(ABORT, 'result is final'); END;

CREATE TABLE score_events (
  id         INTEGER PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL CHECK (kind IN ('exam','challenge_win')),
  ref_id     INTEGER NOT NULL,
  points     INTEGER NOT NULL CHECK (points >= 0),
  bank_id    INTEGER REFERENCES banks(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  UNIQUE (user_id, kind, ref_id)
);
CREATE INDEX idx_score_events_time ON score_events(created_at, user_id);

CREATE TABLE friendships (
  id           INTEGER PRIMARY KEY,
  requester_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  addressee_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status       TEXT NOT NULL CHECK (status IN ('pending','accepted')),
  created_at   TEXT NOT NULL,
  responded_at TEXT,
  CHECK (requester_id <> addressee_id)
);
CREATE UNIQUE INDEX idx_friend_pair ON friendships(min(requester_id, addressee_id), max(requester_id, addressee_id));

CREATE TABLE challenges (
  id            INTEGER PRIMARY KEY,
  challenger_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  opponent_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  exam_id       INTEGER NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
  status        TEXT NOT NULL CHECK (status IN ('pending','accepted','declined','completed')),
  winner_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at    TEXT NOT NULL,
  completed_at  TEXT
);
CREATE INDEX idx_challenges_users ON challenges(challenger_id, opponent_id);

CREATE TABLE user_achievements (
  user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code      TEXT NOT NULL,
  earned_at TEXT NOT NULL,
  PRIMARY KEY (user_id, code)
);

CREATE TABLE goals (
  id         INTEGER PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  course_id  INTEGER REFERENCES courses(id) ON DELETE SET NULL,
  title      TEXT NOT NULL,
  due_date   TEXT,
  done_at    TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_goals_user ON goals(user_id, done_at, due_date);

CREATE TABLE notebook_folders (
  id         INTEGER PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (user_id, name)
);
CREATE TABLE notebooks (
  id         INTEGER PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  folder_id  INTEGER REFERENCES notebook_folders(id) ON DELETE SET NULL,
  course_id  INTEGER REFERENCES courses(id) ON DELETE SET NULL,
  title      TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_notebooks_user ON notebooks(user_id);
CREATE TABLE notebook_pages (
  id          INTEGER PRIMARY KEY,
  notebook_id INTEGER NOT NULL REFERENCES notebooks(id) ON DELETE CASCADE,
  title       TEXT NOT NULL,
  content     TEXT NOT NULL DEFAULT '',
  topic_id    INTEGER REFERENCES topics(id) ON DELETE SET NULL,
  version     INTEGER NOT NULL DEFAULT 1,
  position    INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  deleted_at  TEXT
);
CREATE INDEX idx_pages_notebook ON notebook_pages(notebook_id, deleted_at);
CREATE TABLE page_versions (
  id         INTEGER PRIMARY KEY,
  page_id    INTEGER NOT NULL REFERENCES notebook_pages(id) ON DELETE CASCADE,
  version    INTEGER NOT NULL,
  title      TEXT NOT NULL,
  content    TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (page_id, version)
);
CREATE TABLE page_materials (
  page_id     INTEGER NOT NULL REFERENCES notebook_pages(id) ON DELETE CASCADE,
  material_id INTEGER NOT NULL REFERENCES materials(id) ON DELETE CASCADE,
  PRIMARY KEY (page_id, material_id)
);

CREATE TABLE ai_conversations (
  id         INTEGER PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  course_id  INTEGER REFERENCES courses(id) ON DELETE SET NULL,
  title      TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE ai_messages (
  id              INTEGER PRIMARY KEY,
  conversation_id INTEGER NOT NULL REFERENCES ai_conversations(id) ON DELETE CASCADE,
  role            TEXT NOT NULL CHECK (role IN ('user','assistant')),
  content         TEXT NOT NULL,
  citations       TEXT NOT NULL DEFAULT '[]',
  grounded        INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL
);
CREATE INDEX idx_ai_messages_conv ON ai_messages(conversation_id, id);

CREATE TABLE generated_resources (
  id          INTEGER PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  course_id   INTEGER NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('notes','summary','revision_guide','flashcards','practice_questions','slides','study_guide','explanation','audio_lesson')),
  title       TEXT NOT NULL,
  content     TEXT,                 -- JSON, null until generated
  material_ids TEXT NOT NULL,       -- JSON array
  instructions TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL CHECK (status IN ('queued','processing','completed','failed')),
  status_detail TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE INDEX idx_resources_user ON generated_resources(user_id, course_id);

CREATE TABLE ai_usage (
  id         INTEGER PRIMARY KEY,
  user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  feature    TEXT NOT NULL,
  provider   TEXT NOT NULL,
  model      TEXT NOT NULL,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  ok         INTEGER NOT NULL,
  error      TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_ai_usage_user ON ai_usage(user_id, created_at);

CREATE TABLE notifications (
  id         INTEGER PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text       TEXT NOT NULL,
  link       TEXT NOT NULL DEFAULT '',
  read_at    TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_notifications_user ON notifications(user_id, read_at, id);

CREATE TABLE activities (
  id         INTEGER PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text       TEXT NOT NULL,
  link       TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX idx_activities_user ON activities(user_id, id);

CREATE TABLE tutor_applications (
  id         INTEGER PRIMARY KEY,
  user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  name       TEXT NOT NULL,
  email      TEXT NOT NULL,
  subjects   TEXT NOT NULL,
  about      TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','accepted','declined')),
  created_at TEXT NOT NULL
);

CREATE TABLE audit_logs (
  id         INTEGER PRIMARY KEY,
  user_id    INTEGER,
  action     TEXT NOT NULL,
  ip         TEXT,
  detail     TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX idx_audit_time ON audit_logs(created_at);
