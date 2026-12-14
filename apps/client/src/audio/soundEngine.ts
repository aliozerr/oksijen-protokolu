import { loadGameSettings, type GameSettings } from "./settingsStore";

type AtmosphereMode = "idle" | "normal" | "blackout" | "lowO2" | "evacuation";

// Sample-accurate loops keep the rhythm independent of render rate and background timers.
function rhythm(ctx: AudioContext, heartbeat: boolean): AudioBuffer {
  const buffer = ctx.createBuffer(1, Math.round(ctx.sampleRate * 1.1), ctx.sampleRate);
  const samples = buffer.getChannelData(0);
  for (let i = 0; i < samples.length; i++) {
    const t = i / ctx.sampleRate;
    const second = t >= (heartbeat ? 0.19 : 0.55);
    const age = second ? t - (heartbeat ? 0.19 : 0.55) : t;
    const hz = heartbeat ? 67 : second ? 110 : 82.5;
    const envelope = Math.sin(Math.PI * Math.min(1, age / (heartbeat ? 0.18 : 0.48))) ** 2;
    samples[i] = Math.sin(2 * Math.PI * hz * age) * envelope * (heartbeat ? 0.035 : 0.045);
  }
  return buffer;
}

function createGraph(ctx: AudioContext) {
  const master = ctx.createGain();
  const sfx = ctx.createGain();
  const ambient = ctx.createGain();
  master.gain.value = sfx.gain.value = ambient.gain.value = 0;
  master.connect(ctx.destination);
  sfx.connect(master);
  ambient.connect(master);

  // Sum noise at several time scales once. The slowest pole adds boot
  // weight, while the faster poles preserve the texture of rubber on grit.
  const noise = ctx.createBuffer(1, ctx.sampleRate * 4, ctx.sampleRate);
  const samples = noise.getChannelData(0);
  let slow = 0, mid = 0, fast = 0, peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const white = Math.random() * 2 - 1;
    slow = 0.998 * slow + 0.055 * white;
    mid = 0.963 * mid + 0.26 * white;
    fast = 0.72 * fast + 0.69 * white;
    const sample = slow + mid + fast + 0.24 * white;
    samples[i] = sample;
    peak = Math.max(peak, Math.abs(sample));
  }
  for (let i = 0; i < samples.length; i++) samples[i] = samples[i]! / (peak || 1);

  const vent = ctx.createBiquadFilter();
  vent.type = "lowpass";
  vent.frequency.value = 130;
  vent.Q.value = -3;
  const air = ctx.createBufferSource();
  air.buffer = noise;
  air.loop = true;
  const wind = ctx.createGain();
  air.connect(vent).connect(wind).connect(ambient);
  const hum = ctx.createGain();
  hum.gain.value = 0.032;
  hum.connect(ambient);
  const drones = [55, 82.5].map(hz => {
    const tone = ctx.createOscillator();
    tone.frequency.value = hz;
    tone.connect(hum);
    tone.start();
    return tone;
  });
  const loops = { evacuation: rhythm(ctx, false), lowO2: rhythm(ctx, true) };
  air.start();
  return { ctx, master, sfx, ambient, noise, vent, air, drones, hum, wind, loops };
}

type Graph = ReturnType<typeof createGraph>;

export class SoundEngine {
  private graph?: Graph;
  private settings = loadGameSettings();
  private mode: AtmosphereMode = "idle";
  private beat?: { source: AudioBufferSourceNode; gain: GainNode };
  private foot = 1;
  private lastStep = -Infinity;
  private lastTick = -Infinity;
  private lastLowO2 = -Infinity;

  async unlock(): Promise<void> {
    if (typeof AudioContext === "undefined") return;
    if (!this.graph || this.graph.ctx.state === "closed") {
      let ctx: AudioContext | undefined;
      try {
        ctx = new AudioContext();
        this.graph = createGraph(ctx);
        this.updateBeat();
        this.updateGains();
      } catch {
        this.graph = undefined;
        void ctx?.close().catch(() => {});
        return;
      }
    }
    const { ctx } = this.graph;
    if (ctx.state !== "running") {
      try {
        await ctx.resume();
      } catch {
        // A later user gesture can retry.
      }
    }
  }

  applySettings(settings: GameSettings): void {
    this.settings = { ...settings };
    this.updateGains();
  }

  setAmbientState(active: boolean, blackout: boolean): void {
    this.setAtmosphereMode(!active ? "idle" : blackout ? "blackout" : "normal");
  }

  setAtmosphereMode(mode: AtmosphereMode): void {
    if (this.mode === mode) return;
    this.mode = mode;
    this.updateGains();
    this.updateBeat();
  }

