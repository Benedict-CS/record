/** PostgREST returns at most 1000 rows per request. */
const PAGE_SIZE = 1000;

type Answer = PromiseLike<{ data: unknown; error: { message: string } | null }>;

/** Rows of a query, or a throw: a failed read must never look like "no rows". */
export async function rowsOf<T>(query: Answer): Promise<T[]> {
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return (data ?? []) as T[];
}

/** Every page of a query. `page` must apply a stable order and the given range. */
export async function allRowsOf<T>(page: (from: number, to: number) => Answer): Promise<T[]> {
  const rows: T[] = [];
  for (;;) {
    const next = await rowsOf<T>(page(rows.length, rows.length + PAGE_SIZE - 1));
    rows.push(...next);
    if (next.length < PAGE_SIZE) return rows;
  }
}
