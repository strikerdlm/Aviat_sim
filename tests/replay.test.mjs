import test from "node:test";
import assert from "node:assert/strict";
import { Replay, parseClock, clock, respondToTools } from "../replay/engine.js";
import { realtime } from "../replay/realtime.js";

function create() {
  return new Replay(
    [10, 20, 20, 35, 40].map((t, i) => ({
      t,
      row: i + 2,
      alt: i * 20,
      vs: 90 - 10 * i,
      words: "record",
    })),
  );
}

test("fractional frames accumulate, looping wraps, gaps never read ahead", () => {
  const r = create();
  r.play(true);
  for (let i = 0; i < 75; i++) r.advance(0.016);
  assert.equal(r.second, 11);
  assert.equal(r.current.row, 2);
  r.repeat(15, 25);
  r.advance(11.5);
  assert.equal(r.t, 16.5);
  r.seek(30);
  assert.equal(r.loop, null);
  r.play(true);
  r.advance(20);
  assert.equal(r.playing, false);
  assert.equal(r.t, 40);
  assert.throws(() => r.repeat(25, 20));
});

test("only recorded observations within a bounded window are returned", () => {
  const r = create();
  r.seek(20);
  assert.deepEqual(
    r.context(2).samples.map((s) => s.row),
    [3, 4],
  );
  r.seek(26);
  assert.equal(r.context(3).sampleCount, 0);
  for (const v of [null, "1", 0, 80, 1.5]) assert.throws(() => r.context(v));
  assert.ok(Number.isNaN(parseClock("25:91:30")));
  assert.equal(clock(parseClock("20:21:35")), "20:21:35");
});

test("checkpoint uses exact sample rows and can only be scored once", () => {
  const r = create();
  assert.throws(() => r.checkpoint());
  r.seek(35);
  assert.equal(r.checkpoint().from.row, 4);
  assert.equal(r.answer(1).passed, true);
  assert.throws(() => r.answer(1));
  r.checkpoint();
  r.answer(1);
  assert.deepEqual(r.debrief().review, [{ metric: "vs", time: "00:00:35", row: 5 }]);
});

test("all tools in a completed response run once before a single continuation", () => {
  const r = create(),
    out = [];
  const call = (name, args) => ({
    type: "function_call",
    call_id: name,
    name,
    arguments: JSON.stringify(args),
  });
  const event = {
    type: "response.done",
    response: {
      status: "completed",
      output: [
        call("seek", { time: "00:00:35" }),
        call("set_playback", { playing: true }),
        call("get_context", { seconds: 15 }),
        call("focus", { left: "vs", right: "tas" }),
        call("fetch", {}),
        call("focus", { left: "toString", right: "vs" }),
        call("seek", { time: "17:55:55" }),
      ],
    },
  };
  respondToTools(
    event,
    r,
    (x) => out.push(x),
    () => {},
  );
  assert.equal(r.t, 35);
  assert.equal(r.playing, true);
  assert.deepEqual(r.active, ["vs", "tas"]);
  assert.equal(out.length, 8);
  assert.equal(out.at(-1).type, "response.create");
  assert.equal(JSON.parse(out[2].item.output).samples[0].row, 5);
  for (const message of out.slice(4, 7)) assert.equal(JSON.parse(message.item.output).ok, false);
  event.response.status = "cancelled";
  respondToTools(
    event,
    r,
    (x) => out.push(x),
    () => {},
  );
  assert.equal(out.length, 8);
});

test("late microphone permission cannot keep an abandoned session alive", async (t) => {
  const saved = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  let resolveMedia,
    stopped = false,
    closed = false;
  const media = new Promise((resolve) => {
    resolveMedia = resolve;
  });
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { mediaDevices: { getUserMedia: () => media } },
  });
  globalThis.RTCPeerConnection = class {
    close() {
      closed = true;
    }
  };
  t.after(() => {
    if (saved) Object.defineProperty(globalThis, "navigator", saved);
    else delete globalThis.navigator;
    delete globalThis.RTCPeerConnection;
  });
  const states = [];
  const rtc = realtime({
    audio: {},
    change: (s) => states.push(s),
    notify: () => {},
    relay: assert.fail,
  });
  const pending = rtc.connect(true, "en");
  rtc.disconnect();
  resolveMedia({
    getTracks: () => [
      {
        stop: () => {
          stopped = true;
        },
      },
    ],
  });
  await pending;
  assert.ok(closed && stopped);
  assert.deepEqual(states, ["connecting", "offline"]);
});

test("text-only session negotiates once and rejects stale answers", async (t) => {
  let config,
    channels = [],
    sent = [];
  const states = [];
  globalThis.RTCPeerConnection = class {
    close() {}
    addTransceiver(kind, opts) {
      assert.equal(kind, "audio");
      assert.equal(opts.direction, "recvonly");
    }
    createDataChannel() {
      const dc = { send: (s) => sent.push(JSON.parse(s)), readyState: "open", close: () => {} };
      channels.push(dc);
      return dc;
    }
    async createOffer() {
      return { sdp: "v=0" };
    }
    async setLocalDescription(o) {
      this.localDescription = o;
    }
    async setRemoteDescription(answer) {
      assert.equal(answer.sdp, "answer");
      channels[0].onopen();
    }
  };
  t.after(() => {
    delete globalThis.RTCPeerConnection;
  });
  const rtc = realtime({
    audio: {},
    change: (s) => states.push(s),
    notify: () => {},
    relay: (offer) => {
      config = offer;
    },
  });
  t.after(rtc.disconnect);
  await rtc.connect(false, "es");
  await rtc.receive({ nonce: "stale", answer: "wrong" });
  assert.deepEqual(states, ["connecting"]);
  await rtc.receive({ nonce: config.nonce, answer: "answer" });
  await rtc.receive({ nonce: config.nonce, answer: "answer" });
  assert.deepEqual(states, ["connecting", "connected"]);
  rtc.ask("What changed?");
  channels[0].onmessage({ data: JSON.stringify({ type: "response.created" }) });
  rtc.interrupt();
  assert.deepEqual(
    sent.map((e) => e.type),
    ["conversation.item.create", "response.create", "response.cancel", "output_audio_buffer.clear"],
  );
});
