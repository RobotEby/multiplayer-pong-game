const MUTED_KEY = "pong.muted";

type Sound = {
  wave: OscillatorType;
  gain: number;
  gap: number;
  notes: [number, number][];
};

const SOUNDS = {
  start: {
    wave: "square",
    gain: 0.035,
    gap: 1000,
    notes: [
      [523, 0.06],
      [659, 0.06],
      [784, 0.06],
      [1047, 0.14],
    ],
  },
  tick: { wave: "triangle", gain: 0.05, gap: 45, notes: [[1319, 0.03]] },
  confirm: {
    wave: "square",
    gain: 0.035,
    gap: 200,
    notes: [
      [784, 0.07],
      [1047, 0.12],
    ],
  },
  leave: {
    wave: "triangle",
    gain: 0.09,
    gap: 500,
    notes: [
      [880, 0.09],
      [587, 0.16],
    ],
  },
  drop: {
    wave: "square",
    gain: 0.035,
    gap: 500,
    notes: [
      [440, 0.1],
      [330, 0.1],
      [196, 0.24],
    ],
  },
} satisfies Record<string, Sound>;

export type SoundName = keyof typeof SOUNDS;
export type Sfx = ReturnType<typeof createSfx>;

export function createSfx() {
  let ctx: AudioContext | null = null;
  let muted = false;
  try {
    muted = localStorage.getItem(MUTED_KEY) === "1";
  } catch {}
  const lastPlayed: Partial<Record<SoundName, number>> = {};

  const unlock = () => {
    ctx ??= new AudioContext();
    void ctx.resume();
  };
  addEventListener("pointerdown", unlock, { once: true, capture: true });
  addEventListener("keydown", unlock, { once: true, capture: true });

  return {
    play(name: SoundName) {
      if (muted || !ctx) return;
      const sound: Sound = SOUNDS[name];
      const now = performance.now();
      if (now - (lastPlayed[name] ?? -Infinity) < sound.gap) return;
      lastPlayed[name] = now;

      let t = ctx.currentTime;
      for (const [frequency, duration] of sound.notes) {
        const osc = new OscillatorNode(ctx, { type: sound.wave, frequency });
        const env = new GainNode(ctx, { gain: 0 });
        env.gain.setValueAtTime(0, t);
        env.gain.linearRampToValueAtTime(sound.gain, t + 0.004);
        env.gain.exponentialRampToValueAtTime(0.0001, t + duration);
        osc.connect(env).connect(ctx.destination);
        osc.start(t);
        osc.stop(t + duration);
        t += duration * 0.9;
      }
    },
  };
}
