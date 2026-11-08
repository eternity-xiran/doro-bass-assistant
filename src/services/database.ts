/**
 * 数据库初始化骨架（平台托管，业务代码不要绕开它拿句柄）
 *
 * 为什么存在这个文件——三条硬理由：
 *
 * 1. 迁移完成后才发布句柄。"opened 不等于 initialized"：openDatabaseAsync 返回后
 *    schema 可能还没建好，业务此时拿到句柄就查询，会得到 "no such table"。这个竞态
 *    在 Web 预览（wasm + Worker，IO 慢）下高概率出现，在真机上同样存在只是窗口更小。
 *    本骨架用 Promise 锁保证：句柄只在全部迁移执行完之后对外可见。
 *
 * 2. 全应用统一初始化入口。模块级单例 + 并发去重（in-flight Promise 复用）避免业务
 *    各自打开数据库、并发执行迁移或使用不一致的连接配置。SQLiteProvider/
 *    useSQLiteContext 是 Expo 官方支持的另一种架构；如果选用 Provider，应由 onInit
 *    统一管理迁移，并替代本骨架，不要对同一个数据库混用两套初始化入口。
 *
 * 3. 只用 async API。Web 预览环境没有 SharedArrayBuffer，sync 系（openDatabaseSync/
 *    execSync/getAllSync 等）会直接崩；Expo 官方也推荐 async 路径，async 等价物
 *    功能完全一致，禁用不损失任何能力。同理 withExclusiveTransactionAsync 在 Web
 *    实现中不受支持，事务一律用 withTransactionAsync。
 */
import * as SQLite from 'expo-sqlite';

export interface Migration {
  /** 递增整数版本号，从 1 开始；执行成功后写入 PRAGMA user_version */
  version: number;
  /** 该版本要执行的 DDL/DML 语句，整个版本在一个事务里原子执行 */
  statements: string[];
}

export const DB_NAME = 'app.db';

/**
 * 全部 schema 迁移都登记在这里（version 递增），业务代码不要在别处执行 DDL。
 * 示例：
 *   { version: 1, statements: ['CREATE TABLE IF NOT EXISTS todo (id INTEGER PRIMARY KEY, title TEXT NOT NULL)'] }
 */
export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    statements: [
      `CREATE TABLE IF NOT EXISTS practice_sessions (
        id TEXT PRIMARY KEY,
        user_id TEXT,
        lesson_id TEXT,
        task_title TEXT NOT NULL,
        target_bpm INTEGER NOT NULL DEFAULT 60,
        duration_sec INTEGER NOT NULL DEFAULT 0,
        posture_score INTEGER,
        accuracy_score INTEGER,
        rhythm_score INTEGER,
        overall_score INTEGER,
        note_hits INTEGER NOT NULL DEFAULT 0,
        note_total INTEGER NOT NULL DEFAULT 0,
        avg_offset_ms REAL,
        offset_std_ms REAL,
        issues_json TEXT NOT NULL DEFAULT '[]',
        camera_available INTEGER NOT NULL DEFAULT 1,
        ai_advice TEXT,
        advice_status TEXT NOT NULL DEFAULT 'pending',
        synced INTEGER NOT NULL DEFAULT 0,
        started_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL DEFAULT (CAST(strftime('%s','now') AS INTEGER) * 1000)
      )`,
      'CREATE INDEX IF NOT EXISTS idx_local_sessions_started ON practice_sessions (started_at DESC)',
      `CREATE TABLE IF NOT EXISTS chat_messages (
        id TEXT PRIMARY KEY,
        role TEXT NOT NULL,
        content TEXT NOT NULL,
        image_url TEXT,
        created_at INTEGER NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS sync_queue (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        entity TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        op TEXT NOT NULL,
        payload TEXT NOT NULL,
        created_at INTEGER NOT NULL DEFAULT (CAST(strftime('%s','now') AS INTEGER) * 1000)
      )`,
    ],
  },
  {
    version: 2,
    statements: [
      // 逐音符声学检测结果与音准数据来源（'acoustic' | 'tap'）
      "ALTER TABLE practice_sessions ADD COLUMN pitch_source TEXT NOT NULL DEFAULT 'tap'",
      'ALTER TABLE practice_sessions ADD COLUMN note_results_json TEXT',
      'ALTER TABLE practice_sessions ADD COLUMN avg_cents_error REAL',
    ],
  },
  {
    version: 3,
    statements: [
      // 判定模式（'continuous' 持续监听 / 'window' 按拍窗口）与连击、完美命中统计
      "ALTER TABLE practice_sessions ADD COLUMN judgment_mode TEXT NOT NULL DEFAULT 'window'",
      'ALTER TABLE practice_sessions ADD COLUMN best_streak INTEGER NOT NULL DEFAULT 0',
      'ALTER TABLE practice_sessions ADD COLUMN perfect_count INTEGER NOT NULL DEFAULT 0',
    ],
  },
  {
    version: 4,
    statements: [
      // 姿势观察时间线（替代旧「扣分制」姿势分）：[{t,part,severity,label,frameUri}]
      'ALTER TABLE practice_sessions ADD COLUMN posture_log_json TEXT',
      'ALTER TABLE practice_sessions ADD COLUMN posture_checks INTEGER NOT NULL DEFAULT 0',
      'ALTER TABLE practice_sessions ADD COLUMN posture_issues_found INTEGER NOT NULL DEFAULT 0',
      'ALTER TABLE practice_sessions ADD COLUMN posture_major_count INTEGER NOT NULL DEFAULT 0',
      'ALTER TABLE practice_sessions ADD COLUMN posture_skipped INTEGER NOT NULL DEFAULT 0',
    ],
  },
  {
    version: 5,
    statements: [
      // 本机问答历史按账号隔离：旧记录为 NULL，登录时归入当前账号，游客作用域只认 NULL
      'ALTER TABLE chat_messages ADD COLUMN user_id TEXT',
      'CREATE INDEX IF NOT EXISTS idx_local_messages_created ON chat_messages (created_at DESC)',
      'CREATE INDEX IF NOT EXISTS idx_local_sessions_user ON practice_sessions (user_id, started_at DESC)',
    ],
  },
  {
    version: 6,
    statements: [
      // 逐次视觉复核明细（不含图片）：issue_type / candidate_code / region / supports / confidence / unclear / latency_ms / crop_failed
      'ALTER TABLE practice_sessions ADD COLUMN posture_checks_json TEXT',
      // 「拍照→裁剪→上传→返回」实测时延分位数，0 表示本次没有样本
      'ALTER TABLE practice_sessions ADD COLUMN verify_latency_p50 INTEGER NOT NULL DEFAULT 0',
      'ALTER TABLE practice_sessions ADD COLUMN verify_latency_p95 INTEGER NOT NULL DEFAULT 0',
    ],
  },
  {
    version: 7,
    statements: [
      // 实时练习（节拍器自由走、进度跟用户走）的独立结果表。
      // 不复用 practice_sessions：那张表的评分口径是"固定节拍网格"，
      // 而实时练习里中断段不参与节奏判定，混在一起会让两套口径互相污染。
      `CREATE TABLE IF NOT EXISTS live_runs (
        id TEXT PRIMARY KEY,
        user_id TEXT,
        lesson_id TEXT,
        task_title TEXT NOT NULL,
        bpm INTEGER NOT NULL,
        duration_sec INTEGER NOT NULL DEFAULT 0,
        interruptions INTEGER NOT NULL DEFAULT 0,
        attempt_count INTEGER NOT NULL DEFAULT 0,
        last_accuracy INTEGER,
        repeat_positions_json TEXT NOT NULL DEFAULT '[]',
        attempts_json TEXT NOT NULL DEFAULT '[]',
        created_at INTEGER NOT NULL
      )`,
      'CREATE INDEX IF NOT EXISTS idx_live_runs_created ON live_runs (created_at DESC)',
      'CREATE INDEX IF NOT EXISTS idx_live_runs_user ON live_runs (user_id, created_at DESC)',
    ],
  },
];

