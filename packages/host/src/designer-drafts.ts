import type { FormFlow, FormTree } from "@crownforms/core";

interface MinimalDb {
  prepare(sql: string): {
    get(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown[];
    run(...params: unknown[]): unknown;
  };
}

export interface DesignerDraftRecord {
  key: string;
  tree: FormTree;
  flow: FormFlow;
  updatedAt: string;
}

interface DraftRow {
  draft_key: string;
  tree_json: string;
  flow_json: string;
  updated_at: string;
}

export function normalizeDesignerDraftKey(value: unknown): string {
  const key = typeof value === "string" ? value.trim() : "";
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,179}$/.test(key)) {
    throw new Error("Draft keys must start with a letter or number and use only letters, numbers, dots, hyphens, underscores or colons.");
  }
  return key;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** Per-user server-side checkpoints for unpublished flow/form designer changes. */
export class DesignerDraftStore {
  private readonly db: MinimalDb;

  constructor(database: unknown) {
    this.db = database as MinimalDb;
    this.db
      .prepare(
        `CREATE TABLE IF NOT EXISTS designer_drafts (
          user_id TEXT NOT NULL,
          draft_key TEXT NOT NULL,
          tree_json TEXT NOT NULL,
          flow_json TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (user_id, draft_key)
        )`,
      )
      .run();
  }

  getDraft(userId: string, keyInput: unknown): DesignerDraftRecord | undefined {
    const key = normalizeDesignerDraftKey(keyInput);
    const row = this.db
      .prepare("SELECT draft_key, tree_json, flow_json, updated_at FROM designer_drafts WHERE user_id = ? AND draft_key = ?")
      .get(userId, key) as DraftRow | undefined;
    if (!row) return undefined;
    try {
      const tree = JSON.parse(row.tree_json) as unknown;
      const flow = JSON.parse(row.flow_json) as unknown;
      if (!isRecord(tree) || !isRecord(tree.root) || !isRecord(tree.subforms)) return undefined;
      if (!isRecord(flow) || !Array.isArray(flow.stages)) return undefined;
      return {
        key: row.draft_key,
        tree: tree as unknown as FormTree,
        flow: flow as unknown as FormFlow,
        updatedAt: row.updated_at,
      };
    } catch {
      return undefined;
    }
  }

  saveDraft(
    userId: string,
    keyInput: unknown,
    input: { tree: unknown; flow: unknown },
    now: string,
  ): DesignerDraftRecord {
    const key = normalizeDesignerDraftKey(keyInput);
    if (!isRecord(input.tree) || !isRecord(input.tree.root) || !isRecord(input.tree.subforms)) {
      throw new Error("tree must be a designer tree with root and subforms objects.");
    }
    if (!isRecord(input.flow) || !Array.isArray(input.flow.stages)) {
      throw new Error("flow must be a flow object with a stages array.");
    }
    const treeJson = JSON.stringify(input.tree);
    const flowJson = JSON.stringify(input.flow);
    if (treeJson.length + flowJson.length > 2 * 1024 * 1024) {
      throw new Error("Designer draft is too large (limit 2 MiB).");
    }
    this.db
      .prepare(
        `INSERT INTO designer_drafts (user_id, draft_key, tree_json, flow_json, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(user_id, draft_key) DO UPDATE SET
           tree_json = excluded.tree_json,
           flow_json = excluded.flow_json,
           updated_at = excluded.updated_at`,
      )
      .run(userId, key, treeJson, flowJson, now);
    return this.getDraft(userId, key)!;
  }

  deleteDraft(userId: string, keyInput: unknown): boolean {
    const key = normalizeDesignerDraftKey(keyInput);
    const result = this.db
      .prepare("DELETE FROM designer_drafts WHERE user_id = ? AND draft_key = ?")
      .run(userId, key) as { changes?: number } | undefined;
    return Number(result?.changes ?? 0) > 0;
  }
}
