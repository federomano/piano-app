/* PIA-91: la elección de muestras (contra Kotlin), el disparador de notas (portado de NoteTriggerTest y PedalTriggerTest) y el reloj de reproducción. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { prepararPartitura } from "../app";
import { EJEMPLOS } from "../ejemplos";
import type { Note, Score } from "../score/model";
import { parsePitch } from "../score/model";
import { NoteTrigger } from "./note-trigger";
import { SAMPLE_NOTES, bassFactor, fileNameOf, pick } from "./piano-mapping";
import { softLimit, type Sink } from "./piano-player";
import { type Clock, LOOKAHEAD_SECONDS, START_DELAY_SECONDS, Transport } from "./transport";

function note(pitch: string, start: number, duration: number, extra: Partial<Note> = {}): Note {
  return {
    hand: "right",
    pitch: parsePitch(pitch)!,
    startTick: start,
    durationTicks: duration,
    tiedToNext: false,
    finger: null,
    tuplet: null,
    voice: 1,
    grace: false,
    staccato: false,
    accent: false,
    ...extra,
  };
}

describe("elección de muestras", () => {
  it("da lo mismo que la versión de Kotlin para todas las notas, intensidades y niveles de graves", () => {
    const rows = JSON.parse(readFileSync(join(__dirname, "fixtures/piano-mapping.json"), "utf8")) as Array<
      [number, number, number, number, boolean, number, number, string]
    >;
    expect(rows.length).toBe(94 * 10 * 5);
    for (const [midi, velocity, bass, sampleNote, loud, rate, gain, file] of rows) {
      const p = pick(midi, velocity, bass);
      const where = `midi ${midi}, intensidad ${velocity}, graves ${bass}`;
      expect(p.sampleNote, where).toBe(sampleNote);
      expect(p.loud, where).toBe(loud);
      expect(p.fileName, where).toBe(file);
      expect(Math.abs(p.rate - rate), where).toBeLessThan(1e-6);
      expect(Math.abs(p.gain - gain), where).toBeLessThan(1e-6);
    }
  });

  it("hay 61 muestras de La0 a Do8, cada 3 semitonos, en dos intensidades", () => {
    expect(SAMPLE_NOTES.length).toBe(30);
    expect(SAMPLE_NOTES[0]).toBe(21);
    expect(SAMPLE_NOTES[SAMPLE_NOTES.length - 1]).toBe(108);
    const names = SAMPLE_NOTES.flatMap((n) => [fileNameOf(n, false), fileNameOf(n, true)]);
    expect(names.length).toBe(60);
  });

  it("los graves se atenúan hacia abajo según el nivel", () => {
    expect(bassFactor(60, 2)).toBe(1);
    expect(bassFactor(21, 0)).toBe(1);
    expect(bassFactor(21, 1)).toBeCloseTo(10 ** (-12 / 20), 6);
    expect(bassFactor(21, 2)).toBeCloseTo(10 ** (-24 / 20), 6);
  });

  it("el limitador deja pasar lo bajo y nunca llega al tope", () => {
    expect(softLimit(0.3)).toBe(0.3);
    expect(softLimit(-0.5)).toBe(-0.5);
    for (const x of [0.7, 1, 2, 10, 100]) {
      expect(softLimit(x)).toBeLessThan(1.0000001);
      expect(softLimit(-x)).toBe(-softLimit(x));
    }
    expect(softLimit(2)).toBeGreaterThan(softLimit(1));
  });
});

class Log {
  on: Array<[Note, number]> = [];
  off: number[] = [];
  offAt: Array<[number, number]> = [];
  id = 0;
  noteOn = (n: Note): number => {
    this.on.push([n, ++this.id]);
    return this.id;
  };
  noteOff = (id: number, tick: number): void => {
    this.off.push(id);
    this.offAt.push([id, tick]);
  };
}

describe("NoteTrigger", () => {
  it("las notas empiezan cuando la posición llega y terminan cuando pasa su final", () => {
    const a = note("C4", 0, 480);
    const b = note("D4", 480, 480);
    const t = new NoteTrigger([b, a]);
    const log = new Log();
    t.reset(-24);
    t.advance(0, log.noteOn, log.noteOff);
    expect(log.on.map((x) => x[0])).toEqual([a]);
    t.advance(479, log.noteOn, log.noteOff);
    expect(log.off).toEqual([]);
    t.advance(480, log.noteOn, log.noteOff);
    expect(log.on.map((x) => x[0])).toEqual([a, b]);
    expect(log.off).toEqual([1]);
    expect(log.offAt).toEqual([[1, 480]]);
  });

  it("los acordes empiezan juntos y nada se repite", () => {
    const t = new NoteTrigger([note("C4", 0, 960), note("D4", 0, 960), note("E4", 0, 960)]);
    const log = new Log();
    t.reset(-24);
    t.advance(1, log.noteOn, log.noteOff);
    t.advance(2, log.noteOn, log.noteOff);
    expect(log.on.length).toBe(3);
  });

  it("reset salta lo que ya pasó y releaseAll suelta todo", () => {
    const notes = [note("C4", 0, 480), note("D4", 480, 480), note("E4", 960, 480)];
    const t = new NoteTrigger(notes);
    const log = new Log();
    t.reset(500);
    t.advance(960, log.noteOn, log.noteOff);
    expect(log.on.map((x) => x[0])).toEqual([notes[2]]);
    t.releaseAll(log.noteOff, 960);
    expect(log.off).toEqual([1]);
    t.releaseAll(log.noteOff, 960);
    expect(log.off).toEqual([1]);
  });

  it("una nota corta que se pasa de un salto igual suena y se suelta", () => {
    const t = new NoteTrigger([note("C4", 100, 50)]);
    const log = new Log();
    t.reset(0);
    t.advance(1000, log.noteOn, log.noteOff);
    expect(log.on.length).toBe(1);
    expect(log.off).toEqual([1]);
  });

  it("una nota ligada suena una vez y dura las dos figuras", () => {
    const a = note("C4", 0, 480, { tiedToNext: true });
    const b = note("C4", 480, 480);
    const t = new NoteTrigger([a, b]);
    const log = new Log();
    t.reset(-24);
    t.advance(0, log.noteOn, log.noteOff);
    t.advance(480, log.noteOn, log.noteOff);
    expect(log.on.length).toBe(1);
    expect(log.off).toEqual([]);
    t.advance(959, log.noteOn, log.noteOff);
    expect(log.off).toEqual([]);
    t.advance(960, log.noteOn, log.noteOff);
    expect(log.off).toEqual([1]);
    expect(log.offAt).toEqual([[1, 960]]);
  });

  it("una ligadura sobrevive a un salto sobre las dos notas", () => {
    const t = new NoteTrigger([note("C4", 0, 480, { tiedToNext: true }), note("C4", 480, 480)]);
    const log = new Log();
    t.reset(-24);
    t.advance(2000, log.noteOn, log.noteOff);
    expect(log.on.length).toBe(1);
    expect(log.off).toEqual([1]);
  });

  it("la misma nota repetida sin ligadura suena dos veces; la ligadura solo continúa la misma altura", () => {
    const t = new NoteTrigger([note("C4", 0, 480), note("C4", 480, 480)]);
    const log = new Log();
    t.reset(-24);
    t.advance(480, log.noteOn, log.noteOff);
    expect(log.on.length).toBe(2);

    const t2 = new NoteTrigger([note("C4", 0, 480, { tiedToNext: true }), note("D4", 480, 480)]);
    const log2 = new Log();
    t2.reset(-24);
    t2.advance(480, log2.noteOn, log2.noteOff);
    expect(log2.on.length).toBe(2);
    expect(log2.off).toEqual([1]);
  });

  it("empezar justo sobre la segunda nota de una ligadura la toca", () => {
    const t = new NoteTrigger([note("C4", 0, 480, { tiedToNext: true }), note("C4", 480, 480)]);
    const log = new Log();
    t.reset(470);
    t.advance(480, log.noteOn, log.noteOff);
    expect(log.on.map((x) => x[0].startTick)).toEqual([480]);
  });

  describe("pedal", () => {
    it("sin pedal las notas terminan a tiempo", () => {
      const t = new NoteTrigger([note("C4", 0, 480)]);
      const log = new Log();
      t.reset(0);
      for (const x of [0, 480]) t.advance(x, log.noteOn, log.noteOff);
      expect(log.off).toEqual([1]);
    });

    it("una nota que termina dentro del pedal sigue sonando hasta que se suelta", () => {
      const t = new NoteTrigger([note("C4", 0, 480)], [{ startTick: 0, endTick: 1920 }]);
      const log = new Log();
      t.reset(0);
      for (const x of [0, 480, 1000, 1919]) t.advance(x, log.noteOn, log.noteOff);
      expect(log.off).toEqual([]);
      t.advance(1920, log.noteOn, log.noteOff);
      expect(log.off).toEqual([1]);
      expect(log.offAt).toEqual([[1, 1920]]);
    });

    it("una nota que termina justo donde se aprieta o se suelta el pedal se apaga ahí", () => {
      const t = new NoteTrigger([note("C4", 0, 480), note("D4", 960, 480)], [{ startTick: 480, endTick: 1440 }]);
      const log = new Log();
      t.reset(0);
      for (const x of [0, 480]) t.advance(x, log.noteOn, log.noteOff);
      expect(log.off).toEqual([1]);
      for (const x of [960, 1440]) t.advance(x, log.noteOn, log.noteOff);
      expect(log.off).toEqual([1, 2]);
    });

    it("un cambio de pedal apaga lo que sonaba pero conserva el acorde nuevo", () => {
      const pedal = [
        { startTick: 0, endTick: 1920 },
        { startTick: 1920, endTick: 3840 },
      ];
      const t = new NoteTrigger([note("C4", 0, 960), note("E4", 1920, 960)], pedal);
      const log = new Log();
      t.reset(0);
      for (const x of [0, 960, 1919]) t.advance(x, log.noteOn, log.noteOff);
      expect(log.off).toEqual([]);
      t.advance(1920, log.noteOn, log.noteOff);
      expect(log.off).toEqual([1]);
      for (const x of [2880, 3000]) t.advance(x, log.noteOn, log.noteOff);
      expect(log.off).toEqual([1]);
      t.advance(3840, log.noteOn, log.noteOff);
      expect(log.off).toEqual([1, 2]);
    });

    it("tocar la misma tecla otra vez apaga la voz vieja en vez de acumularla", () => {
      const t = new NoteTrigger([note("C4", 0, 480), note("C4", 960, 480)], [{ startTick: 0, endTick: 3840 }]);
      const log = new Log();
      t.reset(0);
      for (const x of [0, 480, 700]) t.advance(x, log.noteOn, log.noteOff);
      expect(log.off).toEqual([]);
      t.advance(960, log.noteOn, log.noteOff);
      expect(log.off).toEqual([1]);
      expect(log.offAt).toEqual([[1, 960]]);
      expect(log.on.length).toBe(2);
      for (const x of [1440, 3839]) t.advance(x, log.noteOn, log.noteOff);
      expect(log.off).toEqual([1]);
    });
  });
});

// --- Reloj de reproducción, con un sonido y un reloj de mentira ---

class FakeSink implements Sink {
  ons: Array<{ midi: number; velocity: number; when: number; id: number }> = [];
  offs: Array<{ id: number; when: number }> = [];
  allOffs: number[] = [];
  clicks: Array<{ accent: boolean; when: number }> = [];
  private id = 0;
  click(accent: boolean, when: number): void {
    this.clicks.push({ accent, when });
  }
  noteOn(midi: number, velocity: number, when: number): number {
    this.ons.push({ midi, velocity, when, id: ++this.id });
    return this.id;
  }
  noteOff(id: number, when: number): void {
    this.offs.push({ id, when });
  }
  allOff(when: number): void {
    this.allOffs.push(when);
  }
}

class FakeClock implements Clock {
  time = 10;
  latency = 0.02;
  now(): number {
    return this.time;
  }
}

function scoreOf(notes: Note[], extra: Partial<Score> = {}): Score {
  return {
    formatVersion: 1,
    title: "t",
    composer: null,
    level: "principiante",
    goal: "g",
    timeSignatures: [{ startTick: 0, numerator: 4, denominator: 4 }],
    keySignatures: [],
    tempos: [{ startTick: 0, bpm: 120 }],
    pickupTicks: 0,
    dynamics: [],
    hairpins: [],
    ottavas: [],
    pedals: [],
    clefs: [],
    notes,
    rests: [],
    ...extra,
  };
}

/** Avanza el reloj de a [dt] segundos llamando a step, como lo hace la pantalla. */
function run(tr: Transport, clock: FakeClock, seconds: number, dt = 0.025): void {
  const end = clock.time + seconds;
  while (clock.time < end - 1e-9) {
    clock.time += dt;
    tr.step();
  }
}

