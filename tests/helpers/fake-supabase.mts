/* An in-memory stand-in for the service client, enough for the Users page
 * and invitation routes: tables with eq / is / not-is-null / gt filters,
 * insert / update / upsert / delete / select, a few RPCs, and the GoTrue
 * admin API (createUser, getUserById, updateUserById, deleteUser). */

type Row = Record<string, unknown>;
type Filter = (row: Row) => boolean;

export interface FakeAuthUser {
  id: string;
  email: string;
  password?: string;
  last_sign_in_at: string | null;
  user_metadata: Record<string, unknown>;
  app_metadata?: Record<string, unknown>;
}

export function fakeSupabase(options: { rpc?: Record<string, (args: Record<string, unknown>) => unknown> } = {}) {
  const tables: Record<string, Row[]> = {};
  const users = new Map<string, FakeAuthUser>();
  const calls: { table: string; op: string; value?: unknown }[] = [];
  const table = (name: string) => (tables[name] ??= []);

  function query(name: string) {
    const filters: Filter[] = [];
    let op: "select" | "insert" | "update" | "upsert" | "delete" = "select";
    let value: Row | Row[] | undefined;
    let returning = false;
    let single = false;
    let limit = Infinity;

    const run = () => {
      const rows = table(name);
      const matches = () => rows.filter((row) => filters.every((f) => f(row)));
      let result: Row[] = [];
      if (op === "select") result = matches();
      if (op === "insert") {
        const added = (Array.isArray(value) ? value : [value!]).map((row) => ({ id: crypto.randomUUID(), ...row }));
        rows.push(...added);
        result = added;
      }
      if (op === "upsert") {
        const row = value as Row;
        const key = "user_id" in row ? "user_id" : "id";
        const existing = rows.find((r) => r[key] === row[key]);
        if (existing) Object.assign(existing, row);
        else rows.push({ ...row });
        result = [row];
      }
      if (op === "update") {
        result = matches();
        for (const row of result) Object.assign(row, value);
      }
      if (op === "delete") {
        result = matches();
        tables[name] = rows.filter((row) => !result.includes(row));
      }
      calls.push({ table: name, op, value });
      result = result.slice(0, limit);
      if (single) return { data: result[0] ?? null, error: null };
      return { data: op === "select" || returning ? result : null, error: null };
    };

    const builder = {
      select: () => {
        if (op !== "select") returning = true;
        return builder;
      },
      insert: (v: Row | Row[]) => ((op = "insert"), (value = v), builder),
      update: (v: Row) => ((op = "update"), (value = v), builder),
      upsert: (v: Row) => ((op = "upsert"), (value = v), builder),
      delete: () => ((op = "delete"), builder),
      eq: (column: string, v: unknown) => (filters.push((row) => row[column] === v), builder),
      is: (column: string, v: unknown) => (filters.push((row) => (row[column] ?? null) === v), builder),
      not: (column: string, operator: string, v: unknown) => {
        if (operator === "is" && v === null) filters.push((row) => row[column] !== null && row[column] !== undefined);
        return builder;
      },
      gt: (column: string, v: string) => (filters.push((row) => String(row[column]) > v), builder),
      order: () => builder,
      limit: (n: number) => ((limit = n), builder),
      maybeSingle: async () => ((single = true), run()),
      then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) => {
        try {
          return Promise.resolve(run()).then(resolve, reject);
        } catch (err) {
          return Promise.reject(err).then(resolve, reject);
        }
      },
    };
    return builder;
  }

  const svc = {
    from: (name: string) => query(name),
    rpc: async (name: string, args: Record<string, unknown>) => {
      const handler = options.rpc?.[name];
      if (!handler) return { data: null, error: { message: `no rpc ${name}` } };
      return { data: handler(args), error: null };
    },
    auth: {
      admin: {
        createUser: async (input: { email: string; user_metadata?: Record<string, unknown> }) => {
          if ([...users.values()].some((u) => u.email === input.email)) {
            return { data: { user: null }, error: { status: 422, message: "A user with this email address has already been registered" } };
          }
          const user: FakeAuthUser = { id: crypto.randomUUID(), email: input.email, last_sign_in_at: null, user_metadata: input.user_metadata ?? {} };
          users.set(user.id, user);
          return { data: { user }, error: null };
        },
        getUserById: async (id: string) => {
          const user = users.get(id);
          return user ? { data: { user }, error: null } : { data: { user: null }, error: { status: 404, message: "User not found" } };
        },
        updateUserById: async (id: string, patch: { password?: string; user_metadata?: Record<string, unknown> }) => {
          const user = users.get(id);
          if (!user) return { data: { user: null }, error: { status: 404, message: "User not found" } };
          if (patch.password && /^password/i.test(patch.password)) {
            return { data: { user: null }, error: { status: 422, message: "Password is known to be weak" } };
          }
          const { user_metadata, ...rest } = patch;
          Object.assign(user, rest);
          if (user_metadata) user.user_metadata = { ...user.user_metadata, ...user_metadata };
          return { data: { user }, error: null };
        },
        deleteUser: async (id: string) => {
          users.delete(id);
          // ON DELETE CASCADE from auth.users.
          for (const name of ["profiles", "user_invitations", "user_ai_quotas"]) {
            tables[name] = table(name).filter((row) => row.id !== id && row.user_id !== id);
          }
          return { data: {}, error: null };
        },
      },
    },
  };
  return { svc, tables, users, calls, table };
}
