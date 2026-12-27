/**
 * Web Audio voices for active and externally driven piezo buzzers.
 * Lazily initializes on user interaction, caps volume to a comfortable desk level,
 * and ramps gain smoothly to prevent clicks/pops on momentary tactile button presses.
 */
export interface BuzzerTone {
  uid: string;
  level: number;
  frequency: number;
}

interface PassiveVoice {
  osc: OscillatorNode;
  gain: GainNode;
  level: number;
  active: boolean;
}

export class BuzzerAudioEngine {
  private ctx: AudioContext | null = null;
  private oscMain: OscillatorNode | null = null;
  private oscHarm: OscillatorNode | null = null;
  private gainMaster: GainNode | null = null;
  private muted = false;
  private currentLevel = 0;
  private lastAppliedGainLevel = -1;
  private lastResumeAttemptAt = 0;
  private passiveVoices = new Map<string, PassiveVoice>();

  isMuted(): boolean {
    return this.muted;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    if (muted) this.applyGain(0);
    else this.applyGain(this.currentLevel);
    if (this.ctx) {
      for (const voice of this.passiveVoices.values()) {
        voice.gain.gain.setTargetAtTime(muted ? 0 : voice.level, this.ctx.currentTime, 0.015);
      }
    }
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
  setLevel(level: number, tones: readonly BuzzerTone[] = []): void {
    const clamped = Number.isFinite(level) ? Math.max(0, Math.min(1, level)) : 0;
    this.currentLevel = clamped;
    const hasSound = clamped > 0.01 || tones.length > 0;
    if (hasSound && !this.muted && !this.ctx) {
      this.unlock();
    }
    if (this.ctx && this.ctx.state === 'suspended' && hasSound && !this.muted) {
      const nowMs = performance.now();
      if (nowMs - this.lastResumeAttemptAt >= 1000) {
        this.lastResumeAttemptAt = nowMs;
        this.ctx.resume().catch(() => {});
      }
    }
    this.applyGain(this.muted ? 0 : clamped);
    this.syncPassiveVoices(tones);
  }

  private syncPassiveVoices(tones: readonly BuzzerTone[]): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const time = ctx.currentTime;
    if (!this.muted && tones.length > 0) {
      const mix = 0.045 / Math.max(1, Math.sqrt(tones.length));
      for (const tone of tones) {
        if (!Number.isFinite(tone.frequency) || tone.frequency <= 0 || !Number.isFinite(tone.level)) continue;
        const safeFreq = Math.max(20, Math.min(20000, tone.frequency));
        const safeLevel = Math.max(0, Math.min(1, tone.level));
        if (safeLevel <= 0.005) continue;
        let voice = this.passiveVoices.get(tone.uid);
        if (!voice) {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.value = safeFreq;
          gain.gain.value = 0;
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.onended = () => { osc.disconnect(); gain.disconnect(); };
          osc.start();
          voice = { osc, gain, level: 0, active: false };
          this.passiveVoices.set(tone.uid, voice);
        }
        voice.active = true;
        voice.level = safeLevel * mix;
        voice.osc.frequency.setTargetAtTime(safeFreq, time, 0.018);
        voice.gain.gain.setTargetAtTime(voice.level, time, 0.015);
      }
    }
    for (const [uid, voice] of this.passiveVoices) {
      if (voice.active) {
        voice.active = false;
        continue;
      }
      voice.gain.gain.setTargetAtTime(0, time, 0.012);
      voice.osc.stop(time + 0.06);
      this.passiveVoices.delete(uid);
    }
  }

  private applyGain(level: number): void {
    if (!this.ctx || !this.gainMaster || !this.oscMain || !this.oscHarm) return;
    // Skip redundant AudioParam scheduling (180 writes/sec) while level is unchanged or silent
    if (Math.abs(level - this.lastAppliedGainLevel) < 1e-4) return;
    this.lastAppliedGainLevel = level;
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
      for (const voice of this.passiveVoices.values()) voice.osc.stop();
      this.ctx?.close().catch(() => {});
    } catch {
      // ignore
    }
    this.ctx = null;
    this.oscMain = null;
    this.oscHarm = null;
    this.gainMaster = null;
    this.passiveVoices.clear();
  }
}