let db: SQLite.SQLiteDatabase | null = null;
let initPromise: Promise<SQLite.SQLiteDatabase> | null = null;

function validateMigrations(migrations: Migration[]): void {
  const versions = new Set<number>();

  for (const migration of migrations) {
    if (!Number.isSafeInteger(migration.version) || migration.version <= 0) {
      throw new Error(`[database] 非法迁移版本号: ${String(migration.version)}`);
    }
    if (versions.has(migration.version)) {
      throw new Error(`[database] 重复的迁移版本号: ${migration.version}`);
    }
    versions.add(migration.version);

    for (const statement of migration.statements) {
      if (!statement.trim()) {
        throw new Error(`[database] 迁移 ${migration.version} 包含空 SQL`);
      }
    }
  }
}

async function runMigrations(handle: SQLite.SQLiteDatabase): Promise<void> {
  validateMigrations(MIGRATIONS);
  const row = await handle.getFirstAsync<{ user_version: number }>('PRAGMA user_version');
  const current = row?.user_version ?? 0;
  const pending = MIGRATIONS
    .filter((migration) => migration.version > current)
    .sort((a, b) => a.version - b.version);

  for (const migration of pending) {
    await handle.withTransactionAsync(async () => {
      for (const statement of migration.statements) {
        await handle.execAsync(statement);
      }
      await handle.execAsync(`PRAGMA user_version = ${migration.version}`);
    });
  }
}

/**
 * 获取数据库句柄的唯一入口。可在任意处并发调用：
 * 已初始化直接返回；初始化进行中复用同一个 Promise；失败后允许重试。
 */
export async function initDatabase(): Promise<SQLite.SQLiteDatabase> {
  if (db) return db;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    const next = await SQLite.openDatabaseAsync(DB_NAME);
    try {
      // journal_mode / foreign_keys 都是连接级配置，SQLite 禁止在迁移事务内切换。
      await next.execAsync('PRAGMA journal_mode = WAL');
      await next.execAsync('PRAGMA foreign_keys = ON');
      await runMigrations(next);
      db = next; // 最后发布：迁移没跑完之前，任何调用方都拿不到句柄
      return next;
    } catch (error) {
      // 失败句柄从未对外发布，可以安全关闭，避免下次重试再打开同名句柄。
      try {
        await next.closeAsync();
      } catch {
        // 保留原始初始化错误。
      }
      throw error;
    }
  })();

  try {
    return await initPromise;
  } finally {
    if (!db) initPromise = null; // 初始化失败则重置，下一次调用可重试
  }
}
