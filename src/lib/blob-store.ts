/** Private files outside Supabase (Vercel Blob, free up to 1 GB). Server only. */
export interface FileStore {
  /** Replaces the file when it exists. */
  put(path: string, body: string): Promise<unknown>;
  /** Fails when the file exists. */
  create(path: string, body: string): Promise<unknown>;
  /** null when there is no such file. */
  get(path: string): Promise<string | null>;
  list(prefix: string): Promise<string[]>;
  remove(paths: string[]): Promise<unknown>;
}

export async function blobStore(): Promise<FileStore> {
  const { put, get, list, del } = await import("@vercel/blob");
  const write = (path: string, body: string, allowOverwrite: boolean) =>
    put(path, body, { access: "private", contentType: "application/json", allowOverwrite });
  return {
    put: (path, body) => write(path, body, true),
    create: (path, body) => write(path, body, false),
    get: async (path) => {
      const file = await get(path, { access: "private", useCache: false });
      return file?.stream ? new Response(file.stream).text() : null;
    },
    list: async (prefix) => {
      const paths: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await list({ prefix, limit: 1000, cursor });
        paths.push(...page.blobs.map((blob) => blob.pathname));
        cursor = page.hasMore ? page.cursor : undefined;
      } while (cursor);
      return paths;
    },
    remove: (paths) => del(paths),
  };
}
