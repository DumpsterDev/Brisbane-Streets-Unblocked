import { MemoryBudgetError, MemoryLedger } from './budget.js';
import { abortError } from './lifetime.js';
// Active reservations survive cancellation until the operation actually settles. Never start replacement work early.
export class BoundedTaskQueue {
  constructor({ concurrency = 2, maxQueued = 256, limitBytes, ledger = new MemoryLedger(limitBytes) }) {
    if (!Number.isSafeInteger(concurrency) || concurrency < 1 || !Number.isSafeInteger(maxQueued) || maxQueued < 1)
      throw new TypeError('Finite positive loading limits required');
    this.concurrency = concurrency; this.maxQueued = maxQueued; this.ledger = ledger;
    this.pending = []; this.active = new Set(); this.closed = false;
    this.unsubscribe = ledger.onAvailable(() => this.pump());
  }
  run(factory, { bytes, signal } = {}) {
    if (this.closed || signal?.aborted) return Promise.reject(abortError());
    if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > this.ledger.limitBytes || this.pending.length >= this.maxQueued)
      return Promise.reject(new MemoryBudgetError('Loading queue admission refused'));
    return new Promise((resolve, reject) => {
      const job = { factory, bytes, signal, resolve, reject, ac: new AbortController() };
      job.cancel = () => {
        job.ac.abort(); const i = this.pending.indexOf(job);
        if (i >= 0) { this.pending.splice(i, 1); signal?.removeEventListener('abort', job.cancel); reject(abortError()); }
      };
      signal?.addEventListener('abort', job.cancel, { once: true });
      this.pending.push(job); this.pump();
    });
  }
  pump() {
    if (this.closed) return;
    while (this.active.size < this.concurrency && this.pending.length) {
      const job = this.pending[0], ticket = this.ledger.reserve(job.bytes); if (!ticket) return;
      this.pending.shift(); this.active.add(job);
      const finish = () => {
        ticket.release(); this.active.delete(job); job.signal?.removeEventListener('abort', job.cancel); this.pump();
      };
      Promise.resolve().then(() => { if (job.ac.signal.aborted) throw abortError(); return job.factory(job.ac.signal); })
        .then(value => { finish(); if (job.ac.signal.aborted) job.reject(abortError()); else job.resolve(value); },
          error => { finish(); job.reject(error); });
    }
  }
  close() {
    if (this.closed) return; this.closed = true; this.unsubscribe();
    for (const job of [...this.pending]) job.cancel();
    for (const job of this.active) job.ac.abort();
  }
  stats() { return { active: this.active.size, queued: this.pending.length, ...this.ledger.stats() }; }
}
