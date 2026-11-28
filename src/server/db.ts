import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { hasPartialSupabaseConfig, isSupabaseConfigured } from './supabase';

const DATA_DIR = path.resolve(process.cwd(), 'data');

const configuredDbPath = (process.env.SQLITE_DB_PATH || process.env.DATABASE_PATH || '').trim();
export const DB_PATH = /\.(db|sqlite|sqlite3)$/i.test(configuredDbPath)
  ? path.resolve(configuredDbPath)
  : path.join(DATA_DIR, 'forensics.db');

let sqliteInstance: Database.Database | null = null;

export function getSqliteDb(): Database.Database {
  if (hasPartialSupabaseConfig() || isSupabaseConfigured()) {
    throw new Error(
      'SQLite access is disabled while Supabase is configured. Silent fallback to SQLite is not allowed.'
    );
  }
  if (!sqliteInstance) {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    sqliteInstance = new Database(DB_PATH);
    sqliteInstance.pragma('journal_mode = WAL');
    sqliteInstance.pragma('foreign_keys = ON');
  }
  return sqliteInstance;
}

export const db = new Proxy({} as Database.Database, {
  get(_target, prop) {
    const instance = getSqliteDb();
    const val = (instance as unknown as Record<string | symbol, unknown>)[prop];
    return typeof val === 'function' ? val.bind(instance) : val;
  },
});

