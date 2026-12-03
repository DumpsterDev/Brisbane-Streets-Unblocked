// The action lifecycle for one person at a time: validate -> enter -> update ... -> exit, then exactly one result.
// An NPC saying "I'll show you" is not success: an action succeeds only when the world confirms it (the route arrived,
// the seat was sat on, the person being shown the way got there). Timing runs on simulation time (dt), never on
// setTimeout, so a paused game pauses actions too, and a paused action (someone talking to them) doesn't time out.
//   new ActionRunner(handlers, emit, { log })
//   start(npc, request, context) -> { accepted, actionId?, reason? }   an invalid request never cancels a valid action
//   update(npc, dt, context)       the handler's update; a result { state, reason } finishes it
//   cancel(npc, reason)            -> the action's exit, then a 'cancelled' result
// Handlers: { timeout?, validate(npc, request, ctx) -> { ok, reason }, enter(npc, action, ctx), update(npc, action, dt, ctx)
//   -> null | { state: 'succeeded' | 'failed', reason }, exit(npc, action, state), paused?(npc, action, ctx) }.
// Results: { type: 'npc_action_result', npcId, actionId, action, targetId, state, reason, elapsed, request }.
import { newId } from './identity.js';

export const TERMINAL = new Set(['succeeded', 'failed', 'cancelled']);

export class ActionRunner {
  constructor(handlers, emit, { log = (...a) => console.warn(...a) } = {}) {
    this.handlers = handlers;
    this.emit = emit;
    this.log = log;
    this.active = new Map();
    this.stats = { started: 0, rejected: 0, succeeded: 0, failed: 0, cancelled: 0, errors: 0 };
  }
  current(npc) { return this.active.get(npc) || null; }

  start(npc, request, context = {}) {
    const handler = request && this.handlers[request.type];
    if (!handler) { this.stats.rejected++; return { accepted: false, reason: 'unsupported_action' }; }
    let check;
    try { check = handler.validate(npc, request, context) || { ok: false, reason: 'invalid' }; }
    catch (err) { this._err('validate', npc, request, err); check = { ok: false, reason: 'validate_failed' }; }
    if (!check.ok) { this.stats.rejected++; return { accepted: false, reason: check.reason || 'invalid' }; }
    // Invalid requests must not cancel a valid current action: only now does the old one go.
    this.cancel(npc, 'replaced');
    const action = { id: newId('act'), request, state: 'running', elapsed: 0, timeout: request.timeout ?? handler.timeout ?? 30, data: {} };
    this.active.set(npc, action);
    this.stats.started++;
    try {
      handler.enter(npc, action, context);
    } catch (err) {
      this._err('enter', npc, request, err);
      this.finish(npc, 'failed', err?.code || err?.message?.match(/^[a-z_]+$/)?.[0] || 'start_failed');
      return { accepted: false, reason: action.failReason || 'start_failed' };
    }
    return { accepted: true, actionId: action.id };
  }

  update(npc, dt, context = {}) {
    const action = this.active.get(npc);
    if (!action) return;
    const handler = this.handlers[action.request.type];
    let paused = false;
    try { paused = !!(handler.paused?.(npc, action, context) || context.paused?.(npc, action)); }
    catch (err) { this._err('paused', npc, action.request, err); }
    if (!paused) action.elapsed += dt;
    if (action.elapsed >= action.timeout) { this.finish(npc, 'failed', 'timeout'); return; }
    let result;
    try {
      result = handler.update(npc, action, paused ? 0 : dt, context);
    } catch (err) {
      this._err('update', npc, action.request, err);
      this.finish(npc, 'failed', 'execution_failed');
      return;
    }
    if (result?.state) {
      if (!TERMINAL.has(result.state) || result.state === 'cancelled') {
        this._err('update', npc, action.request, new Error(`invalid terminal state ${result.state}`));
        this.finish(npc, 'failed', 'invalid_state');
      } else this.finish(npc, result.state, result.reason);
    }
  }

  cancel(npc, reason = 'cancelled') { return this.finish(npc, 'cancelled', reason); }

  /** finish npc's action (once: it is removed first, so cleanup can't finish it twice) */
  finish(npc, state, reason) {
    const action = this.active.get(npc);
    if (!action) return false;
    this.active.delete(npc);
    if (!TERMINAL.has(state)) { this._err('finish', npc, action.request, new Error(`invalid terminal state ${state}`)); state = 'failed'; reason = 'invalid_state'; }
    action.state = state;
    if (state === 'failed') action.failReason = reason;
    const handler = this.handlers[action.request.type];
    try {
      handler.exit(npc, action, state);
    } catch (err) {
      this._err('exit', npc, action.request, err);
    } finally {
      this.stats[state]++;
      const res = { type: 'npc_action_result', npcId: npc?.npcIdentity?.id ?? null, actionId: action.id, action: action.request.type,
        targetId: action.request.targetId ?? null, state, reason: reason ?? null, elapsed: Math.round(action.elapsed * 100) / 100, request: action.request };
      try { this.emit(res, npc); } catch (err) { this._err('emit', npc, action.request, err); }
    }
    return true;
  }
  cancelAll(reason = 'cancelled') { for (const npc of [...this.active.keys()]) this.cancel(npc, reason); }
  _err(phase, npc, request, err) {
    this.stats.errors++;
    try { this.log(`[npc] action ${request?.type ?? '?'} ${phase} failed for ${npc?.npcIdentity?.id ?? '?'} (target ${request?.targetId ?? '-'}):`, err?.message || err); } catch { /* the log itself */ }
  }
}

/** an Error with a reason code for the result ('route_blocked', 'seat_taken'...) */
export function fail(code) { const e = new Error(code); e.code = code; return e; }