  private updateBeat(): void {
    if (!this.graph) return;
    const { ctx, ambient, loops } = this.graph;
    const now = ctx.currentTime;
    if (this.beat) {
      this.beat.gain.gain.setTargetAtTime(0, now, 0.012);
      this.beat.source.stop(now + 0.08);
      this.beat = undefined;
    }
    if (this.mode !== "evacuation" && this.mode !== "lowO2") return;
    const source = ctx.createBufferSource();
    const gain = ctx.createGain();
    source.buffer = loops[this.mode];
    source.loop = true;
    source.connect(gain).connect(ambient);
    source.onended = () => { source.disconnect(); gain.disconnect(); };
    source.start();
    this.beat = { source, gain };
  }

  private updateGains(): void {
    if (!this.graph) return;
    const { ctx, master, sfx, ambient, vent } = this.graph;
    const { muted, masterVolume, sfxVolume, ambientVolume } = this.settings;
    const now = ctx.currentTime;
    master.gain.setTargetAtTime(muted ? 0 : masterVolume / 100, now, 0.018);
    sfx.gain.setTargetAtTime(sfxVolume / 100, now, 0.018);
    const dark = this.mode === "blackout";
    const low = this.mode === "lowO2";
    ambient.gain.setTargetAtTime(this.mode === "idle" ? 0 : ambientVolume / 100, now, 0.1);
    this.graph.wind.gain.setTargetAtTime(dark ? 0.045 : 0.095, now, 0.1);
    vent.frequency.setTargetAtTime(dark ? 70 : low ? 90 : 130, now, 0.22);
    this.graph.hum.gain.setTargetAtTime(dark ? 0.014 : 0.032, now, 0.2);
    this.graph.drones.forEach((tone, i) => {
      tone.frequency.setTargetAtTime((i ? 82.5 : 55) * (dark ? 0.82 : 1), now, 0.3);
    });
  }

  private get live(): Graph | undefined {
    return this.graph?.ctx.state === "running" && !this.settings.muted ? this.graph : undefined;
  }

  private pulse(
    kind: "lowpass" | "bandpass" | "sine", hz: number, duration: number, peak: number,
    delay = 0, attack = Math.min(0.015, duration * 0.14), endHz = hz,
  ): void {
    const graph = this.live;
    if (!graph) return;
    const { ctx, noise, sfx } = graph;
    const start = ctx.currentTime + delay;
    const end = start + duration;
    const envelope = ctx.createGain();
    envelope.gain.setValueAtTime(0, start);
    envelope.gain.linearRampToValueAtTime(peak, start + attack);
    envelope.gain.exponentialRampToValueAtTime(peak * 0.01, end - 0.002);
    envelope.gain.linearRampToValueAtTime(0, end);
    envelope.connect(sfx);

    if (kind === "sine") {
      const tone = ctx.createOscillator();
      tone.type = "sine";
      tone.frequency.setValueAtTime(hz, start);
      if (hz !== endHz) tone.frequency.exponentialRampToValueAtTime(endHz, end);
      tone.onended = () => {
        try {
          tone.disconnect();
          envelope.disconnect();
        } catch {}
      };
      tone.connect(envelope);
      tone.start(start);
      tone.stop(end);
    } else {
      const burst = ctx.createBufferSource();
      burst.buffer = noise;
      const filter = ctx.createBiquadFilter();
      filter.type = kind;
      filter.frequency.value = hz;
      filter.Q.value = kind === "bandpass" ? 1.4 : -3;
      burst.onended = () => {
        try {
          burst.disconnect();
          filter.disconnect();
          envelope.disconnect();
        } catch {}
      };
      burst.connect(filter).connect(envelope);
      burst.start(start, Math.random() * Math.max(0.01, noise.duration - duration));
      burst.stop(end);
    }
  }

  playStep(): void {
    const graph = this.live;
    if (!graph || graph.ctx.currentTime - this.lastStep < 0.41) return;
    this.lastStep = graph.ctx.currentTime;
    this.foot *= -1;
    const pitch = 1 + this.foot * (0.035 + Math.random() * 0.025);
    const weight = 1 - this.foot * 0.045;
    this.pulse("lowpass", 190 * pitch, 0.038, 0.065 * weight);
    this.pulse("bandpass", 450 * pitch, 0.024, 0.025 * weight, 0.018);
  }

  playWorkTick(progress01: number): void {
    const graph = this.live;
    if (!graph || graph.ctx.currentTime - this.lastTick < 0.16) return;
    this.lastTick = graph.ctx.currentTime;
    const progress = Math.min(1, Math.max(0, progress01 || 0));
    this.pulse("lowpass", 260 + 200 * progress, 0.028, 0.045);
  }

  playTaskComplete(): void {
    this.pulse("sine", 392, 0.52, 0.09);
    this.pulse("sine", 523.25, 0.64, 0.09, 0.145);
  }

