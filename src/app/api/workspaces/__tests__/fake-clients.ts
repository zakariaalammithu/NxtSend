/**
 * Minimal in-memory fake of the Supabase clients the Fix-Team routes
 * use: a session client (auth.getUser) and a service-role client
 * (from() + auth.admin.*). No network is touched.
 *
 * Supports the query surface the routes actually use: select / insert
 * / upsert / update / delete with eq / neq / in / order / limit /
 * single / maybeSingle. `select("a, b, workspaces(...)")` returns the
 * stored rows as-is — tests seed rows already shaped the way the
 * route reads them (e.g. membership rows carry a nested `workspaces`
 * object), which is the same contract the real client returns.
 */
import { randomUUID } from "node:crypto";

export type Row = Record<string, unknown>;

export interface FakeAuthCalls {
  signOutUserIds: string[];
  deleteUserIds: string[];
  resetPasswordEmails: string[];
}

export class FakeQuery implements PromiseLike<{ data: unknown; error: { message: string; code?: string } | null }> {
  private mode: "select" | "insert" | "update" | "delete" | "upsert" = "select";
  private payload: unknown = null;
  private onConflict: string[] = [];
  private filters: Array<(row: Row) => boolean> = [];
  private orderSpec: { col: string; ascending: boolean } | null = null;
  private limitN: number | null = null;
  private wantSingle = false;
  private wantMaybeSingle = false;

  constructor(
    private db: FakeDb,
    private table: string
  ) {}

  private rows(): Row[] {
    if (!this.db.tables[this.table]) this.db.tables[this.table] = [];
    return this.db.tables[this.table];
  }

