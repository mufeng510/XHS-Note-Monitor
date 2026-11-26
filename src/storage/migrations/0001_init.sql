-- XHS Note Monitor initial schema (v1). See docs/architecture/database.md.
CREATE TABLE IF NOT EXISTS schema_migrations (
  version    INTEGER PRIMARY KEY,
  name       TEXT NOT NULL,
  applied_at TEXT NOT NULL,
  checksum   TEXT
);

CREATE TABLE IF NOT EXISTS accounts (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  nickname              TEXT NOT NULL DEFAULT '',
  avatar_url            TEXT,
  user_data_dir         TEXT NOT NULL UNIQUE,
  login_status          TEXT NOT NULL DEFAULT 'unknown'
                        CHECK (login_status IN ('unknown','logged_in','expired','error')),
  monitor_status        TEXT NOT NULL DEFAULT 'new'
                        CHECK (monitor_status IN ('new','active','paused','paused_error')),
  remark                TEXT,
  last_success_at       TEXT,
  last_error_at         TEXT,
  last_error_type       TEXT,
  last_error_message    TEXT,
  monitored_note_count  INTEGER NOT NULL DEFAULT 0,
  init_scan_done        INTEGER NOT NULL DEFAULT 0 CHECK (init_scan_done IN (0,1)),
  created_at            TEXT NOT NULL,
  updated_at            TEXT NOT NULL,
  deleted_at            TEXT
);
CREATE INDEX IF NOT EXISTS idx_accounts_monitor_status ON accounts(monitor_status);
CREATE INDEX IF NOT EXISTS idx_accounts_deleted ON accounts(deleted_at);

CREATE TABLE IF NOT EXISTS notes (
  id                        INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id                INTEGER NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  platform_note_id          TEXT NOT NULL,
  title                     TEXT,
  note_url                  TEXT,
  cover_url                 TEXT,
  published_at              TEXT,
  note_type                 TEXT,
  is_product_note           INTEGER CHECK (is_product_note IN (0,1)),
  current_status            TEXT NOT NULL DEFAULT 'monitoring'
                            CHECK (current_status IN ('monitoring','reached','expired','unavailable','collect_error')),
  unavailable_confirmations INTEGER NOT NULL DEFAULT 0,
  first_seen_at             TEXT NOT NULL,
  last_seen_at              TEXT,
  last_collected_at         TEXT,
  latest_views              INTEGER,
  latest_likes              INTEGER,
  latest_snapshot_id        INTEGER,
  created_at                TEXT NOT NULL,
  updated_at                TEXT NOT NULL,
  UNIQUE(account_id, platform_note_id)
);
CREATE INDEX IF NOT EXISTS idx_notes_account_status ON notes(account_id, current_status);
CREATE INDEX IF NOT EXISTS idx_notes_published ON notes(published_at);
CREATE INDEX IF NOT EXISTS idx_notes_status ON notes(current_status);