  playSabotage(): void {
    this.pulse("lowpass", 620, 0.085, 0.095);
    this.pulse("sine", 196, 0.39, 0.065, 0, 0.018, 131);
    this.pulse("sine", 147, 0.41, 0.05, 0.17, 0.02, 98);
  }

  playBlackout(): void {
    this.pulse("lowpass", 380, 0.27, 0.14);
    this.pulse("sine", 146, 0.95, 0.075, 0, 0.028, 65);
  }

  playValveHiss(): void {
    this.pulse("bandpass", 1350, 0.55, 0.11, 0, 0.045);
  }

  playHearingBell(): void {
    this.pulse("sine", 440, 1.05, 0.08);
    this.pulse("sine", 660, 1.2, 0.055, 0.26);
  }

  playBoardPod(): void {
    this.pulse("lowpass", 420, 0.26, 0.1);
    this.pulse("sine", 147, 0.32, 0.065, 0.08, 0.02, 98);
    this.pulse("sine", 330, 0.5, 0.055, 0.24);
  }

  playRecoilAlarm(): void {
    this.pulse("lowpass", 520, 0.045, 0.075);
    this.pulse("sine", 370, 0.22, 0.065, 0.01, 0.014, 330);
    this.pulse("sine", 370, 0.24, 0.065, 0.28, 0.014, 311);
  }

  playLowOxygenPulse(): void {
    const graph = this.live;
    if (!graph || graph.ctx.currentTime - this.lastLowO2 < 2.2) return;
    this.lastLowO2 = graph.ctx.currentTime;
    this.pulse("sine", 78, 0.22, 0.085, 0, 0.025, 58);
    this.pulse("sine", 68, 0.26, 0.06, 0.26, 0.03, 52);
    this.pulse("bandpass", 540, 0.32, 0.038, 0.14, 0.055);
  }

  playVoteClick(): void {
    this.pulse("lowpass", 820, 0.022, 0.075);
    this.pulse("sine", 494, 0.14, 0.055, 0.015, 0.008, 587);
  }

  playMatchEnd(evacuated: boolean): void {
    if (evacuated) {
      this.pulse("sine", 261.63, 0.95, 0.075, 0, 0.035);
      this.pulse("sine", 329.63, 1.05, 0.07, 0.12, 0.035);
      this.pulse("sine", 392.0, 1.2, 0.075, 0.24, 0.04);
      this.pulse("sine", 523.25, 1.45, 0.065, 0.38, 0.045);
    } else {
      this.pulse("lowpass", 240, 0.55, 0.14, 0, 0.03);
      this.pulse("sine", 130.81, 1.15, 0.085, 0, 0.03, 65.41);
      this.pulse("sine", 98.0, 1.35, 0.075, 0.22, 0.04, 55.0);
    }
  }

  playQuickPing(tone: "warn" | "info" | "alert"): void {
    const alert = tone === "alert";
    const [first, second] = alert ? [880, 880] as const
      : tone === "warn" ? [740, 554] as const : [523, 784] as const;
    this.pulse("bandpass", 1200, 0.055, 0.04);
    this.pulse("sine", first, 0.145, 0.055, 0.015);
    this.pulse("sine", second, alert ? 0.16 : 0.28, 0.06, alert ? 0.15 : 0.11);
  }

  playSledVictory(): void {
    this.pulse("sine", 196, 1.1, 0.08);
    this.pulse("sine", 293.66, 1, 0.065, 0.085);
    this.pulse("sine", 493.88, 0.95, 0.055, 0.17);
  }

  playEvacuationHorn(): void {
    this.pulse("sine", 98, 2.1, 0.11, 0, 0.38, 110);
    this.pulse("sine", 147, 2, 0.075, 0.06, 0.37, 165);
    this.pulse("sine", 196, 1.8, 0.035, 0.08, 0.32, 220);
  }

  playHearingChime(): void {
    this.pulse("lowpass", 480, 0.08, 0.1);
    this.pulse("sine", 330, 1.1, 0.08);
    this.pulse("sine", 806, 0.65, 0.032);
  }

  playSabotageAlert(): void {
    this.pulse("bandpass", 680, 0.16, 0.08);
    this.pulse("sine", 164, 0.85, 0.075, 0, 0.03, 92);
    this.pulse("sine", 233, 0.65, 0.045, 0.06, 0.02, 138);
  }

  playUiClick(): void {
    this.pulse("lowpass", 900, 0.014, 0.05);
  }

  playTestChime(): void {
    this.playTaskComplete();
  }

  dispose(): void {
    if (!this.graph) return;
    const { ctx, air, drones } = this.graph;
    this.setAtmosphereMode("idle");
    this.graph = undefined;
    this.lastStep = this.lastTick = this.lastLowO2 = -Infinity;
    if (ctx.state === "closed") return;
    air.stop();
    drones.forEach(tone => tone.stop());
    void ctx.close().catch(() => {});
  }
}

export const soundEngine = new SoundEngine();
