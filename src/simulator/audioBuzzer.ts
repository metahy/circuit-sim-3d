/**
 * Lightweight Web Audio synthesizer for active 5V piezo buzzers.
 * Lazily initializes on user interaction, caps volume to a comfortable desk level,
 * and ramps gain smoothly to prevent clicks/pops on momentary tactile button presses.
 */
export class BuzzerAudioEngine {
  private ctx: AudioContext | null = null;
  private oscMain: OscillatorNode | null = null;
  private oscHarm: OscillatorNode | null = null;
  private gainMaster: GainNode | null = null;
  private muted = false;
  private currentLevel = 0;

  isMuted(): boolean {
    return this.muted;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (muted) this.applyGain(0);
    else this.applyGain(this.currentLevel);
  }

  /** Call from any pointer/key gesture to unlock AudioContext cleanly under browser autoplay policies. */
  unlock(): void {
    if (typeof window === 'undefined') return;
    if (this.ctx) {
      if (this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return;
    }
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    try {
      const ctx = new AudioCtx();
      const gainMaster = ctx.createGain();
      gainMaster.gain.value = 0;

      const oscMain = ctx.createOscillator();
      oscMain.type = 'triangle';
      oscMain.frequency.value = 2650;

      const oscHarm = ctx.createOscillator();
      oscHarm.type = 'sine';
      oscHarm.frequency.value = 5300;
      const harmGain = ctx.createGain();
      harmGain.gain.value = 0.22;

      oscMain.connect(gainMaster);
      oscHarm.connect(harmGain);
      harmGain.connect(gainMaster);
      gainMaster.connect(ctx.destination);

      oscMain.start();
      oscHarm.start();

      this.ctx = ctx;
      this.oscMain = oscMain;
      this.oscHarm = oscHarm;
      this.gainMaster = gainMaster;
    } catch {
      // Ignore audio initialization failures in headless/restricted environments
    }
  }

  /** Update buzzer loudness (0..1) every frame from live MNA telemetry. */
  setLevel(level: number): void {
    const clamped = Number.isFinite(level) ? Math.max(0, Math.min(1, level)) : 0;
    this.currentLevel = clamped;
    if (clamped > 0.01 && !this.muted && !this.ctx) {
      this.unlock();
    }
    if (this.ctx && this.ctx.state === 'suspended' && clamped > 0.01 && !this.muted) {
      this.ctx.resume().catch(() => {});
    }
    this.applyGain(this.muted ? 0 : clamped);
  }

  private applyGain(level: number): void {
    if (!this.ctx || !this.gainMaster || !this.oscMain || !this.oscHarm) return;
    const now = this.ctx.currentTime;
    // Subtle pitch shift with drive voltage (2520Hz -> 2740Hz) like a real piezo active buzzer
    const freq = 2520 + level * 220;
    this.oscMain.frequency.setTargetAtTime(freq, now, 0.02);
    this.oscHarm.frequency.setTargetAtTime(freq * 2, now, 0.02);
    const targetGain = level > 0.01 ? 0.012 + level * 0.048 : 0;
    this.gainMaster.gain.setTargetAtTime(targetGain, now, 0.015);
  }

  dispose(): void {
    try {
      this.oscMain?.stop();
      this.oscHarm?.stop();
      this.ctx?.close().catch(() => {});
    } catch {
      // ignore
    }
    this.ctx = null;
    this.oscMain = null;
    this.oscHarm = null;
    this.gainMaster = null;
  }
}
