import type { VaultBlob } from "../relay/relay-vault";

export interface TimelineEntry { at: string; event: string; detail?: string; txHash?: string }
export interface PersistedSigned { xdr: string; hash: string; maxTime: number; signedAt: string }

/** Non-secret operation record. Never contains private keys, recovery secrets or anchor JWTs. */
export interface OperationRecord {
  id: string;
  anchorId: string;
  wallet: string;
  relay: string;
  assetCode: string;
  operationToken: string;
  state: string;
  interactiveUrl?: string;
  /** SHA-256 digest of the instructions the user confirmed; payment is refused if the live instructions differ. */
  confirmedInstructionsDigest?: string;
  signedPayment?: PersistedSigned;
  signedSweep?: PersistedSigned;
  timeline: TimelineEntry[];
  updatedAt: string;
}

export interface KeyValueStore {
  get<T>(bucket: "operations" | "vaults", key: string): Promise<T | undefined>;
  put<T>(bucket: "operations" | "vaults", key: string, value: T): Promise<void>;
  list<T>(bucket: "operations" | "vaults"): Promise<T[]>;
  delete(bucket: "operations" | "vaults", key: string): Promise<void>;
}

export class MemoryStore implements KeyValueStore {
  private data = { operations: new Map<string, unknown>(), vaults: new Map<string, unknown>() };
  async get<T>(b: "operations" | "vaults", k: string) { return this.data[b].get(k) as T | undefined; }
  async put<T>(b: "operations" | "vaults", k: string, v: T) { this.data[b].set(k, structuredClone(v)); }
  async list<T>(b: "operations" | "vaults") { return [...this.data[b].values()] as T[]; }
  async delete(b: "operations" | "vaults", k: string) { this.data[b].delete(k); }
}

export class IndexedDbStore implements KeyValueStore {
  private dbp: Promise<IDBDatabase> | undefined;
  constructor(private readonly name = "gangway", private readonly idb: IDBFactory = globalThis.indexedDB) {}
  private db(): Promise<IDBDatabase> {
    this.dbp ??= new Promise((resolve, reject) => {
      const req = this.idb.open(this.name, 1);
      req.onupgradeneeded = () => { req.result.createObjectStore("operations"); req.result.createObjectStore("vaults"); };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return this.dbp;
  }
  private async run<T>(bucket: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await this.db();
    return new Promise<T>((resolve, reject) => {
      const tx = db.transaction(bucket, mode);
      const r = fn(tx.objectStore(bucket));
      tx.oncomplete = () => resolve(r.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }
  get<T>(b: "operations" | "vaults", k: string) { return this.run<T | undefined>(b, "readonly", (s) => s.get(k)); }
  async put<T>(b: "operations" | "vaults", k: string, v: T) { await this.run(b, "readwrite", (s) => s.put(v, k)); }
  list<T>(b: "operations" | "vaults") { return this.run<T[]>(b, "readonly", (s) => s.getAll()); }
  async delete(b: "operations" | "vaults", k: string) { await this.run(b, "readwrite", (s) => s.delete(k)); }
}

/** Typed facade used by the relay modules. */
export class OperationStore {
  constructor(private readonly kv: KeyValueStore) {}
  getOperation(id: string) { return this.kv.get<OperationRecord>("operations", id); }
  listOperations() { return this.kv.list<OperationRecord>("operations"); }
  async saveOperation(op: OperationRecord) { await this.kv.put("operations", op.id, { ...op, updatedAt: new Date().toISOString() }); }
  async update(id: string, fn: (o: OperationRecord) => OperationRecord) {
    const cur = await this.getOperation(id);
    if (!cur) throw new Error(`unknown operation ${id}`);
    await this.saveOperation(fn(cur));
  }
  async addTimeline(id: string, e: Omit<TimelineEntry, "at">) {
    await this.update(id, (o) => ({ ...o, timeline: [...o.timeline, { at: new Date().toISOString(), ...e }] }));
  }
  getVault(id: string) { return this.kv.get<VaultBlob>("vaults", id); }
  saveVault(id: string, blob: VaultBlob) { return this.kv.put("vaults", id, blob); }
  /** Only after the relay is verified empty and the user confirmed closure. */
  deleteVault(id: string) { return this.kv.delete("vaults", id); }
}
