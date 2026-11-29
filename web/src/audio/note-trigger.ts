/*
 * Decide qué notas tocar y soltar a medida que la posición avanza (PIA-91). Mismo código que app/.../audio/NoteTrigger.kt.
 * No sabe de audio: recibe funciones para tocar y soltar. La posición que se le da es el tiempo musical exacto (en ticks),
 * así el ritmo que se escucha es siempre el de la partitura.
 *
 * Una nota ligada a la siguiente (misma mano y altura, que empieza justo donde termina) no vuelve a atacar: el sonido se
 * sostiene hasta el final de la segunda.
 *
 * Pedal de resonancia: una nota que termina con el pedal apretado (entre que se aprieta y se suelta, sin contar los
 * extremos) sigue sonando hasta que se suelta. Si se vuelve a tocar la misma tecla mientras tanto, la anterior se apaga
 * (no se acumulan voces).
 *
 * Una diferencia con Kotlin, a propósito: [noteOff] también recibe el instante musical (en ticks) en que hay que soltar.
 * Como el sonido se programa un poquito antes de que suene, hace falta saber cuándo exactamente, no solo que ya pasó.
 */
import { type Note, type PedalMark, pitchToString } from "../score/model";

export type NoteOn = (note: Note) => number;
export type NoteOff = (id: number, atTick: number) => void;

interface Sounding {
  note: Note;
  readonly id: number;
  /** Si la nota ya terminó y solo la sostiene el pedal, el instante en que se suelta; si no, -1. */
  sustainedUntil: number;
}

const endTickOf = (n: Note): number => n.startTick + n.durationTicks;

function continuesInto(a: Note, b: Note): boolean {
  return a.tiedToNext && a.hand === b.hand && pitchToString(a.pitch) === pitchToString(b.pitch) && endTickOf(a) === b.startTick;
}

export class NoteTrigger {
  private readonly byStart: readonly Note[];
  private next = 0;
  private sounding: Sounding[] = [];

  constructor(
    notes: readonly Note[],
    private readonly pedals: readonly PedalMark[] = [],
  ) {
    this.byStart = [...notes].sort((a, b) => a.startTick - b.startTick);
  }

  /** Empieza a mirar desde [tick]: las notas que empezaron antes no suenan. */
  reset(tick: number): void {
    const i = this.byStart.findIndex((n) => n.startTick >= tick);
    this.next = i < 0 ? this.byStart.length : i;
  }

  /** La posición llegó a [tick]: toca las notas que empiezan hasta ahí y suelta las que terminan hasta ahí. */
  advance(tick: number, noteOn: NoteOn, noteOff: NoteOff): void {
    while (this.next < this.byStart.length && this.byStart[this.next]!.startTick <= tick) {
      const note = this.byStart[this.next++]!;
      const held = this.sounding.find((s) => continuesInto(s.note, note));
      if (held) {
        held.note = note;
      } else {
        // La misma tecla otra vez: lo que seguía sonando por el pedal se apaga antes del nuevo ataque.
        this.sounding = this.sounding.filter((old) => {
          if (old.sustainedUntil >= 0 && old.note.pitch.midi === note.pitch.midi) {
            noteOff(old.id, note.startTick);
            return false;
          }
          return true;
        });
        this.sounding.push({ note, id: noteOn(note), sustainedUntil: -1 });
      }
    }
    this.sounding = this.sounding.filter((s) => {
      if (s.sustainedUntil >= 0) {
        if (tick >= s.sustainedUntil) {
          noteOff(s.id, s.sustainedUntil);
          return false;
        }
        return true;
      }
      const end = endTickOf(s.note);
      if (end <= tick) {
        const pedal = this.pedals.find((p) => p.startTick < end && end < p.endTick);
        if (pedal && tick < pedal.endTick) {
          s.sustainedUntil = pedal.endTick;
          return true;
        }
        noteOff(s.id, pedal ? pedal.endTick : end);
        return false;
      }
      return true;
    });
  }

  /** Suelta todo lo que esté sonando (pausa, salto, arrastre). */
  releaseAll(noteOff: NoteOff, atTick: number): void {
    for (const s of this.sounding) noteOff(s.id, atTick);
    this.sounding = [];
  }
}