describe("Transport", () => {
  it("programa cada nota a su hora exacta según el tempo (120 negras por minuto: una negra cada 0,5 s)", () => {
    const clock = new FakeClock();
    const sink = new FakeSink();
    const tr = new Transport(scoreOf([note("C4", 0, 480), note("D4", 480, 480), note("E4", 960, 480)]), sink, clock, 1440);
    tr.play(0);
    run(tr, clock, 2);
    const t0 = 10 + START_DELAY_SECONDS;
    expect(sink.ons.map((o) => o.midi)).toEqual([60, 62, 64]);
    expect(sink.ons[0]!.when).toBeCloseTo(t0, 6);
    expect(sink.ons[1]!.when).toBeCloseTo(t0 + 0.5, 3);
    expect(sink.ons[2]!.when).toBeCloseTo(t0 + 1.0, 3);
    expect(sink.offs.map((o) => o.when).map((w) => Math.round(w * 1000) / 1000)).toEqual([t0 + 0.5, t0 + 1.0, t0 + 1.5].map((w) => Math.round(w * 1000) / 1000));
  });

  it("programa siempre hacia adelante, con unos 150 ms de anticipación, nunca en el pasado", () => {
    const clock = new FakeClock();
    const sink = new FakeSink();
    const tr = new Transport(scoreOf([note("C4", 0, 480), note("D4", 480, 480)]), sink, clock, 960);
    tr.play(0);
    const seen: number[] = [];
    while (clock.time < 12) {
      clock.time += 0.025;
      const before = sink.ons.length;
      tr.step();
      for (let i = before; i < sink.ons.length; i++) seen.push(sink.ons[i]!.when - clock.time);
    }
    for (const lead of seen) {
      expect(lead).toBeGreaterThanOrEqual(-1e-9);
      expect(lead).toBeLessThanOrEqual(LOOKAHEAD_SECONDS + 1e-9);
    }
  });

  it("la posición que se ve es la que se oye: va con el reloj menos la demora de salida", () => {
    const clock = new FakeClock();
    const tr = new Transport(scoreOf([note("C4", 0, 1920)]), new FakeSink(), clock, 1920);
    tr.play(0);
    expect(tr.tick()).toBe(0);
    clock.time = 10 + START_DELAY_SECONDS + clock.latency + 1; // un segundo de música = 2 negras = 960 ticks
    expect(tr.tick()).toBeCloseTo(960, 0);
  });

  it("respeta los cambios de tempo", () => {
    const clock = new FakeClock();
    const sink = new FakeSink();
    const score = scoreOf([note("C4", 0, 480), note("D4", 480, 480), note("E4", 960, 480)], {
      tempos: [
        { startTick: 0, bpm: 60 },
        { startTick: 480, bpm: 120 },
      ],
    });
    const tr = new Transport(score, sink, clock, 1440);
    tr.play(0);
    run(tr, clock, 3);
    const t0 = 10 + START_DELAY_SECONDS;
    // Primera negra a 60 (1 s), después a 120 (0,5 s cada una).
    expect(sink.ons[1]!.when - t0).toBeCloseTo(1.0, 3);
    expect(sink.ons[2]!.when - t0).toBeCloseTo(1.5, 3);
  });

  it("una nota ligada suena una sola vez y la intensidad sigue las dinámicas y los acentos", () => {
    const clock = new FakeClock();
    const sink = new FakeSink();
    const score = scoreOf(
      [note("C4", 0, 480, { tiedToNext: true }), note("C4", 480, 480), note("D4", 960, 480, { accent: true })],
      { dynamics: [{ startTick: 0, level: "f" }] },
    );
    const tr = new Transport(score, sink, clock, 1440);
    tr.play(0);
    run(tr, clock, 2.5);
    expect(sink.ons.map((o) => o.midi)).toEqual([60, 62]);
    expect(sink.ons[1]!.velocity).toBeGreaterThan(sink.ons[0]!.velocity);
    // La ligada se suelta al final de la segunda figura, no de la primera.
    const t0 = 10 + START_DELAY_SECONDS;
    expect(sink.offs[0]!.when).toBeCloseTo(t0 + 1.0, 3);
  });

  it("pausar apaga todo y deja la posición; seguir desde ahí no repite lo que ya sonó", () => {
    const clock = new FakeClock();
    const sink = new FakeSink();
    const tr = new Transport(scoreOf([note("C4", 0, 1920), note("D4", 1920, 480)]), sink, clock, 2400);
    tr.play(0);
    run(tr, clock, 0.5);
    tr.pause();
    expect(tr.playing).toBe(false);
    expect(sink.allOffs.length).toBe(1);
    const stopped = tr.tick();
    expect(stopped).toBeGreaterThan(0);
    clock.time += 5;
    expect(tr.tick()).toBe(stopped);
    tr.play(stopped);
    run(tr, clock, 0.3);
    expect(sink.ons.map((o) => o.midi)).toEqual([60]);
  });

  it("al llegar al final avisa y se detiene", () => {
    const clock = new FakeClock();
    const tr = new Transport(scoreOf([note("C4", 0, 480)]), new FakeSink(), clock, 480);
    let ended = 0;
    tr.onEnd = () => ended++;
    tr.play(0);
    run(tr, clock, 2);
    expect(ended).toBe(1);
    expect(tr.playing).toBe(false);
    expect(tr.tick()).toBe(480);
  });

  it("la velocidad cambia el ritmo pero no la partitura", () => {
    const clock = new FakeClock();
    const sink = new FakeSink();
    const tr = new Transport(scoreOf([note("C4", 0, 480), note("D4", 480, 480)]), sink, clock, 960);
    tr.speed = 0.5;
    tr.play(0);
    run(tr, clock, 2);
    expect(sink.ons[1]!.when - sink.ons[0]!.when).toBeCloseTo(1.0, 3);
  });

  it("toca bien todos los ejemplos de principio a fin: cada nota suena una vez y se suelta", () => {
    for (const e of EJEMPLOS) {
      const r = prepararPartitura(e.texto);
      if (!r.ok) throw new Error(e.nombre);
      const clock = new FakeClock();
      const sink = new FakeSink();
      const leida = r.layout;
      const tr = new Transport(readScore(e.texto), sink, clock, leida.endTick);
      tr.play(0);
      const total = 10 + leida.endTick / 480 / 1.0; // de sobra
      run(tr, clock, total, 0.05);
      expect(tr.playing, e.nombre).toBe(false);
      expect(sink.ons.length, e.nombre).toBeGreaterThan(0);
      // Cada voz que empezó se soltó (sola o por pedal) y nunca antes de empezar.
      expect(sink.offs.length, e.nombre).toBe(sink.ons.length);
      for (const off of sink.offs) {
        const on = sink.ons.find((o) => o.id === off.id)!;
        expect(off.when, e.nombre).toBeGreaterThanOrEqual(on.when - 1e-9);
      }
    }
  });
});

