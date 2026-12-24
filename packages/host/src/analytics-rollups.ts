import type { SqliteCompatibleDatabase } from "./sqlite-store";

export interface AnalyticsRollupEntry {
  day: string;
  formId: string;
  submissions: number;
}

export interface AnalyticsRollupRow extends AnalyticsRollupEntry {
  updatedAt: string;
}

/**
 * Durable daily submission rollups. Session retention pruning captures counts
 * here before deleting old submitted sessions so aggregate analytics keep
 * historical totals after raw submissions are removed.
 */
export class AnalyticsRollupStore {
  private readonly db: SqliteCompatibleDatabase;

  constructor(database: unknown) {
    this.db = database as SqliteCompatibleDatabase;
    this.db
      .prepare(
        `CREATE TABLE IF NOT EXISTS analytics_daily_rollups (
          day TEXT NOT NULL,
          form_id TEXT NOT NULL,
          submissions INTEGER NOT NULL DEFAULT 0,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (day, form_id)
        )`,
      )
      .run();
  }

  /** Increment daily submission counts for one or more form/day buckets. */
  addSubmissions(entries: Array<{ day: string; formId: string; count: number }>, now: string): number {
    const statement = this.db.prepare(
      `INSERT INTO analytics_daily_rollups (day, form_id, submissions, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT (day, form_id) DO UPDATE SET
         submissions = analytics_daily_rollups.submissions + excluded.submissions,
         updated_at = excluded.updated_at`,
    );
    let applied = 0;
    for (const entry of entries) {
      const day = entry.day.trim().slice(0, 10);
      const formId = entry.formId.trim();
      const count = Math.floor(entry.count);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !formId || !Number.isFinite(count) || count <= 0) continue;
      statement.run(day, formId, count, now);
      applied += count;
    }
    return applied;
  }

  list(options: { fromDay?: string; toDay?: string; formId?: string } = {}): AnalyticsRollupRow[] {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (options.fromDay) {
      clauses.push("day >= ?");
      params.push(options.fromDay);
    }
    if (options.toDay) {
      clauses.push("day <= ?");
      params.push(options.toDay);
    }
    if (options.formId) {
      clauses.push("form_id = ?");
      params.push(options.formId);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT day, form_id, submissions, updated_at FROM analytics_daily_rollups ${where} ORDER BY day ASC, form_id ASC`)
      .all(...params) as Array<{ day: string; form_id: string; submissions: number; updated_at: string }>;
    return rows.map((row) => ({
      day: row.day,
      formId: row.form_id,
      submissions: Number(row.submissions),
      updatedAt: row.updated_at,
    }));
  }

  /** Delete rollups strictly before `beforeDay` (YYYY-MM-DD). Returns deleted rows. */
  pruneBefore(beforeDay: string): number {
    const day = beforeDay.trim().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return 0;
    const result = this.db.prepare("DELETE FROM analytics_daily_rollups WHERE day < ?").run(day) as { changes?: number };
    return Number(result?.changes ?? 0);
  }
}
