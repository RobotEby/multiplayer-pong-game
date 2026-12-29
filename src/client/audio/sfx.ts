const MUTED_KEY = "pong.muted";

type Voice = { wave: OscillatorType; gain: number };
type Sound = Voice & {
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
  hit: { wave: "square", gain: 0.035, gap: 80, notes: [[494, 0.05]] },
  wall: { wave: "square", gain: 0.025, gap: 80, notes: [[247, 0.04]] },
  point: {
    wave: "square",
    gain: 0.035,
    gap: 300,
    notes: [
      [392, 0.08],
      [262, 0.16],
    ],
  },
  clash: {
    wave: "square",
    gain: 0.07,
    gap: 300,
    notes: [
      [180, 0.03],
      [90, 0.05],
      [55, 0.16],
    ],
  },
  fight: {
    wave: "sawtooth",
    gain: 0.09,
    gap: 500,
    notes: [
      [392, 0.05],
      [294, 0.05],
      [196, 0.06],
      [98, 0.5],
    ],
  },
  victory: {
    wave: "square",
    gain: 0.04,
    gap: 500,
    notes: [
      [523, 0.1],
      [659, 0.1],
      [784, 0.1],
      [1047, 0.2],
      [784, 0.1],
      [1047, 0.65],
    ],
  },
  defeat: {
    wave: "sawtooth",
    gain: 0.05,
    gap: 500,
    notes: [
      [392, 0.2],
      [370, 0.2],
      [349, 0.2],
      [330, 0.2],
      [165, 0.7],
    ],
  },
} satisfies Record<string, Sound>;

const A3_HZ = 220;
const pitchHz = (semitonesFromA3: number) =>
  A3_HZ * 2 ** (semitonesFromA3 / 12);

function playNote(
  out: AudioNode,
  { wave, gain }: Voice,
  frequency: number,
  t: number,
  duration: number,
) {
  const osc = new OscillatorNode(out.context, { type: wave, frequency });
  const env = new GainNode(out.context, { gain: 0 });
  env.gain.setValueAtTime(0, t);
  env.gain.linearRampToValueAtTime(gain, t + 0.004);
  env.gain.exponentialRampToValueAtTime(0.0001, t + duration);
  osc.connect(env).connect(out);
  osc.start(t);
  osc.stop(t + duration);
}

const INTRO_STEPS = 80;
const INTRO_STEP_SECONDS = 0.075;
const RIFF = [0, 6, 3, 9, 12, 6, 15, 11];

const MATCH_STEP_SECONDS = 0.22;
const MATCH_NOTE_SECONDS = 0.2;
const ARPEGGIO = [0, 2, 3, 2, 1, 2, 3, 2];
const MINOR = [0, 3, 7, 12];
const MAJOR = [0, 4, 7, 12];
const CHORDS: [number, number[]][] = [
  [0, MINOR],
  [-4, MAJOR],
  [3, MAJOR],
  [-2, MAJOR],
  [0, MINOR],
  [-4, MAJOR],
  [-5, MINOR],
  [-5, MAJOR],
];

const TRACKS = {
  intro: {
    seconds: INTRO_STEPS * INTRO_STEP_SECONDS,
    write(out: AudioNode) {
      const lead: Voice = { wave: "square", gain: 0.025 };
      const bass: Voice = { wave: "sawtooth", gain: 0.045 };
      for (let step = 0; step < INTRO_STEPS; step++) {
        const t = step * INTRO_STEP_SECONDS;
        const bar = Math.floor(step / RIFF.length);
        const leadHz = pitchHz(RIFF[step % RIFF.length]! + bar);
        playNote(out, lead, leadHz, t, INTRO_STEP_SECONDS);
        if (step % 2 === 0) playNote(out, bass, step % 4 ? 78 : 110, t, 0.13);
      }
    },
  },
  match: {
    seconds: CHORDS.length * ARPEGGIO.length * MATCH_STEP_SECONDS,
    write(out: AudioNode) {
      const lead: Voice = { wave: "triangle", gain: 0.019 };
      const bass: Voice = { wave: "square", gain: 0.01 };
      CHORDS.forEach(([root, chord], bar) => {
        ARPEGGIO.forEach((chordNote, beat) => {
          const t = (bar * ARPEGGIO.length + beat) * MATCH_STEP_SECONDS;
          const leadHz = pitchHz(12 + root + chord[chordNote]!);
          playNote(out, lead, leadHz, t, MATCH_NOTE_SECONDS);
          if (beat % 4 === 0 || beat % 4 === 3)
            playNote(out, bass, pitchHz(root - 12), t, MATCH_NOTE_SECONDS);
        });
      });
    },
  },
};

type TrackName = keyof typeof TRACKS;

function renderTrack(name: TrackName, sampleRate: number) {
  const { seconds, write } = TRACKS[name];
  const length = Math.round(seconds * sampleRate);
  const offline = new OfflineAudioContext(1, length, sampleRate);
  write(offline.destination);
  return offline.startRendering();
}

export type SoundName = keyof typeof SOUNDS;
export type Sfx = ReturnType<typeof createSfx>;

export function createSfx() {
  let ctx: AudioContext | null = null;
  let music: { source: AudioBufferSourceNode; volume: GainNode } | null = null;
  let wanted: TrackName | null = null;
  const tracks: Partial<Record<TrackName, Promise<AudioBuffer>>> = {};
  let muted = false;
  try {
    muted = localStorage.getItem(MUTED_KEY) === "1";
  } catch {}
  const lastPlayed: Partial<Record<SoundName, number>> = {};

  const unlock = () => {
    ctx ??= new AudioContext();
    void ctx.resume();
    void playWanted();
  };
  addEventListener("pointerdown", unlock, { once: true, capture: true });
  addEventListener("keydown", unlock, { once: true, capture: true });

  async function playWanted() {
    const name = wanted;
    if (!name || music || muted || !ctx) return;
    const buffer = await (tracks[name] ??= renderTrack(name, ctx.sampleRate));
    if (wanted !== name || music) return;
    const source = new AudioBufferSourceNode(ctx, { buffer, loop: true });
    const volume = new GainNode(ctx);
    source.connect(volume).connect(ctx.destination);
    source.start();
    music = { source, volume };
  }

  function stopMusic() {
    wanted = null;
    if (!music || !ctx) return;
    music.volume.gain.setTargetAtTime(0, ctx.currentTime, 0.03);
    music.source.stop(ctx.currentTime + 0.3);
    music = null;
  }

  return {
    stopMusic,
    startMusic(name: TrackName) {
      stopMusic();
      wanted = name;
      void playWanted();
    },
    play(name: SoundName) {
      if (muted || !ctx) return;
      const sound: Sound = SOUNDS[name];
      const now = performance.now();
      if (now - (lastPlayed[name] ?? -Infinity) < sound.gap) return;
      lastPlayed[name] = now;

      let t = ctx.currentTime;
      for (const [frequency, duration] of sound.notes) {
        playNote(ctx.destination, sound, frequency, t, duration);
        t += duration * 0.9;
      }
    },
  };
}
