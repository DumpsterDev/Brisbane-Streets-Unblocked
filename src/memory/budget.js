// Accounted bytes are estimates, not browser RSS. Reserve before creating the resource.
export class MemoryBudgetError extends Error { constructor(message) { super(message); this.name = 'MemoryBudgetError'; } }
export class MemoryLedger {
  constructor(limitBytes, maxReservations = 1024) {
    if (!(limitBytes > 0) || !Number.isFinite(limitBytes)) throw new TypeError('Finite memory limit required');
    if (!Number.isSafeInteger(maxReservations) || maxReservations < 1) throw new TypeError('Finite reservation count required');
    this.listeners = new Set();
    this.limitBytes = limitBytes; this.maxReservations = maxReservations; this.usedBytes = 0; this.peakBytes = 0; this.count = 0;
  }
  reserve(bytes) {
    if (!Number.isSafeInteger(bytes) || bytes < 0) throw new TypeError('Non-negative byte estimate required');
    if (this.usedBytes + bytes > this.limitBytes || this.count >= this.maxReservations) return null;
    this.usedBytes += bytes; this.count++; this.peakBytes = Math.max(this.peakBytes, this.usedBytes);
    let live = true;
    return { release: () => { if (!live) return; live = false; this.usedBytes -= bytes; this.count--; for (const notify of this.listeners) notify(); } };
  }
  onAvailable(notify) { this.listeners.add(notify); return () => this.listeners.delete(notify); }
  stats() { return { usedBytes: this.usedBytes, peakBytes: this.peakBytes, limitBytes: this.limitBytes, reservations: this.count }; }
}