CREATE TABLE IF NOT EXISTS monitoring_tasks (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  task_key       TEXT NOT NULL UNIQUE,
  account_id     INTEGER NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  kind           TEXT NOT NULL CHECK (kind IN ('init_scan','normal','manual_check')),
  status         TEXT NOT NULL DEFAULT 'queued'
                 CHECK (status IN ('queued','running','succeeded','failed','cancelled','paused')),
  priority       INTEGER NOT NULL DEFAULT 0,
  scheduled_at   TEXT NOT NULL,
  locked_at      TEXT,
  started_at     TEXT,
  finished_at    TEXT,
  attempts       INTEGER NOT NULL DEFAULT 0,
  max_attempts   INTEGER NOT NULL DEFAULT 3,
  last_error     TEXT,
  last_error_type TEXT,
  window_start   TEXT,
  window_end     TEXT,
  notes_seen     INTEGER,
  snapshots_written INTEGER,
  created_at     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tasks_due ON monitoring_tasks(status, scheduled_at);
CREATE INDEX IF NOT EXISTS idx_tasks_account ON monitoring_tasks(account_id);
CREATE INDEX IF NOT EXISTS idx_tasks_kind ON monitoring_tasks(kind);

CREATE TABLE IF NOT EXISTS note_snapshots (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  note_id        INTEGER NOT NULL REFERENCES notes(id) ON DELETE RESTRICT,
  task_id        INTEGER REFERENCES monitoring_tasks(id) ON DELETE SET NULL,
  collected_at   TEXT NOT NULL,
  views          INTEGER,
  likes          INTEGER,
  comments       INTEGER,
  collects       INTEGER,
  shares         INTEGER,
  source         TEXT NOT NULL DEFAULT 'note-manager-list',
  collect_status TEXT NOT NULL DEFAULT 'ok' CHECK (collect_status IN ('ok','partial','error')),
  extra_json     TEXT,
  UNIQUE(note_id, task_id)
);
CREATE INDEX IF NOT EXISTS idx_snapshots_note_time ON note_snapshots(note_id, collected_at);
CREATE INDEX IF NOT EXISTS idx_snapshots_task ON note_snapshots(task_id);
CREATE INDEX IF NOT EXISTS idx_snapshots_collected ON note_snapshots(collected_at);

CREATE TABLE IF NOT EXISTS notifications (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  notification_key    TEXT NOT NULL UNIQUE,
  type                TEXT NOT NULL CHECK (type IN ('threshold','init_summary','account_error','test')),
  format              TEXT NOT NULL CHECK (format IN ('generic_json','wecom','feishu','dingtalk')),
  payload_json        TEXT NOT NULL,
  idempotency_value   TEXT,
  account_ids_json    TEXT NOT NULL DEFAULT '[]',
  note_ids_json       TEXT NOT NULL DEFAULT '[]',
  status              TEXT NOT NULL DEFAULT 'pending'
                      CHECK (status IN ('pending','sending','sent','failed','cancelled')),
  scheduled_at        TEXT NOT NULL,
  attempt_count       INTEGER NOT NULL DEFAULT 0,
  max_attempts        INTEGER NOT NULL DEFAULT 3,
  created_at          TEXT NOT NULL,
  sent_at             TEXT,
  last_attempt_at     TEXT,
  last_error_at       TEXT,
  last_error          TEXT,
  http_status         INTEGER,
  response_snippet    TEXT
);
CREATE INDEX IF NOT EXISTS idx_notify_due ON notifications(status, scheduled_at);
CREATE INDEX IF NOT EXISTS idx_notify_type ON notifications(type);

CREATE TABLE IF NOT EXISTS notification_attempts (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  notification_id  INTEGER NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
  attempt_no       INTEGER NOT NULL,
  attempted_at     TEXT NOT NULL,
  ok               INTEGER NOT NULL CHECK (ok IN (0,1)),
  http_status      INTEGER,
  error            TEXT,
  response_snippet TEXT,
  UNIQUE(notification_id, attempt_no)
);

CREATE TABLE IF NOT EXISTS threshold_events (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  note_id             INTEGER NOT NULL UNIQUE REFERENCES notes(id) ON DELETE RESTRICT,
  first_reached_at    TEXT NOT NULL,
  views_at_reach      INTEGER,
  likes_at_reach      INTEGER,
  reach_reason        TEXT NOT NULL CHECK (reach_reason IN ('views','likes','both')),
  threshold_views     INTEGER NOT NULL,
  threshold_likes     INTEGER NOT NULL,
  snapshot_id         INTEGER REFERENCES note_snapshots(id),
  notification_id     INTEGER REFERENCES notifications(id),
  created_at          TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_reached ON threshold_events(first_reached_at);
CREATE INDEX IF NOT EXISTS idx_events_notification ON threshold_events(notification_id);

CREATE TABLE IF NOT EXISTS system_settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  value_type TEXT NOT NULL CHECK (value_type IN ('string','number','boolean','json')),
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS operation_logs (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  ts           TEXT NOT NULL,
  level        TEXT NOT NULL CHECK (level IN ('debug','info','warn','error')),
  module       TEXT NOT NULL,
  account_id   INTEGER REFERENCES accounts(id) ON DELETE SET NULL,
  note_id      INTEGER REFERENCES notes(id) ON DELETE SET NULL,
  task_id      INTEGER REFERENCES monitoring_tasks(id) ON DELETE SET NULL,
  event        TEXT NOT NULL,
  message      TEXT NOT NULL,
  detail_json  TEXT
);
CREATE INDEX IF NOT EXISTS idx_logs_ts ON operation_logs(ts);
CREATE INDEX IF NOT EXISTS idx_logs_account_ts ON operation_logs(account_id, ts);
CREATE INDEX IF NOT EXISTS idx_logs_level ON operation_logs(level);
