import { MemoryBudgetError, MemoryLedger } from './budget.js';
// Idle entries are an LRU. Live leases pin entries; pressure refuses new work rather than destroying a live asset.
export class SharedResourceCache {
  constructor({ maxEntries, limitBytes, dispose }) {
    if (!Number.isSafeInteger(maxEntries) || maxEntries < 1) throw new TypeError('Finite cache entry limit required');
    this.maxEntries = maxEntries; this.ledger = new MemoryLedger(limitBytes); this.dispose = dispose;
    this.entries = new Map(); this.closed = false;
  }
  evict(entry) { this.entries.delete(entry.key); try { this.dispose(entry.value); } finally { entry.ticket.release(); } }
  trim(bytes = 0, needEntry = false) {
    for (const entry of this.entries.values()) {
      if (this.ledger.usedBytes + bytes <= this.ledger.limitBytes && (!needEntry || this.entries.size < this.maxEntries)) break;
      if (!entry.refs) this.evict(entry);
    }
  }
  acquire(key, factory, bytes) {
    if (this.closed) throw new MemoryBudgetError('Cache closed');
    let entry = this.entries.get(key);
    if (!entry) {
      if (!Number.isSafeInteger(bytes) || bytes < 0) throw new TypeError('Byte estimate required');
      this.trim(bytes, true);
      if (this.entries.size >= this.maxEntries) throw new MemoryBudgetError('Cache entries pinned');
      const ticket = this.ledger.reserve(bytes); if (!ticket) throw new MemoryBudgetError('Cache byte budget exhausted');
      try { entry = { key, value: factory(), refs: 0, ticket }; this.entries.set(key, entry); }
      catch (e) { ticket.release(); throw e; }
    }
    this.entries.delete(key); this.entries.set(key, entry); entry.refs++;
    let live = true;
    return { value: entry.value, release: () => {
      if (!live) return; live = false; entry.refs--;
      if (this.closed && !entry.refs) this.evict(entry);
    } };
  }
  close() { this.closed = true; for (const entry of this.entries.values()) if (!entry.refs) this.evict(entry); }
  stats() { let leases = 0; for (const e of this.entries.values()) leases += e.refs; return { entries: this.entries.size, leases, ...this.ledger.stats() }; }
}
