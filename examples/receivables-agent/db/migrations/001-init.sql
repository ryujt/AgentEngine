PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 3000;

CREATE TABLE customers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL
) STRICT;

CREATE TABLE invoices (
  id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customers(id),
  issued_on TEXT NOT NULL,
  due_on TEXT NOT NULL CHECK (due_on >= issued_on),
  amount_won INTEGER NOT NULL CHECK (amount_won > 0),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0)
) STRICT;

CREATE TABLE payments (
  id TEXT PRIMARY KEY,
  bank_ref TEXT NOT NULL,
  invoice_id TEXT NOT NULL REFERENCES invoices(id),
  paid_on TEXT NOT NULL,
  amount_won INTEGER NOT NULL CHECK (amount_won > 0),
  UNIQUE (bank_ref, invoice_id)
) STRICT;

CREATE TABLE evidence (
  id TEXT PRIMARY KEY,
  invoice_id TEXT NOT NULL REFERENCES invoices(id),
  kind TEXT NOT NULL CHECK (kind IN ('return','contract','email')),
  known_on TEXT NOT NULL,
  excerpt TEXT NOT NULL,
  facts_json TEXT NOT NULL CHECK (json_valid(facts_json)),
  UNIQUE (invoice_id, id)
) STRICT;

CREATE TABLE adjustments (
  id TEXT PRIMARY KEY,
  invoice_id TEXT NOT NULL REFERENCES invoices(id),
  evidence_id TEXT NOT NULL UNIQUE,
  posted_on TEXT NOT NULL,
  amount_won INTEGER NOT NULL CHECK (amount_won > 0),
  FOREIGN KEY (invoice_id, evidence_id) REFERENCES evidence(invoice_id, id)
) STRICT;

CREATE TABLE runs (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  as_of TEXT NOT NULL,
  stage TEXT NOT NULL CHECK (stage IN ('balances','evidence','followup')),
  status TEXT NOT NULL CHECK (status IN
    ('queued','running','completed','partial','failed','cancelled')),
  created_at TEXT NOT NULL,
  finished_at TEXT
) STRICT;

CREATE TABLE cases (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id),
  invoice_id TEXT NOT NULL REFERENCES invoices(id),
  source_revision INTEGER NOT NULL CHECK (source_revision > 0),
  snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
  balance_won INTEGER NOT NULL CHECK (balance_won > 0),
  status TEXT NOT NULL CHECK (status IN
    ('pending','running','balance','ready','failed','stale','cancelled')),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  UNIQUE (run_id, invoice_id),
  UNIQUE (id, invoice_id, source_revision)
) STRICT;

CREATE TABLE attempts (
  id TEXT PRIMARY KEY,
  case_id TEXT NOT NULL REFERENCES cases(id),
  attempt_no INTEGER NOT NULL CHECK (attempt_no > 0),
  request_id TEXT UNIQUE,
  status TEXT NOT NULL CHECK (status IN
    ('active','completed','failed','stale','cancelled')),
  started_at TEXT NOT NULL,
  ended_at TEXT,
  error_code TEXT,
  result_json TEXT CHECK (result_json IS NULL OR json_valid(result_json)),
  CHECK ((status = 'completed') = (result_json IS NOT NULL)),
  UNIQUE (case_id, attempt_no)
) STRICT;

CREATE TABLE tool_reads (
  attempt_id TEXT NOT NULL REFERENCES attempts(id),
  seq INTEGER NOT NULL CHECK (seq BETWEEN 1 AND 8),
  tool TEXT NOT NULL CHECK (tool IN
    ('get_invoices','get_payments','get_returns','get_contract','search_emails')),
  status TEXT NOT NULL CHECK (status IN ('ok','empty','error')),
  ids_json TEXT NOT NULL CHECK (json_valid(ids_json) AND json_type(ids_json)='array'),
  PRIMARY KEY (attempt_id, seq)
) STRICT;

CREATE TABLE decisions (
  id TEXT PRIMARY KEY,
  case_id TEXT NOT NULL UNIQUE,
  invoice_id TEXT NOT NULL,
  source_revision INTEGER NOT NULL,
  actor_id TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('approve','reject')),
  action TEXT NOT NULL CHECK (action IN ('review','draft','schedule')),
  payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
  decided_at TEXT NOT NULL,
  FOREIGN KEY (case_id, invoice_id, source_revision)
    REFERENCES cases(id, invoice_id, source_revision),
  UNIQUE (id, invoice_id, outcome, action)
) STRICT;

CREATE TABLE followups (
  id TEXT PRIMARY KEY,
  decision_id TEXT NOT NULL UNIQUE,
  invoice_id TEXT NOT NULL,
  outcome TEXT NOT NULL DEFAULT 'approve' CHECK (outcome='approve'),
  action TEXT NOT NULL DEFAULT 'schedule' CHECK (action='schedule'),
  due_at TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open','settled','exception')),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  FOREIGN KEY (decision_id, invoice_id, outcome, action)
    REFERENCES decisions(id, invoice_id, outcome, action)
) STRICT;

CREATE TABLE checks (
  id TEXT PRIMARY KEY,
  followup_id TEXT NOT NULL REFERENCES followups(id),
  version INTEGER NOT NULL CHECK (version > 0),
  actor_id TEXT NOT NULL,
  checked_at TEXT NOT NULL,
  balance_won INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open','settled','exception')),
  CHECK (status = CASE WHEN balance_won = 0 THEN 'settled'
                       WHEN balance_won > 0 THEN 'open' ELSE 'exception' END),
  UNIQUE (followup_id, version)
) STRICT;

CREATE TABLE commands (
  actor_id TEXT NOT NULL,
  command_key TEXT NOT NULL,
  request_fingerprint TEXT NOT NULL,
  http_status INTEGER NOT NULL,
  response_json TEXT NOT NULL CHECK (json_valid(response_json)),
  created_at TEXT NOT NULL,
  PRIMARY KEY (actor_id, command_key)
) STRICT;

CREATE TABLE audit_events (
  id INTEGER PRIMARY KEY,
  actor_id TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  reason_code TEXT
) STRICT;

CREATE INDEX invoice_period ON invoices(due_on, customer_id);
CREATE INDEX payment_by_invoice ON payments(invoice_id, paid_on);
CREATE INDEX posted_by_invoice ON adjustments(invoice_id, posted_on);
CREATE INDEX evidence_by_invoice ON evidence(invoice_id, kind, known_on);
CREATE INDEX run_queue ON runs(status, created_at);
CREATE INDEX case_queue ON cases(run_id, status);
CREATE UNIQUE INDEX active_attempt ON attempts(case_id) WHERE status='active';
CREATE UNIQUE INDEX approved_version ON decisions(invoice_id, source_revision)
  WHERE outcome='approve';
CREATE UNIQUE INDEX one_open_followup ON followups(invoice_id) WHERE status='open';
CREATE INDEX followup_due ON followups(status, due_at);
