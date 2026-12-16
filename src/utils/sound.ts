type SoundWindow = Window &
  typeof globalThis & {
    webkitAudioContext?: typeof AudioContext;
  };

type ExtendedAudioContextState = AudioContextState | 'interrupted';

const STALE_SOUND_WINDOW_MS = 350;
const RESUME_TIMEOUT_MS = 250;

export class SoundEngine {
  private ctx: AudioContext | null = null;
  private enabled = true;
  private listenersAttached = false;
  private resumePromise: Promise<AudioContext | null> | null = null;
  private wedged = false;
  private unlockedContexts = new WeakSet<AudioContext>();

  private getAudioContextCtor(): typeof AudioContext | undefined {
    if (typeof window === 'undefined') return undefined;
    const win = window as SoundWindow;
    return win.AudioContext || win.webkitAudioContext;
  }

  private ensureLifecycleListeners(): void {
    if (this.listenersAttached || typeof window === 'undefined') return;
    this.listenersAttached = true;

    const handleGesture = () => {
      if (!this.enabled) return;
      if (!this.ctx || (this.ctx.state as ExtendedAudioContextState) !== 'running' || this.wedged) {
        void this.unlock();
      }
    };

    const handleVisibilityResume = () => {
      if (!this.enabled) return;
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      if (this.ctx && (this.ctx.state as ExtendedAudioContextState) !== 'running') {
        void this.resumeOrRecreateContext(false);
      }
    };

    window.addEventListener('pointerdown', handleGesture, { capture: true, passive: true });
    window.addEventListener('touchstart', handleGesture, { capture: true, passive: true });
    window.addEventListener('keydown', handleGesture, { capture: true, passive: true });
    window.addEventListener('click', handleGesture, { capture: true, passive: true });
    window.addEventListener('pageshow', handleVisibilityResume, { passive: true });
    window.addEventListener('focus', handleVisibilityResume, { passive: true });
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityResume, { passive: true });
    }
  }

  private discardContext(target?: AudioContext | null): void {
    const ctx = target ?? this.ctx;
    if (!ctx) return;
    if (ctx === this.ctx) {
      this.ctx = null;
    }
    this.wedged = false;
    try {
      if ((ctx.state as ExtendedAudioContextState) !== 'closed' && typeof ctx.close === 'function') {
        void ctx.close().catch(() => {});
      }
    } catch {
      // Ignore close errors on already-closed contexts
    }
  }

  private createContext(): AudioContext | null {
    const AudioCtx = this.getAudioContextCtor();
    if (!AudioCtx) return null;
    try {
      const ctx = new AudioCtx();
      this.wedged = false;
      ctx.onstatechange = () => {
        if (this.ctx !== ctx) return;
        const st = ctx.state as ExtendedAudioContextState;
        if (st === 'closed') {
          this.ctx = null;
          this.wedged = false;
        } else if (st === 'running') {
          this.wedged = false;
        }
      };
      this.ctx = ctx;
      return ctx;
    } catch {
      return null;
    }
  }

  private primeHardware(ctx: AudioContext): void {
    if (this.unlockedContexts.has(ctx)) return;
    if ((ctx.state as ExtendedAudioContextState) !== 'running') return;
    try {
      if (typeof ctx.createBuffer === 'function' && typeof ctx.createBufferSource === 'function') {
        const buffer = ctx.createBuffer(1, 1, 22050);
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.connect(ctx.destination);
        source.onended = () => {
          try {
            source.disconnect();
          } catch {
            // Ignore disconnect errors
          }
        };
        source.start(0);
      }
      this.unlockedContexts.add(ctx);
    } catch {
      // Ignore hardware prime failures
    }
  }

  private async attemptResume(ctx: AudioContext): Promise<boolean> {
    const state = ctx.state as ExtendedAudioContextState;
    if (state === 'running') return true;
    if (state === 'closed' || typeof ctx.resume !== 'function') return false;

    try {
      await Promise.race([
        ctx.resume(),
        new Promise<void>((resolve) => setTimeout(resolve, RESUME_TIMEOUT_MS)),
      ]);
      return (ctx.state as ExtendedAudioContextState) === 'running';
    } catch {
      return false;
    }
  }

  private resumeOrRecreateContext(fromUserGesture: boolean): Promise<AudioContext | null> {
    if (!this.enabled || typeof window === 'undefined') {
      return Promise.resolve(null);
    }
    this.ensureLifecycleListeners();

    if (this.ctx && (this.ctx.state as ExtendedAudioContextState) === 'closed') {
      this.discardContext(this.ctx);
    }

    if (this.ctx && (this.ctx.state as ExtendedAudioContextState) === 'running' && !this.wedged) {
      this.primeHardware(this.ctx);
      return Promise.resolve(this.ctx);
    }

    if (this.resumePromise) {
      return this.resumePromise;
    }

    const promise = (async (): Promise<AudioContext | null> => {
      let ctx = this.ctx;
      if (ctx && this.wedged && fromUserGesture) {
        this.discardContext(ctx);
        ctx = null;
      }

      if (!ctx) {
        ctx = this.createContext();
        if (!ctx) return null;
      }

      if ((ctx.state as ExtendedAudioContextState) === 'running') {
        this.primeHardware(ctx);
        return ctx;
      }

      const resumed = await this.attemptResume(ctx);
      if (resumed && (ctx.state as ExtendedAudioContextState) === 'running') {
        this.wedged = false;
        this.primeHardware(ctx);
        return ctx;
      }

      // iOS/WebKit PWAs can leave an AudioContext permanently wedged in 'interrupted' or 'suspended'
      // after app switching/calls; recreate a fresh AudioContext during user gesture to self-heal.
      if (fromUserGesture) {
        this.discardContext(ctx);
        const fresh = this.createContext();
        if (!fresh) return null;
        if ((fresh.state as ExtendedAudioContextState) !== 'running') {
          await this.attemptResume(fresh);
        }
        if ((fresh.state as ExtendedAudioContextState) === 'running') {
          this.primeHardware(fresh);
          return fresh;
        }
        return null;
      }

      this.wedged = true;
      return null;
    })().finally(() => {
      if (this.resumePromise === promise) {
        this.resumePromise = null;
      }
    });

    this.resumePromise = promise;
    return promise;
  }

  public setEnabled(val: boolean): void {
    this.enabled = val;
    if (val) {
      this.ensureLifecycleListeners();
    }
  }

  public unlock(): Promise<AudioContext | null> {
    return this.resumeOrRecreateContext(true);
  }

  private playWithContext(schedule: (ctx: AudioContext) => void): void {
    if (!this.enabled || typeof window === 'undefined') return;
    this.ensureLifecycleListeners();

    if (this.ctx && (this.ctx.state as ExtendedAudioContextState) === 'closed') {
      this.discardContext(this.ctx);
    }

    if (!this.ctx) {
      this.createContext();
    }

    const ctx = this.ctx;
    if (!ctx) return;

    if ((ctx.state as ExtendedAudioContextState) === 'running' && !this.wedged) {
      try {
        schedule(ctx);
        return;
      } catch {
        // Recover if context unexpectedly invalidated right before scheduling
        this.discardContext(ctx);
      }
    }

    const requestedAt = Date.now();
    void this.resumeOrRecreateContext(true).then((readyCtx) => {
      if (!readyCtx || !this.enabled) return;
      if ((readyCtx.state as ExtendedAudioContextState) !== 'running') return;
      if (Date.now() - requestedAt > STALE_SOUND_WINDOW_MS) return;
      try {
        schedule(readyCtx);
      } catch {
        // Ignore transient scheduling failures
      }
    });
  }

  /**
   * Crisp rising marimba-like pop + subtle air swoosh when an arrow snakes out.
   */
  public playEscape(comboStreak = 0): void {
    this.playWithContext((ctx) => {
      const now = ctx.currentTime;
      const baseFreq = 390 * Math.pow(1.045, Math.min(comboStreak, 12));

      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(baseFreq, now);
      osc.frequency.exponentialRampToValueAtTime(baseFreq * 1.48, now + 0.11);

      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.06, now + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.15);

      osc.onended = () => {
        try {
          osc.disconnect();
          gain.disconnect();
        } catch {
          // Ignore cleanup errors
        }
      };

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.16);
    });
  }

  /**
   * Tactile low wooden thud-bonk when an arrow collides with an intersecting line.
   */
  public playBlockedError(): void {
    this.playWithContext((ctx) => {
      const now = ctx.currentTime;

      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(215, now);
      osc.frequency.exponentialRampToValueAtTime(78, now + 0.13);

      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.28, now + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);

      osc.onended = () => {
        try {
          osc.disconnect();
          gain.disconnect();
        } catch {
          // Ignore cleanup errors
        }
      };

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.17);

      // Punchy second bounce tap 85ms later
      const osc2 = ctx.createOscillator();
      const gain2 = ctx.createGain();
      osc2.type = 'triangle';
      osc2.frequency.setValueAtTime(145, now + 0.085);
      osc2.frequency.exponentialRampToValueAtTime(82, now + 0.16);

      gain2.gain.setValueAtTime(0.001, now + 0.085);
      gain2.gain.linearRampToValueAtTime(0.15, now + 0.095);
      gain2.gain.exponentialRampToValueAtTime(0.001, now + 0.19);

      osc2.onended = () => {
        try {
          osc2.disconnect();
          gain2.disconnect();
        } catch {
          // Ignore cleanup errors
        }
      };

      osc2.connect(gain2);
      gain2.connect(ctx.destination);
      osc2.start(now + 0.085);
      osc2.stop(now + 0.2);
    });
  }

  /**
   * Warm major triad arpeggio chime on puzzle completion.
   */
  public playVictory(): void {
    this.playWithContext((ctx) => {
      const now = ctx.currentTime;
      const notes = [523.25, 659.25, 783.99, 1046.5];

      notes.forEach((freq, idx) => {
        const start = now + idx * 0.065;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, start);

        gain.gain.setValueAtTime(0.001, start);
        gain.gain.linearRampToValueAtTime(0.1, start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, start + 0.35);

        osc.onended = () => {
          try {
            osc.disconnect();
            gain.disconnect();
          } catch {
            // Ignore cleanup errors
          }
        };

        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(start);
        osc.stop(start + 0.36);
      });
    });
  }

  public playGameOver(): void {
    this.playWithContext((ctx) => {
      const now = ctx.currentTime;
      const notes = [261.63, 220, 174.61];

      notes.forEach((freq, idx) => {
        const start = now + idx * 0.11;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, start);

        gain.gain.setValueAtTime(0.001, start);
        gain.gain.linearRampToValueAtTime(0.11, start + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.001, start + 0.24);

        osc.onended = () => {
          try {
            osc.disconnect();
            gain.disconnect();
          } catch {
            // Ignore cleanup errors
          }
        };

        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(start);
        osc.stop(start + 0.25);
      });
    });
  }
}

export const soundEngine = new SoundEngine();