import { readScoreText } from "../score";
function readScore(text: string): Score {
  const r = readScoreText(text);
  if (!r.ok) throw new Error("no abre");
  return r.score;
}

// --- Controles (PIA-93): manos, metrónomo, cuenta previa y velocidad en vivo ---

describe("Transport con los controles", () => {
  it("una mano apagada no suena y no deja notas sueltas sin atacar", () => {
    const clock = new FakeClock();
    const sink = new FakeSink();
    const tr = new Transport(scoreOf([note("C4", 0, 480), note("C3", 0, 480, { hand: "left" })]), sink, clock, 480);
    tr.hands = { right: true, left: false };
    tr.play(0);
    run(tr, clock, 1.5);
    expect(sink.ons.map((o) => o.midi)).toEqual([60]);
    expect(sink.offs.length).toBe(1);
  });

  it("el metrónomo da un clic por tiempo, acentuando el primero de cada compás, solo si está activado", () => {
    const clock = new FakeClock();
    const sink = new FakeSink();
    const tr = new Transport(scoreOf([note("C4", 0, 3840)]), sink, clock, 3840); // 2 compases de 4/4
    tr.metronome = true;
    tr.play(0);
    run(tr, clock, 4.5);
    expect(sink.clicks.length).toBe(8);
    expect(sink.clicks.map((c) => c.accent)).toEqual([true, false, false, false, true, false, false, false]);
    expect(sink.clicks[1]!.when - sink.clicks[0]!.when).toBeCloseTo(0.5, 3);

    const quiet = new FakeSink();
    const clock2 = new FakeClock();
    const tr2 = new Transport(scoreOf([note("C4", 0, 1920)]), quiet, clock2, 1920);
    tr2.play(0);
    run(tr2, clock2, 2.5);
    expect(quiet.clicks.length).toBe(0);
  });

  it("la cuenta previa suena un compás de clics y la música empieza después", () => {
    const clock = new FakeClock();
    const sink = new FakeSink();
    const tr = new Transport(scoreOf([note("C4", 0, 480)]), sink, clock, 480);
    tr.countIn = true;
    tr.play(0);
    const t0 = 10 + START_DELAY_SECONDS;
    expect(sink.clicks.length).toBe(4);
    expect(sink.clicks[0]!.accent).toBe(true);
    expect(sink.clicks[3]!.when).toBeCloseTo(t0 + 1.5, 3);
    run(tr, clock, 3);
    expect(sink.ons[0]!.when).toBeCloseTo(t0 + 2.0, 3); // 4 tiempos de 0,5 s
    expect(tr.tick()).toBeGreaterThan(0);
  });

  it("la partitura no se mueve durante la cuenta previa", () => {
    const clock = new FakeClock();
    const tr = new Transport(scoreOf([note("C4", 0, 480)]), new FakeSink(), clock, 480);
    tr.countIn = true;
    tr.play(0);
    run(tr, clock, 1);
    expect(tr.tick()).toBe(0);
    expect(tr.countInBeat).toBeGreaterThanOrEqual(1);
  });

  it("al cambiar la velocidad sonando, la posición sigue donde estaba y lo que viene va al ritmo nuevo", () => {
    const clock = new FakeClock();
    const sink = new FakeSink();
    const tr = new Transport(
      scoreOf([note("C4", 0, 480), note("D4", 480, 480), note("E4", 960, 480), note("F4", 1440, 480), note("G4", 1920, 480), note("A4", 2400, 480)]),
      sink,
      clock,
      2880,
    );
    tr.play(0);
    run(tr, clock, 1.0);
    const before = tr.tick();
    tr.speed = 0.5;
    expect(tr.tick()).toBeCloseTo(before, 0);
    run(tr, clock, 0.05);
    const after = tr.tick();
    // A mitad de velocidad avanza la mitad.
    expect(after - before).toBeLessThan(0.5 * 960 * 0.1);
    run(tr, clock, 4);
    expect(sink.ons.map((o) => o.midi)).toEqual([60, 62, 64, 65, 67, 69]);
    // Las notas programadas antes del cambio (unos 150 ms) quedan como estaban; las que vienen después, al ritmo nuevo.
    expect(sink.ons[5]!.when - sink.ons[4]!.when).toBeCloseTo(1.0, 2); // una negra a 60 negras por minuto
  });
});
