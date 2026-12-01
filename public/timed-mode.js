(function (root) {
  'use strict';
  const TURN_MS = 120000;

  function penalty(elapsedMs) {
    const elapsed = Number.isFinite(elapsedMs) ? Math.max(0, elapsedMs) : 0;
    return { dc: Math.min(3, Math.floor(elapsed / 30000)), disadvantage: elapsed >= TURN_MS };
  }

  // Wall-clock based so background tabs cannot slow the countdown. Holding for
  // a submitted action is separate from the player's explicit pause button.
  class TurnTimer {
    constructor(now = Date.now) {
      this.now = now;
      this.reset();
    }
    reset() {
      this.spent = 0;
      this.paused = false;
      this.held = false;
      this.since = this.now();
    }
    elapsed() {
      return Math.min(TURN_MS, this.spent + (this.paused || this.held ? 0 : Math.max(0, this.now() - this.since)));
    }
    update(change) {
      this.spent = this.elapsed();
      Object.assign(this, change);
      this.since = this.now();
    }
    hold(elapsed = this.elapsed()) {
      this.spent = Math.min(TURN_MS, Math.max(0, elapsed));
      this.held = true;
      this.since = this.now();
    }
    release() { this.update({ held: false }); }
    togglePause() { this.update({ paused: !this.paused }); }
    snapshot() {
      return { elapsed: this.elapsed(), paused: this.paused, held: this.held, savedAt: this.now() };
    }
    restore(saved) {
      this.reset();
      if (!saved || !Number.isFinite(saved.elapsed) || !Number.isFinite(saved.savedAt)) return;
      this.paused = saved.paused === true;
      this.spent = Math.min(TURN_MS, Math.max(0, saved.elapsed) +
        (this.paused || saved.held ? 0 : Math.max(0, this.now() - saved.savedAt)));
    }
  }
  const api = { TURN_MS, penalty, TurnTimer };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.EMSTimedMode = api;
})(typeof window === 'object' ? window : globalThis);
