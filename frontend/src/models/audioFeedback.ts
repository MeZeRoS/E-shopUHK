export interface AudioFeedbackPort {
  success(): void;
  error(): void;
}

const PEAK_GAIN = 0.25;
const RAMP_S = 0.005;
const BUZZ_GAP_S = 0.08;

/** Synthesizes the scan sounds, so no audio files are needed. */
export class WebAudioFeedback implements AudioFeedbackPort {
  private context: AudioContext | null = null;

  public constructor(private readonly createContext: () => AudioContext = () => new AudioContext()) {}

  /** One high beep: 880 Hz, 90 ms. */
  public success(): void {
    this.play([{ frequency: 880, offset: 0, duration: 0.09, type: "sine" }]);
  }

  /** Two low buzzes: 220 Hz, 180 ms each. */
  public error(): void {
    const buzz = { frequency: 220, duration: 0.18, type: "square" } as const;
    this.play([
      { ...buzz, offset: 0 },
      { ...buzz, offset: buzz.duration + BUZZ_GAP_S },
    ]);
  }

  private play(tones: { frequency: number; offset: number; duration: number; type: OscillatorType }[]): void {
    try {
      this.context ??= this.createContext();
      const context = this.context;
      if (context.state === "suspended") void context.resume().catch(() => undefined);
      for (const tone of tones) {
        const start = context.currentTime + tone.offset;
        const end = start + tone.duration;
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        oscillator.type = tone.type;
        oscillator.frequency.value = tone.frequency;
        gain.gain.setValueAtTime(0, start);
        gain.gain.linearRampToValueAtTime(PEAK_GAIN, start + RAMP_S);
        gain.gain.setValueAtTime(PEAK_GAIN, end - RAMP_S);
        gain.gain.linearRampToValueAtTime(0, end);
        oscillator.connect(gain).connect(context.destination);
        oscillator.start(start);
        oscillator.stop(end);
      }
    } catch {
      // Without a working audio device the visual feedback still appears.
    }
  }
}
