// Explicit ownership; never recursively dispose assets borrowed from another owner.
export const abortError = () => Object.assign(new Error('Resource owner closed or request cancelled'), { name: 'AbortError' });
export class ResourceScope {
  constructor(name) { this.name = name; this.closed = false; this.cleanups = new Set(); this.controller = new AbortController(); }
  get signal() { return this.controller.signal; }
  defer(cleanup) {
    let live = true;
    const release = () => { if (!live) return; live = false; this.cleanups.delete(release); cleanup(); };
    release.forget = () => { live = false; this.cleanups.delete(release); };
    if (this.closed) release(); else this.cleanups.add(release);
    return release;
  }
  own(value, dispose = x => x.dispose()) { this.defer(() => dispose(value)); return value; }
  child(name) {
    const child = new ResourceScope(name), release = this.defer(() => child.close());
    child.defer(() => release.forget()); return child;
  }
  listen(target, type, listener, options) {
    if (this.closed) return () => {};
    target.addEventListener(type, listener, options);
    return this.defer(() => target.removeEventListener(type, listener, options));
  }
  timeout(fn, ms) {
    if (this.closed) return () => {};
    const id = setTimeout(() => { release.forget(); if (!this.closed) fn(); }, ms);
    const release = this.defer(() => clearTimeout(id)); return release;
  }
  async load(factory, dispose = x => x.dispose()) {
    if (this.closed) throw abortError();
    const value = await factory(this.signal);
    if (this.closed) { dispose(value); throw abortError(); }
    return this.own(value, dispose);
  }
  close() {
    if (this.closed) return [];
    this.closed = true; this.controller.abort(); const errors = [];
    for (const release of [...this.cleanups].reverse()) { try { release(); } catch (e) { errors.push(e); } }
    return errors;
  }
}
