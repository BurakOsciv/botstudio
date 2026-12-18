const fs = require('fs');
const path = require('path');
const initSqlJs = require('sql.js');

const STORAGE_ROOT = process.env.STORAGE_DIR || '';
const DATA_DIR = STORAGE_ROOT
  ? path.join(STORAGE_ROOT, 'data')
  : path.join(__dirname, '..', 'data');
const DB_PATH = path.join(DATA_DIR, 'database.sqlite');

let db = null;
let saveTimer = null;

function persistNow() {
  if (!db) return;
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(DB_PATH, Buffer.from(db.export()));
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
}

function schedulePersist() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => { saveTimer = null; persistNow(); }, 800);
}

function queryAll(sql, params = []) {
  const stmt = db.prepare(sql);
  try {
    stmt.bind(params);
    const rows = [];
    while (stmt.step()) rows.push(stmt.getAsObject());
    return rows;
  } finally {
    stmt.free();
  }
}

function queryOne(sql, params = []) {
  return queryAll(sql, params)[0] || null;
}

function run(sql, params = [], immediate = false) {
  const clean = params.map((v) => {
    if (typeof v === 'boolean') return v ? 1 : 0;
    if (v === undefined) return null;
    return v;
  });
  db.run(sql, clean);
  if (immediate) persistNow(); else schedulePersist();
}

function tableColumns(table) {
  return queryAll('PRAGMA table_info(' + table + ')').map((r) => r.name);
}

async function initDb() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

  const SQL = await initSqlJs();
  db = fs.existsSync(DB_PATH)
    ? new SQL.Database(fs.readFileSync(DB_PATH))
    : new SQL.Database();

  db.run(`CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    folder_name TEXT NOT NULL UNIQUE,
    entry_file TEXT NOT NULL DEFAULT 'index.js',
    auto_restart INTEGER NOT NULL DEFAULT 0,
    desired_state TEXT NOT NULL DEFAULT 'stopped',
    status TEXT NOT NULL DEFAULT 'stopped',
    pid INTEGER,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    last_started_at TEXT
  )`);

  const projCols = tableColumns('projects');
  if (!projCols.includes('auto_restart')) {
    db.run('ALTER TABLE projects ADD COLUMN auto_restart INTEGER NOT NULL DEFAULT 0');
  }
  if (!projCols.includes('desired_state')) {
    db.run("ALTER TABLE projects ADD COLUMN desired_state TEXT NOT NULL DEFAULT 'stopped'");
  }

  let logCols = tableColumns('bot_logs');
  if (logCols.length && !logCols.includes('level')) {
    db.run('DROP TABLE bot_logs');
    logCols = [];
  }
  if (!logCols.length) {
    db.run(`CREATE TABLE bot_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id TEXT NOT NULL,
      level TEXT NOT NULL DEFAULT 'stdout',
      message TEXT NOT NULL,
      created_at INTEGER NOT NULL
    )`);
  }
  db.run('CREATE INDEX IF NOT EXISTS idx_bot_logs_project ON bot_logs(project_id, id)');

  db.run(`CREATE TABLE IF NOT EXISTS env_vars (
    project_id TEXT NOT NULL,
    key TEXT NOT NULL,
    value TEXT
  )`);
  db.run('CREATE INDEX IF NOT EXISTS idx_env_project ON env_vars(project_id)');

  persistNow();
  return db;
}

const ProjectsDB = {
  list() {
    return queryAll('SELECT * FROM projects ORDER BY created_at DESC');
  },
  get(id) {
    return queryOne('SELECT * FROM projects WHERE id = ?', [id]);
  },
  create({ id, name, folderName, entryFile = 'index.js' }) {
    const now = new Date().toISOString();
    run(
      `INSERT INTO projects (id, name, folder_name, entry_file, auto_restart, desired_state, status, pid, created_at, updated_at)
       VALUES (?, ?, ?, ?, 0, 'stopped', 'stopped', NULL, ?, ?)`,
      [id, name, folderName, entryFile, now, now],
      true
    );
    return ProjectsDB.get(id);
  },
  update(id, fields = {}) {
    const allowed = ['name', 'entry_file', 'auto_restart', 'desired_state', 'status', 'pid', 'last_started_at'];
    const sets = [];
    const params = [];
    for (const key of allowed) {
      if (Object.prototype.hasOwnProperty.call(fields, key)) {
        sets.push(key + ' = ?');
        params.push(fields[key]);
      }
    }
    if (!sets.length) return ProjectsDB.get(id);
    sets.push('updated_at = ?');
    params.push(new Date().toISOString());
    params.push(id);
    run('UPDATE projects SET ' + sets.join(', ') + ' WHERE id = ?', params, true);
    return ProjectsDB.get(id);
  },
  remove(id) {
    run('DELETE FROM env_vars WHERE project_id = ?', [id], false);
    run('DELETE FROM bot_logs WHERE project_id = ?', [id], false);
    run('DELETE FROM projects WHERE id = ?', [id], true);
  }
};

const EnvDB = {
  list(projectId) {
    return queryAll('SELECT key, value FROM env_vars WHERE project_id = ?', [projectId])
      .filter((r) => r.key);
  },
  replace(projectId, vars = []) {
    run('DELETE FROM env_vars WHERE project_id = ?', [projectId], false);
    for (const item of vars) {
      const key = String((item && item.key) || '').trim();
      if (!key) continue;
      run(
        'INSERT INTO env_vars (project_id, key, value) VALUES (?, ?, ?)',
        [projectId, key, String((item && item.value) == null ? '' : item.value)],
        false
      );
    }
    persistNow();
    return EnvDB.list(projectId);
  }
};

const LogsDB = {
  add(projectId, level, message) {
    const now = Date.now();
    run(
      'INSERT INTO bot_logs (project_id, level, message, created_at) VALUES (?, ?, ?, ?)',
      [projectId, level, String(message), now],
      false
    );
    run(
      `DELETE FROM bot_logs WHERE project_id = ? AND id NOT IN (
        SELECT id FROM bot_logs WHERE project_id = ? ORDER BY id DESC LIMIT 600
      )`,
      [projectId, projectId],
      false
    );
    return { level, message: String(message), created_at: now };
  },
  list(projectId, limit = 300) {
    const rows = queryAll(
      'SELECT level, message, created_at FROM bot_logs WHERE project_id = ? ORDER BY id DESC LIMIT ?',
      [projectId, limit]
    );
    return rows.reverse();
  },
  clear(projectId) {
    run('DELETE FROM bot_logs WHERE project_id = ?', [projectId], true);
  }
};

module.exports = { initDb, persistNow, ProjectsDB, EnvDB, LogsDB };
