import { describe, expect, it } from "vitest";
import { WebAudioFeedback } from "../../src/models/audioFeedback";

interface Tone {
  frequency: { value: number };
  start: number;
  stop: number;
}

/** Just enough of the Web Audio API to see which tones are scheduled. */
function fakeContext(tones: Tone[]): AudioContext {
  const node = { connect: (next: unknown) => next };
  const context = {
    state: "running",
    currentTime: 10,
    destination: {},
    createGain: () => ({
      ...node,
      gain: { setValueAtTime: () => undefined, linearRampToValueAtTime: () => undefined },
    }),
    createOscillator: () => {
      const tone: Tone = { frequency: { value: 0 }, start: 0, stop: 0 };
      tones.push(tone);
      return {
        ...node,
        frequency: tone.frequency,
        start: (at: number) => (tone.start = at),
        stop: (at: number) => (tone.stop = at),
      };
    },
  };
  return context as unknown as AudioContext;
}

describe("WebAudioFeedback", () => {
  it("NFR-09: plays one 880 Hz beep of 90 ms for a valid scan", () => {
    const tones: Tone[] = [];
    new WebAudioFeedback(() => fakeContext(tones)).success();
    expect(tones.map((tone) => tone.frequency.value)).toEqual([880]);
    expect((tones[0]?.stop ?? 0) - (tones[0]?.start ?? 0)).toBeCloseTo(0.09);
  });

  it("AC-24.1: plays two separate 220 Hz buzzes of 180 ms for an error", () => {
    const tones: Tone[] = [];
    new WebAudioFeedback(() => fakeContext(tones)).error();
    const [first, second] = tones;
    expect(tones.map((tone) => tone.frequency.value)).toEqual([220, 220]);
    expect((first?.stop ?? 0) - (first?.start ?? 0)).toBeCloseTo(0.18);
    expect((second?.stop ?? 0) - (second?.start ?? 0)).toBeCloseTo(0.18);
    expect(second?.start).toBeGreaterThan(first?.stop ?? Infinity);
  });

  it("stays silent instead of failing when there is no audio device", () => {
    const audio = new WebAudioFeedback(() => {
      throw new Error("no device");
    });
    expect(() => audio.error()).not.toThrow();
  });
});
