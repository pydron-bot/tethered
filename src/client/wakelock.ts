/**
 * Keeps the screen on while a match is running (playing or watching), using the Screen Wake Lock API.
 * Browsers drop the lock whenever the tab is hidden, so it is asked for again when the tab comes back.
 * Unsupported browsers, insecure origins and refusals (battery saver, no user gesture yet) are ignored:
 * the screen then just sleeps as usual.
 */
export class ScreenAwake {
  /** Player setting: false never takes the lock. */
  enabled = true;
  private wanted = false;
  private lock: WakeLockSentinel | null = null;
  private pending = false;

  constructor() {
    document.addEventListener('visibilitychange', () => this.sync());
    // A first tap or key press counts as a user gesture where the browser insists on one.
    for (const ev of ['pointerdown', 'keydown']) addEventListener(ev, () => this.sync(), { capture: true, passive: true });
  }

  /** Whether the game would like the screen kept on right now (a match is running). */
  want(on: boolean): void {
    this.wanted = on;
    this.sync();
  }

  get held(): boolean {
    return this.lock !== null && !this.lock.released;
  }

  sync(): void {
    const should = this.enabled && this.wanted && document.visibilityState === 'visible';
    if (!should) {
      const l = this.lock;
      this.lock = null;
      l?.release().catch(() => {});
      return;
    }
    if (this.held || this.pending || !('wakeLock' in navigator)) return;
    this.pending = true;
    navigator.wakeLock
      .request('screen')
      .then((l) => {
        this.lock = l;
        l.addEventListener('release', () => {
          if (this.lock === l) this.lock = null;
        });
        // The game may have stopped wanting it while the request was in flight.
        if (!(this.enabled && this.wanted)) this.sync();
      })
      .catch(() => {})
      .finally(() => {
        this.pending = false;
      });
  }
}