export function initDatabase(): void {
  if (hasPartialSupabaseConfig() || isSupabaseConfigured()) {
    return;
  }
  const activeDb = getSqliteDb();
  activeDb.exec(`
    CREATE TABLE IF NOT EXISTS roles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      label TEXT NOT NULL,
      description TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS departments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      code TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role_id INTEGER NOT NULL REFERENCES roles(id),
      department_id INTEGER NOT NULL REFERENCES departments(id),
      investigation_domain TEXT NOT NULL DEFAULT 'General Investigations',
      status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','SUSPENDED','DEACTIVATED')),
      is_demo INTEGER NOT NULL DEFAULT 0,
      last_activity_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      token_hash TEXT NOT NULL UNIQUE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL,
      ip_address TEXT,
      user_agent TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS password_resets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      used_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS cases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      case_number TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      incident_category TEXT NOT NULL,
      incident_date TEXT NOT NULL,
      incident_location TEXT NOT NULL,
      priority TEXT NOT NULL CHECK(priority IN ('LOW','MEDIUM','HIGH','CRITICAL')),
      status TEXT NOT NULL CHECK(status IN (
        'NEW','UNDER_INVESTIGATION','EVIDENCE_COLLECTION','FORENSIC_EXAMINATION',
        'UNDER_REVIEW','REPORT_SUBMITTED','CLOSED','ARCHIVED'
      )),
      deadline TEXT,
      created_by INTEGER NOT NULL REFERENCES users(id),
      case_manager_id INTEGER REFERENCES users(id),
      is_demo INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS case_assignments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role_in_case TEXT NOT NULL,
      assigned_by INTEGER NOT NULL REFERENCES users(id),
      assigned_at TEXT NOT NULL,
      UNIQUE(case_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS evidence (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      evidence_code TEXT NOT NULL UNIQUE,
      case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      category TEXT NOT NULL CHECK(category IN ('IMAGE','VIDEO','AUDIO','DOCUMENT','DIGITAL_LOG','PHYSICAL_RECORD')),
      description TEXT NOT NULL,
      collected_by INTEGER NOT NULL REFERENCES users(id),
      collection_location TEXT NOT NULL,
      collection_timestamp TEXT NOT NULL,
      storage_location TEXT NOT NULL,
      current_custodian_id INTEGER NOT NULL REFERENCES users(id),
      status TEXT NOT NULL CHECK(status IN (
        'COLLECTED','REGISTERED','UNDER_EXAMINATION','EXAMINATION_COMPLETED','AWAITING_REVIEW','ARCHIVED'
      )),
      preservation_hold INTEGER NOT NULL DEFAULT 1,
      documentation_complete INTEGER NOT NULL DEFAULT 1,
      missing_doc_flag TEXT,
      is_demo INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS evidence_files (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      evidence_id INTEGER NOT NULL REFERENCES evidence(id) ON DELETE CASCADE,
      version INTEGER NOT NULL DEFAULT 1,
      original_filename TEXT NOT NULL,
      stored_path TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      file_size INTEGER NOT NULL,
      sha256_hash TEXT NOT NULL,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      uploaded_by INTEGER NOT NULL REFERENCES users(id),
      uploaded_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS evidence_transfers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      evidence_id INTEGER NOT NULL REFERENCES evidence(id) ON DELETE CASCADE,
      from_user_id INTEGER NOT NULL REFERENCES users(id),
      to_user_id INTEGER NOT NULL REFERENCES users(id),
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'COMPLETED' CHECK(status IN ('PENDING','ACCEPTED','COMPLETED','REJECTED')),
      requested_at TEXT NOT NULL,
      completed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS chain_of_custody (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      evidence_id INTEGER NOT NULL REFERENCES evidence(id) ON DELETE CASCADE,
      actor_user_id INTEGER NOT NULL REFERENCES users(id),
      action_performed TEXT NOT NULL,
      previous_state TEXT,
      new_state TEXT NOT NULL,
      reason TEXT NOT NULL,
      integrity_hash TEXT,
      verified INTEGER NOT NULL DEFAULT 1,
      timestamp TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS analysis_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      evidence_id INTEGER NOT NULL REFERENCES evidence(id) ON DELETE CASCADE,
      case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
      requested_by INTEGER NOT NULL REFERENCES users(id),
      assigned_analyst_id INTEGER REFERENCES users(id),
      analysis_type TEXT NOT NULL CHECK(analysis_type IN ('IMAGE','IMAGE_COMPARE','VIDEO','AUDIO','DOCUMENT','CRIME_SCENE')),
      compare_evidence_id INTEGER REFERENCES evidence(id),
      priority TEXT NOT NULL DEFAULT 'MEDIUM',
      instructions TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'PENDING' CHECK(status IN ('PENDING','IN_PROGRESS','COMPLETED','FAILED')),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS analysis_results (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      request_id INTEGER REFERENCES analysis_requests(id),
      evidence_id INTEGER NOT NULL REFERENCES evidence(id) ON DELETE CASCADE,
      case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
      analysis_type TEXT NOT NULL,
      model_used TEXT NOT NULL,
      processing_timestamp TEXT NOT NULL,
      original_file_ref TEXT NOT NULL,
      observed_information TEXT NOT NULL,
      ai_findings_json TEXT NOT NULL,
      potentially_relevant_details TEXT NOT NULL,
      uncertainties_limitations TEXT NOT NULL,
      confidence_score INTEGER NOT NULL,
      confidence_explanation TEXT NOT NULL,
      extracted_text TEXT,
      timeline_events_json TEXT,
      analyst_review_status TEXT NOT NULL DEFAULT 'PENDING_REVIEW' CHECK(analyst_review_status IN (
        'PENDING_REVIEW','VERIFIED_BY_ANALYST','REVISION_REQUESTED','REJECTED'
      )),
      analyst_notes TEXT,
      reviewed_by INTEGER REFERENCES users(id),
      reviewed_at TEXT,
      generated_report_summary TEXT NOT NULL,
      grounding_summary TEXT NOT NULL DEFAULT '',
      grounding_sources_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS investigation_notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
      author_id INTEGER NOT NULL REFERENCES users(id),
      note_type TEXT NOT NULL CHECK(note_type IN ('OBSERVATION','NOTE','FINDING','MESSAGE')),
      content TEXT NOT NULL,
      is_crime_scene INTEGER NOT NULL DEFAULT 0,
      location_tag TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS investigation_timeline (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
      event_time TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      event_type TEXT NOT NULL,
      actor_id INTEGER NOT NULL REFERENCES users(id),
      evidence_id INTEGER REFERENCES evidence(id),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS suspects_pois (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
      full_name TEXT NOT NULL,
      alias TEXT,
      classification TEXT NOT NULL CHECK(classification IN ('SUSPECT','PERSON_OF_INTEREST','WITNESS')),
      physical_description TEXT NOT NULL DEFAULT '',
      known_location TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'ACTIVE_INQUIRY',
      created_by INTEGER NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS reports (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      report_number TEXT NOT NULL UNIQUE,
      case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
      evidence_id INTEGER REFERENCES evidence(id),
      analysis_result_id INTEGER REFERENCES analysis_results(id),
      report_type TEXT NOT NULL,
      title TEXT NOT NULL,
      human_conclusions TEXT NOT NULL,
      ai_content_summary TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'DRAFT' CHECK(status IN ('DRAFT','SUBMITTED','APPROVED','REVISION_REQUESTED')),
      created_by INTEGER NOT NULL REFERENCES users(id),
      reviewed_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      assigned_to INTEGER NOT NULL REFERENCES users(id),
      assigned_by INTEGER NOT NULL REFERENCES users(id),
      priority TEXT NOT NULL CHECK(priority IN ('LOW','MEDIUM','HIGH','CRITICAL')),
      due_date TEXT,
      status TEXT NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN','IN_PROGRESS','REVIEW','COMPLETED','BLOCKED')),
      completed_at TEXT,
      is_demo INTEGER NOT NULL DEFAULT 0,
      is_simulated INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS task_comments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      author_name TEXT NOT NULL,
      author_role TEXT NOT NULL,
      comment TEXT NOT NULL,
      comment_type TEXT NOT NULL DEFAULT 'COMMENT' CHECK(comment_type IN ('COMMENT','SUBMISSION','REVIEW_APPROVAL','REVIEW_REJECTION')),
      is_simulated INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS demo_environments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'IDLE' CHECK(status IN ('IDLE','RUNNING','PAUSED','STOPPED','COMPLETED')),
      speed_multiplier REAL NOT NULL DEFAULT 1.0,
      current_step INTEGER NOT NULL DEFAULT 0,
      total_steps INTEGER NOT NULL DEFAULT 9,
      active_case_id INTEGER REFERENCES cases(id) ON DELETE SET NULL,
      started_at TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS activity_feed (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      employee_id TEXT,
      employee_name TEXT NOT NULL,
      employee_role TEXT NOT NULL,
      department_name TEXT NOT NULL DEFAULT '',
      action TEXT NOT NULL,
      details TEXT NOT NULL,
      case_id INTEGER REFERENCES cases(id) ON DELETE CASCADE,
      case_number TEXT,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'RECORDED',
      is_demo INTEGER NOT NULL DEFAULT 0,
      is_simulated INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      category TEXT NOT NULL,
      related_case_id INTEGER REFERENCES cases(id) ON DELETE CASCADE,
      related_evidence_id INTEGER REFERENCES evidence(id) ON DELETE CASCADE,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER REFERENCES users(id),
      user_email TEXT NOT NULL,
      role_name TEXT NOT NULL,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      details TEXT NOT NULL,
      ip_address TEXT NOT NULL DEFAULT '',
      timestamp TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS agency_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_cases_status ON cases(status);
    CREATE INDEX IF NOT EXISTS idx_evidence_case ON evidence(case_id);
    CREATE INDEX IF NOT EXISTS idx_custody_evidence ON chain_of_custody(evidence_id);
    CREATE INDEX IF NOT EXISTS idx_analysis_case ON analysis_results(case_id);
    CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, is_read);
    CREATE INDEX IF NOT EXISTS idx_audit_timestamp ON audit_logs(timestamp DESC);
    CREATE INDEX IF NOT EXISTS idx_sessions_token ON sessions(token_hash);
    CREATE INDEX IF NOT EXISTS idx_tasks_case_status ON tasks(case_id, status);
    CREATE INDEX IF NOT EXISTS idx_task_comments_task ON task_comments(task_id);
    CREATE INDEX IF NOT EXISTS idx_activity_feed_created ON activity_feed(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_activity_feed_case ON activity_feed(case_id, is_demo);
  `);

  const roleStmt = db.prepare(
    `INSERT OR IGNORE INTO roles (name, label, description) VALUES (?, ?, ?)`
  );
  roleStmt.run('SUPER_ADMIN', 'Super Admin', 'Full agency governance, employee oversight, audit logs, and system settings');
  roleStmt.run('INVESTIGATOR', 'Investigator', 'Field case management, scene documentation, witness intake, and analysis requests');
  roleStmt.run('FORENSIC_ANALYST', 'Forensic Analyst', 'Digital evidence examination, AI-assisted analysis, OCR, and technical reporting');
  roleStmt.run('EVIDENCE_MANAGER', 'Evidence Manager', 'Evidence vault intake, SHA-256 verification, storage tracking, and custody transfers');
  roleStmt.run('CASE_MANAGER', 'Case Manager', 'Project coordination, workload balancing, deadlines, and report approval');

  const deptStmt = db.prepare(
    `INSERT OR IGNORE INTO departments (name, code, description) VALUES (?, ?, ?)`
  );
  deptStmt.run('Investigation Department', 'INV', 'Primary field and corporate investigation unit');
  deptStmt.run('Digital Forensics Department', 'DFD', 'Multimedia, metadata, OCR, and AI-assisted digital analysis');
  deptStmt.run('Crime Scene Documentation', 'CSD', 'Physical and photographic scene documentation and preservation');
  deptStmt.run('Evidence Management', 'EVM', 'Secure digital vault, chain of custody, and integrity control');
  deptStmt.run('Intelligence and Research', 'INT', 'Background verification, POI records, and cross-case intelligence');
  deptStmt.run('Administration', 'ADM', 'Agency governance, compliance, and personnel operations');
  deptStmt.run('Case Management', 'CMG', 'Case oversight, deadline control, task tracking, and report review');
  deptStmt.run('Digital Investigation Unit', 'DIU', 'Isolated demo multi-disciplinary investigation testing unit');

  const settingStmt = db.prepare(
    `INSERT OR IGNORE INTO agency_settings (key, value, updated_at) VALUES (?, ?, ?)`
  );
  const now = new Date().toISOString();
  settingStmt.run('agency_name', 'Aegis Investigative Group', now);
  settingStmt.run('evidence_retention_days', '2555', now);
  settingStmt.run('require_preservation_hold_on_active_cases', 'true', now);
  settingStmt.run('session_ttl_hours', '12', now);
  settingStmt.run('demo_mode_enabled', 'false', now);

  // Safe migrations for pre-existing databases
  const ensureColumn = (table: string, colName: string, ddl: string) => {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === colName)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
    }
  };

  ensureColumn('analysis_results', 'grounding_summary', `grounding_summary TEXT NOT NULL DEFAULT ''`);
  ensureColumn('analysis_results', 'grounding_sources_json', `grounding_sources_json TEXT NOT NULL DEFAULT '[]'`);
  ensureColumn('analysis_results', 'is_demo', `is_demo INTEGER NOT NULL DEFAULT 0`);
  ensureColumn('analysis_results', 'is_simulated', `is_simulated INTEGER NOT NULL DEFAULT 0`);
  ensureColumn('analysis_requests', 'is_demo', `is_demo INTEGER NOT NULL DEFAULT 0`);
  ensureColumn('analysis_requests', 'is_simulated', `is_simulated INTEGER NOT NULL DEFAULT 0`);
  ensureColumn('reports', 'is_demo', `is_demo INTEGER NOT NULL DEFAULT 0`);
  ensureColumn('reports', 'is_simulated', `is_simulated INTEGER NOT NULL DEFAULT 0`);
  ensureColumn('investigation_notes', 'is_demo', `is_demo INTEGER NOT NULL DEFAULT 0`);
  ensureColumn('investigation_notes', 'is_simulated', `is_simulated INTEGER NOT NULL DEFAULT 0`);
  ensureColumn('investigation_timeline', 'is_demo', `is_demo INTEGER NOT NULL DEFAULT 0`);
  ensureColumn('investigation_timeline', 'is_simulated', `is_simulated INTEGER NOT NULL DEFAULT 0`);
  ensureColumn('users', 'job_title', `job_title TEXT NOT NULL DEFAULT ''`);
  ensureColumn('users', 'unit_name', `unit_name TEXT NOT NULL DEFAULT ''`);
  ensureColumn('users', 'is_simulated_online', `is_simulated_online INTEGER NOT NULL DEFAULT 0`);

  const taskTableDef = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'tasks'`)
    .get() as { sql: string } | undefined;
  if (taskTableDef && !taskTableDef.sql.includes("'BLOCKED'")) {
    db.pragma('foreign_keys = OFF');
    db.transaction(() => {
      db.exec(`
        CREATE TABLE tasks_migrated (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          case_id INTEGER NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
          title TEXT NOT NULL,
          description TEXT NOT NULL,
          assigned_to INTEGER NOT NULL REFERENCES users(id),
          assigned_by INTEGER NOT NULL REFERENCES users(id),
          priority TEXT NOT NULL CHECK(priority IN ('LOW','MEDIUM','HIGH','CRITICAL')),
          due_date TEXT,
          status TEXT NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN','IN_PROGRESS','REVIEW','COMPLETED','BLOCKED')),
          completed_at TEXT,
          is_demo INTEGER NOT NULL DEFAULT 0,
          is_simulated INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );
        INSERT INTO tasks_migrated (id, case_id, title, description, assigned_to, assigned_by, priority, due_date, status, created_at)
        SELECT id, case_id, title, description, assigned_to, assigned_by, priority, due_date, status, created_at FROM tasks;
        DROP TABLE tasks;
        ALTER TABLE tasks_migrated RENAME TO tasks;
        CREATE INDEX IF NOT EXISTS idx_tasks_case_status ON tasks(case_id, status);
      `);
    })();
    db.pragma('foreign_keys = ON');
  } else {
    ensureColumn('tasks', 'completed_at', `completed_at TEXT`);
    ensureColumn('tasks', 'is_demo', `is_demo INTEGER NOT NULL DEFAULT 0`);
    ensureColumn('tasks', 'is_simulated', `is_simulated INTEGER NOT NULL DEFAULT 0`);
  }
}

export function allocateNextEmployeeId(startAt = 1): string {
  const checkStmt = db.prepare(`SELECT 1 FROM users WHERE employee_id = ? LIMIT 1`);
  let seq = Math.max(1, Math.floor(startAt));
  while (seq < 100000) {
    const candidate = `EMP-${String(seq).padStart(4, '0')}`;
    if (!checkStmt.get(candidate)) {
      return candidate;
    }
    seq += 1;
  }
  return `EMP-${Date.now()}`;
}

export function allocateNextSequenceCode(
  table: 'cases' | 'evidence' | 'reports',
  column: 'case_number' | 'evidence_code' | 'report_number',
  prefix: 'CASE' | 'EVD' | 'RPT',
  year: number = new Date().getFullYear()
): string {
  const countRow = db.prepare(`SELECT COUNT(*) as cnt FROM ${table}`).get() as { cnt: number };
  const checkStmt = db.prepare(`SELECT 1 FROM ${table} WHERE ${column} = ? LIMIT 1`);
  let seq = Math.max(1, (countRow?.cnt ?? 0) + 1);
  for (let attempts = 0; attempts < 5000; attempts += 1) {
    const candidate = `${prefix}-${year}-${String(seq).padStart(4, '0')}`;
    if (!checkStmt.get(candidate)) {
      return candidate;
    }
    seq += 1;
  }
  return `${prefix}-${year}-${Date.now()}`;
}
