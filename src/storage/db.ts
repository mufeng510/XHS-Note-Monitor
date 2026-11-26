import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

export type Db = Database.Database;

export interface OpenOptions {
  readonly filename: string;
  /** 测试环境可关闭备份，默认迁移前备份 */
  readonly backupBeforeMigration?: boolean;
  readonly backupDir?: string;
}

const PRAGMAS = [
  'PRAGMA journal_mode=WAL;',
  'PRAGMA foreign_keys=ON;',
  'PRAGMA synchronous=FULL;',
  'PRAGMA busy_timeout=5000;'
] as const;

function nowIso(): string {
  return new Date().toISOString();
}

function migrationDir(): string {
  return path.join(__dirname, 'migrations');
}

function listMigrations(): Array<{ version: number; name: string; sql: string }> {
  const dir = migrationDir();
  return fs
    .readdirSync(dir)
    .filter((f) => /^\d+_.*\.sql$/.test(f))
    .sort()
    .map((file) => ({
      version: Number(file.slice(0, 4)),
      name: file,
      sql: fs.readFileSync(path.join(dir, file), 'utf8')
    }));
}

/** 打开连接、应用 PRAGMA、执行版本化迁移（单事务 + 迁移前备份）。 */
export function openDatabase(options: OpenOptions): Db {
  const db = new Database(options.filename);
  for (const pragma of PRAGMAS) db.exec(pragma);

  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL,
      checksum TEXT
    );
  `);

  const applied = new Set<number>(
    (db.prepare('SELECT version FROM schema_migrations').all() as Array<{ version: number }>).map(
      (r) => r.version
    )
  );
  const pending = listMigrations().filter((m) => !applied.has(m.version));

  if (pending.length > 0 && options.backupBeforeMigration !== false) {
    const dir = options.backupDir ?? path.dirname(options.filename);
    fs.mkdirSync(dir, { recursive: true });
    const stamp = nowIso().replace(/[:.]/g, '-');
    fs.copyFileSync(
      options.filename,
      path.join(dir, `pre-migration-${stamp}.db`)
    );
  }

  const record = db.prepare(
    'INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)'
  );
  for (const migration of pending) {
    const apply = db.transaction(() => {
      db.exec(migration.sql);
      record.run(migration.version, migration.name, nowIso());
      db.pragma(`user_version = ${migration.version}`);
    });
    apply();
  }
  return db;
}
