import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

/** Private object storage. Objects are never publicly addressable; every read goes through
 * a permission-checked route in this app. */
export interface ObjectStore {
  readonly name: string;
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<Buffer>;
}

class LocalStore implements ObjectStore {
  readonly name = "local-filesystem";
  constructor(private root: string) {}
  private file(key: string) {
    const p = path.resolve(this.root, key);
    if (!p.startsWith(path.resolve(this.root) + path.sep)) throw new Error("Invalid storage key");
    return p;
  }
  async put(key: string, body: Buffer) {
    const f = this.file(key);
    await mkdir(path.dirname(f), { recursive: true });
    await writeFile(f, body);
  }
  async get(key: string) {
    return readFile(this.file(key));
  }
}

class VercelBlobStore implements ObjectStore {
  readonly name = "vercel-blob-private";
  async put(key: string, body: Buffer, contentType: string) {
    const { put } = await import("@vercel/blob");
    await put(key, body, { access: "private", contentType, addRandomSuffix: false, allowOverwrite: false });
  }
  async get(key: string) {
    const { get } = await import("@vercel/blob");
    const res = await get(key, { access: "private" });
    if (!res || !res.stream) throw new Error("Object not found");
    return Buffer.from(await new Response(res.stream).arrayBuffer());
  }
}

let store: ObjectStore | null = null;
export function objectStore(): ObjectStore {
  if (store) return store;
  const driver = process.env.STORAGE_DRIVER ?? (process.env.VERCEL || process.env.BLOB_READ_WRITE_TOKEN ? "blob" : "local");
  if (driver === "blob") store = new VercelBlobStore();
  else {
    if (process.env.VERCEL) throw new Error("Local file storage is not allowed on Vercel; connect a private Blob store");
    store = new LocalStore(process.env.LOCAL_STORAGE_DIR ?? path.join(process.cwd(), ".local-storage"));
  }
  return store;
}