  select(): this {
    return this;
  }
  insert(payload: unknown): this {
    this.mode = "insert";
    this.payload = payload;
    return this;
  }
  upsert(payload: unknown, opts?: { onConflict?: string }): this {
    this.mode = "upsert";
    this.payload = payload;
    this.onConflict = (opts?.onConflict ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    return this;
  }
  update(payload: unknown): this {
    this.mode = "update";
    this.payload = payload;
    return this;
  }
  delete(): this {
    this.mode = "delete";
    return this;
  }
  eq(col: string, val: unknown): this {
    this.filters.push((r) => r[col] === val);
    return this;
  }
  neq(col: string, val: unknown): this {
    this.filters.push((r) => r[col] !== val);
    return this;
  }
  in(col: string, vals: unknown[]): this {
    this.filters.push((r) => (vals as unknown[]).includes(r[col]));
    return this;
  }
  order(col: string, opts?: { ascending?: boolean }): this {
    this.orderSpec = { col, ascending: opts?.ascending !== false };
    return this;
  }
  limit(n: number): this {
    this.limitN = n;
    return this;
  }
  single(): this {
    this.wantSingle = true;
    return this;
  }
  maybeSingle(): this {
    this.wantMaybeSingle = true;
    return this;
  }

  private execute(): { data: unknown; error: { message: string; code?: string } | null } {
    const rows = this.rows();
    const matches = () => rows.filter((r) => this.filters.every((f) => f(r)));
    switch (this.mode) {
      case "insert": {
        const list = Array.isArray(this.payload) ? (this.payload as Row[]) : [this.payload as Row];
        const now = new Date().toISOString();
        const inserted = list.map((p) => {
          const row = { id: randomUUID(), created_at: now, updated_at: now, ...p };
          rows.push(row);
          return row;
        });
        if (this.wantSingle) return { data: inserted[0], error: null };
        if (this.wantMaybeSingle) return { data: inserted[0] ?? null, error: null };
        return { data: inserted, error: null };
      }
      case "upsert": {
        const incoming = {
          id: randomUUID(),
          created_at: new Date().toISOString(),
          ...((this.payload as Row) ?? {}),
        } as Row;
        const idx = rows.findIndex((r) => this.onConflict.every((c) => r[c] === incoming[c]));
        let saved: Row;
        if (idx >= 0) {
          rows[idx] = { ...rows[idx], ...incoming, id: rows[idx].id };
          saved = rows[idx];
        } else {
          rows.push(incoming);
          saved = incoming;
        }
        if (this.wantSingle || this.wantMaybeSingle) return { data: saved, error: null };
        return { data: [saved], error: null };
      }
      case "update": {
        const targets = matches();
        for (const row of targets) Object.assign(row, this.payload as Row);
        if (this.wantSingle || this.wantMaybeSingle) return { data: targets[0] ?? null, error: null };
        return { data: null, error: null };
      }
      case "delete": {
        this.db.tables[this.table] = rows.filter((r) => !this.filters.every((f) => f(r)));
        return { data: null, error: null };
      }
      default: {
        let out = matches();
        if (this.orderSpec) {
          const { col, ascending } = this.orderSpec;
          out = [...out].sort((a, b) => {
            const av = a[col];
            const bv = b[col];
            if (av === bv) return 0;
            if (av == null) return 1;
            if (bv == null) return -1;
            const cmp = typeof av === "number" && typeof bv === "number" ? av - bv : String(av) < String(bv) ? -1 : 1;
            return cmp * (ascending ? 1 : -1);
          });
        }
        if (this.limitN != null) out = out.slice(0, this.limitN);
        if (this.wantSingle) {
          if (out.length === 0) return { data: null, error: { message: "Row not found", code: "PGRST116" } };
          return { data: out[0], error: null };
        }
        if (this.wantMaybeSingle) return { data: out[0] ?? null, error: null };
        return { data: out, error: null };
      }
    }
  }

  then<TResult1 = { data: unknown; error: { message: string; code?: string } | null }, TResult2 = never>(
    onfulfilled?: ((value: { data: unknown; error: { message: string; code?: string } | null }) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null
  ): Promise<TResult1 | TResult2> {
    return Promise.resolve().then(() => this.execute()).then(onfulfilled, onrejected);
  }
}

export interface FakeDb {
  tables: Record<string, Row[]>;
  authCalls: FakeAuthCalls;
  from: (table: string) => FakeQuery;
  auth: {
    getUser: () => Promise<{ data: { user: { id: string; email: string } | null }; error: null }>;
    // NB: resetPasswordForEmail lives on `auth` itself in supabase-js,
    // not under auth.admin.
    resetPasswordForEmail: (email: string) => Promise<{ error: null }>;
    admin: {
      signOut: (userId: string) => Promise<{ error: null }>;
      deleteUser: (userId: string) => Promise<{ error: null }>;
      resetPasswordForEmail: (email: string) => Promise<{ error: null }>;
    };
  };
}

export function createFakeDb(
  initial: Record<string, Row[]> = {},
  sessionUser: { id: string; email: string } | null = null
): FakeDb {
  const db: FakeDb = {
    tables: JSON.parse(JSON.stringify(initial)) as Record<string, Row[]>,
    authCalls: { signOutUserIds: [], deleteUserIds: [], resetPasswordEmails: [] },
    from(table: string) {
      return new FakeQuery(db, table);
    },
    auth: {
      getUser: async () => ({ data: { user: sessionUser }, error: null }),
      // NB: resetPasswordForEmail lives on `auth` itself in supabase-js,
      // not under auth.admin.
      resetPasswordForEmail: async (email: string) => {
        db.authCalls.resetPasswordEmails.push(email);
        return { error: null };
      },
      admin: {
        signOut: async (userId: string) => {
          db.authCalls.signOutUserIds.push(userId);
          return { error: null };
        },
        deleteUser: async (userId: string) => {
          db.authCalls.deleteUserIds.push(userId);
          return { error: null };
        },
        resetPasswordForEmail: async (email: string) => {
          db.authCalls.resetPasswordEmails.push(email);
          return { error: null };
        },
      },
    },
  };
  return db;
}
