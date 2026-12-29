// Pure, deterministic replay state. t is local time in seconds since midnight.
export const units = { alt: "ft", vs: "ft/min", tas: "kt", gs: "kt", tq1: "%", tq2: "%" };
export const clock = (t) =>
  [Math.floor(t / 3600), Math.floor(t / 60) % 60, Math.floor(t) % 60]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");

export function parseClock(value) {
  if (typeof value !== "string" || !/^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(value)) return NaN;
  const [h, m, s] = value.split(":").map(Number);
  return 3600 * h + 60 * m + s;
}

export class Replay {
  constructor(rows) {
    if (!rows?.length) throw Error("No samples");
    this.rows = rows;
    this.min = rows[0].t;
    this.max = rows.at(-1).t;
    this.t = this.min;
    this.playing = false;
    this.speed = 1;
    this.active = ["alt", "vs"];
    this.notes = [];
    this.attempts = [];
    this.loop = null;
  }
  get second() {
    return Math.floor(this.t);
  }
  get current() {
    return this.rows.findLast((r) => r.t <= this.second);
  }

  seek(t) {
    if (!Number.isFinite(t) || t < this.min || t > this.max) throw Error("Outside recording");
    this.t = t;
    this.playing = false;
    if (this.loop && (t < this.loop[0] || t >= this.loop[1])) this.loop = null;
  }
  play(playing) {
    if (typeof playing !== "boolean") throw Error("Invalid state");
    if (playing && this.t >= this.max) this.t = this.min;
    this.playing = playing;
  }
  advance(seconds) {
    if (!this.playing || !Number.isFinite(seconds) || seconds <= 0) return;
    this.t += seconds * this.speed;
    if (this.loop && this.t >= this.loop[1]) {
      const [start, end] = this.loop;
      this.t = start + ((this.t - start) % (end - start));
    } else if (this.t >= this.max) {
      this.playing = false;
      this.t = this.max;
    }
  }
  repeat(start, end) {
    if (![start, end].every(Number.isInteger) || start < this.min || end > this.max || end <= start)
      throw Error("Choose two increasing times in the recording");
    this.loop = [start, end];
    this.seek(start);
    this.play(true);
  }
  context(seconds) {
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > 60) throw Error("Invalid interval");
    const rows = this.rows.filter((r) => r.t > this.second - seconds && r.t <= this.second);
    return {
      clock: clock(this.t),
      start: clock(this.min),
      end: clock(this.max),
      playing: this.playing,
      loop: this.loop?.map(clock),
      metrics: this.active,
      units,
      source: "Data.csv",
      sampleCount: rows.length,
      samples: rows
        .slice(-48)
        .map((row) => ({ ...row, time: clock(row.t), words: row.words.slice(0, 280) })),
      truncated: rows.length > 48,
    };
  }
  command(name, args) {
    switch (name) {
      case "get_context":
        return this.context(args.seconds);
      case "set_playback":
        this.play(args.playing);
        break;
      case "seek":
        this.seek(parseClock(args.time));
        break;
      case "focus":
        if (
          ![args.left, args.right].every((v) => typeof v === "string" && Object.hasOwn(units, v)) ||
          args.left === args.right
        )
          throw Error("Select two distinct recorded metrics");
        this.active = [args.left, args.right];
        break;
      case "quiz":
        return this.checkpoint();
      case "debrief":
        this.play(false);
        return this.debrief();
      default:
        throw Error("Unknown replay tool");
    }
    return { ok: true, clock: clock(this.t), playing: this.playing, metrics: this.active };
  }
  checkpoint() {
    this.play(false);
    if (this.question) return this.question;
    const key = this.active[this.attempts.length % 2];
    const usable = this.rows.filter((r) => r.t <= this.second && Number.isFinite(r[key]));
    const last = usable.at(-1);
    if (!last) throw Error("No metric recorded");
    const first = usable.findLast((r) => r.t <= last.t - 15) || usable[0];
    if (first.t === last.t) throw Error("Play at least two distinct samples first");
    const at = (r) => ({ time: clock(r.t), row: r.row, value: r[key] });
    this.question = { key, from: at(first), to: at(last) };
    return this.question;
  }
  answer(direction) {
    if (!this.question || ![-1, 0, 1].includes(direction))
      throw Error("No active question or invalid response");
    const { from, to } = this.question;
    const correct = Math.sign(to.value - from.value);
    const attempt = { ...this.question, direction, correct, passed: correct === direction };
    this.attempts.push(attempt);
    this.question = null;
    return attempt;
  }
  debrief() {
    return {
      total: this.attempts.length,
      correct: this.attempts.filter((a) => a.passed).length,
      review: this.attempts
        .filter((a) => !a.passed)
        .map((a) => ({ metric: a.key, time: a.to.time, row: a.to.row })),
      bookmarks: this.notes.map((n) => clock(n.t)),
    };
  }
}

// Handle a complete model turn once. Never run arbitrary names or partial arguments.
export function respondToTools(event, replay, send, refresh) {
  if (event.type !== "response.done" || event.response?.status !== "completed") return;
  const calls = event.response.output.filter((o) => o.type === "function_call" && o.call_id);
  for (const call of calls) {
    let result;
    try {
      result = replay.command(call.name, JSON.parse(call.arguments));
      refresh(call.name);
    } catch {
      result = { ok: false, error: "Invalid replay command, time or insufficient recorded samples." };
    }
    send({
      type: "conversation.item.create",
      item: { type: "function_call_output", call_id: call.call_id, output: JSON.stringify(result) },
    });
  }
  if (calls.length) send({ type: "response.create" });
}
