import { Replay, clock, units, parseClock } from "./engine.js";
import { copy } from "./copy.js";
import { realtime } from "./realtime.js";

const $ = (id) => document.getElementById(id);
const host = (type, body) =>
  parent.postMessage({ isStreamlitMessage: true, type: "streamlit:" + type, ...body }, location.origin);
function element(tag, text, cls) {
  const el = document.createElement(tag);
  el.textContent = text;
  if (cls) el.className = cls;
  return el;
}
let replay,
  rtc,
  enabled = false,
  text = copy.es,
  connection = "offline";
let a,
  b,
  lastTime = 0,
  frameId = null,
  cursorX;
let activeLine;
const transcriptLines = new Map();
const fmt = (n) => (Number.isFinite(n) ? String(+n.toFixed(2)) : "—");
function notify(code) {
  $("notice").textContent = text[code] || "";
}
function log(message, student = false) {
  if (!message) return;
  $("dialog").append(
    element("p", (student ? text.student : text.coach) + " · " + message, student ? "student" : ""),
  );
  $("dialog").scrollTop = $("dialog").scrollHeight;
}
function change(state) {
  connection = state;
  $("connection").textContent = text[state];
  $("language").disabled = state !== "offline";
  $("voice").hidden = $("typed").hidden = state !== "offline" || !enabled;
  $("leave").hidden = state === "offline";
  $("interrupt").hidden = state !== "connected";
  $("ask").hidden = state !== "connected";
  $("consent").textContent = enabled ? text.consent : text.disabled;
}
function jumpButton(t, label) {
  const button = element("button", label, "jump");
  button.prepend(element("span", clock(t), "stamp"));
  button.onclick = () => seek(t);
  return button;
}
function markCurrentLine() {
  const line = transcriptLines.get(replay.current);
  if (activeLine === line) return;
  activeLine?.removeAttribute("aria-current");
  line?.setAttribute("aria-current", "time");
  activeLine = line;
}

function transcript() {
  const list = $("transcript"),
    query = $("search").value.trim().toLowerCase();
  const rows = replay.rows.filter((row) =>
    query
      ? (row.crew + " " + row.words + " " + clock(row.t)).toLowerCase().includes(query)
      : row.t <= replay.second && row.t > replay.second - 20,
  );
  const focused = list.contains(document.activeElement) ? document.activeElement : null;
  const visible = new Set(rows);
  for (const [row, button] of transcriptLines) {
    if (!visible.has(row)) {
      button.remove();
      transcriptLines.delete(row);
    }
  }
  if (!rows.length) list.textContent = text.noMatch;
  else if (!transcriptLines.size) list.replaceChildren();
  for (const [index, row] of rows.entries()) {
    let button = transcriptLines.get(row);
    if (!button) {
      button = jumpButton(row.t, (row.crew || "—") + " · " + row.words);
      button.className = "transcript";
      transcriptLines.set(row, button);
    }
    if (list.children[index] !== button) list.insertBefore(button, list.children[index] || null);
  }
  markCurrentLine();
  if (!query && !focused) list.scrollTop = list.scrollHeight;
}
function limits() {
  const duration = +$("zoom").value;
  if (!duration) return [replay.min, replay.max];
  const start = Math.max(replay.min, Math.min(replay.max - duration, replay.second - duration / 2));
  return [start, Math.min(replay.max, start + duration)];
}
function chart() {
  const canvas = $("trend"),
    w = canvas.clientWidth,
    h = canvas.clientHeight;
  if (!w || !h) return;
  const ratio = window.devicePixelRatio || 1;
  if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(h * ratio)) {
    canvas.width = Math.round(w * ratio);
    canvas.height = Math.round(h * ratio);
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const [start, end] = limits();
  const current = replay.current;
  const x = (time) => 4 + ((w - 8) * (time - start)) / Math.max(1, end - start);
  if (replay.loop) {
    ctx.fillStyle = "#31527955";
    ctx.fillRect(x(replay.loop[0]), 0, x(replay.loop[1]) - x(replay.loop[0]), h);
  }
  ctx.font = "11px system-ui";
  replay.active.forEach((key, index) => {
    const color = ["#60e1c3", "#82bfff"][index];
    const top = index * (h / 2);
    const rows = replay.rows.filter((r) => r.t >= start && r.t <= end && Number.isFinite(r[key]));
    const values = rows.map((r) => r[key]);
    const lo = Math.min(...values),
      hi = Math.max(...values);
    ctx.fillStyle = "#2b4153";
    ctx.fillRect(0, top + h / 2 - 3, w, 1);
    ctx.fillStyle = color;
    if (!rows.length) return;
    ctx.fillText(text[key] + "    " + fmt(lo) + " – " + fmt(hi) + " " + units[key], 4, top + 12);
    const y = (v) => top + 20 + (h / 2 - 28) * (1 - (v - lo) / (hi - lo || 1));
    ctx.beginPath();
    for (const row of rows) ctx.lineTo(x(row.t), y(row[key]));
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    for (const row of rows) ctx.fillRect(x(row.t) - 1, y(row[key]) - 1, 2, 2);
    if (current.t >= start && Number.isFinite(current[key])) {
      ctx.beginPath();
      ctx.arc(x(current.t), y(current[key]), 3.6, 0, 2 * Math.PI);
      ctx.fill();
    }
  });
  // The sampled curves only change at whole seconds or on user input.
  // Keep the moving cursor separate from the canvas raster.
  cursorX = x;
  moveCursor();
}
function moveCursor() {
  if (cursorX) $("cursor").style.transform = "translateX(" + cursorX(replay.t) + "px)";
}
function metrics() {
  $("metrics").replaceChildren();
  for (const key of Object.keys(units)) {
    const cell = element("button", text[key], "metric");
    cell.id = "metric-" + key;
    const value = element("b", "");
    value.append(element("span", ""), element("small", " " + units[key]));
    cell.append(value);
    cell.onclick = () => {
      replay.active = [key, replay.active.find((k) => k !== key)];
      update();
    };
    $("metrics").append(cell);
  }
}
function update() {
  $("play").textContent = text[replay.playing ? "pause" : "play"];
  const time = clock(replay.t);
  const current = replay.current;
  $("time").textContent = time;
  $("scrub").setAttribute("aria-valuetext", time);
  $("trend").setAttribute("aria-valuetext", time);
  $("trend").setAttribute("aria-valuenow", String(replay.second));
  $("scrub").value = replay.second;
  $("sample").textContent = text.sample + " · " + clock(current.t) + " · #" + current.row;
  for (const key of Object.keys(units)) {
    const cell = $("metric-" + key);
    cell.dataset.axis = replay.active.indexOf(key);
    cell.setAttribute("aria-pressed", String(replay.active.includes(key)));
    cell.querySelector("span").textContent = fmt(current[key]);
  }
  $("pointA").textContent = "A · " + (a == null ? "—" : clock(a));
  $("pointB").textContent = "B · " + (b == null ? "—" : clock(b));
  $("repeat").setAttribute("aria-pressed", String(Boolean(replay.loop)));
  if ($("search").value.trim()) markCurrentLine();
  else transcript();
  chart();
  syncPlayback();
}
function seek(t) {
  replay.seek(Math.max(replay.min, Math.min(t, replay.max)));
  notify();
  update();
}
function notes() {
  $("saved").replaceChildren();
  replay.notes.forEach(({ t, label }, index) => {
    const row = element("div", "", "savedRow"),
      remove = element("button", "×");
    remove.setAttribute("aria-label", text.remove + " " + label);
    remove.onclick = () => {
      replay.notes.splice(index, 1);
      notes();
    };
    row.append(jumpButton(t, label), remove);
    $("saved").append(row);
  });
}
function check(result) {
  const q = replay.question;
  $("quiz").disabled = !!q;
  $("choices").replaceChildren();
  const stats = replay.debrief();
  $("score").textContent = stats.correct + " / " + stats.total;
  $("question").textContent = text.active;
  if (q) {
    $("question").textContent =
      text[q.key] +
      " · " +
      q.from.time +
      " (#" +
      q.from.row +
      ") → " +
      q.to.time +
      " (#" +
      q.to.row +
      "). " +
      text.question;
    text.directions.forEach((label, i) => {
      const button = element("button", label);
      button.onclick = () => {
        check(replay.answer(i - 1));
        $("summary").hidden = true;
      };
      $("choices").append(button);
    });
  } else if (result) {
    $("question").textContent =
      (result.passed ? text.correct : text.review) +
      " · " +
      text[result.key] +
      " · " +
      result.from.value +
      " → " +
      result.to.value +
      " " +
      units[result.key] +
      " · Data.csv #" +
      result.from.row +
      " / #" +
      result.to.row;
  }
}
function summary() {
  const box = $("summary"),
    stats = replay.debrief();
  box.hidden = false;
  box.replaceChildren(
    element("p", text.result + " · " + stats.correct + " / " + stats.total),
    element("p", stats.review.length ? text.follow : stats.total ? text.ready : text.none),
  );
  for (const item of stats.review)
    box.append(jumpButton(parseClock(item.time), text[item.metric] + " #" + item.row));
}
function refresh(name) {
  notify();
  if (name === "quiz") {
    check();
    $("summary").hidden = true;
  }
  if (name === "debrief") summary();
  if (name !== "get_context") update();
}
function download() {
  const stats = replay.debrief();
  const lines = [
    "MOJO 69 · " + text.debrief,
    "Data.csv · CST",
    text.result + " " + stats.correct + " / " + stats.total,
    "",
    ...replay.attempts.map((q) =>
      [
        q.from.time + " #" + q.from.row + " → " + q.to.time + " #" + q.to.row,
        text[q.key],
        q.from.value + " → " + q.to.value + " " + units[q.key],
        text.directions[q.direction + 1],
        q.passed ? text.correct : text.review,
      ].join(" · "),
    ),
    "",
    text.notes,
    ...replay.notes.map((n) => clock(n.t) + " · " + n.label),
    "",
    text.foot,
  ];
  const url = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/plain;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "MOJO69-" + $("language").value + ".txt";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function translate() {
  const lang = $("language").value;
  document.documentElement.lang = lang;
  text = copy[lang];
  document.querySelectorAll("[data-i]").forEach((el) => {
    el.textContent = text[el.dataset.i];
  });
  document.querySelectorAll("[data-p]").forEach((el) => {
    el.placeholder = text[el.dataset.p];
  });
  if (!$("dialog").children.length) $("dialog").textContent = enabled ? text.local : text.active;
  change(connection);
  $("trend").setAttribute("aria-label", text.trend);
  metrics();
  update();
  if ($("search").value.trim()) transcript();
  check();
  notes();
  notify();
  if (!$("summary").hidden) summary();
}
function syncPlayback() {
  if (!replay.playing) {
    if (frameId !== null) cancelAnimationFrame(frameId);
    frameId = null;
  } else if (frameId === null) {
    lastTime = performance.now();
    frameId = requestAnimationFrame(frame);
  }
}
function frame(now) {
  const second = replay.second;
  replay.advance((now - lastTime) / 1000);
  lastTime = now;
  if (second !== replay.second || !replay.playing) update();
  else moveCursor();
  if (replay.playing) frameId = requestAnimationFrame(frame);
}

function seekWithKeyboard(event) {
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  const step = event.shiftKey ? 10 : 1;
  const targets = {
    ArrowLeft: replay.second - step,
    ArrowDown: replay.second - step,
    ArrowRight: replay.second + step,
    ArrowUp: replay.second + step,
    PageUp: replay.second + 10,
    PageDown: replay.second - 10,
    Home: replay.min,
    End: replay.max,
  };
  if (!Object.hasOwn(targets, event.key)) return;
  event.preventDefault();
  seek(targets[event.key]);
}
function mount(rows) {
  replay = new Replay(rows);
  replay.seek(Math.min(replay.max, Math.max(replay.min, 72992)));
  $("deck").hidden = false;
  $("scrub").min = replay.min;
  $("scrub").max = replay.max;
  $("trend").setAttribute("aria-valuemin", String(replay.min));
  $("trend").setAttribute("aria-valuemax", String(replay.max));
  $("trend").onkeydown = seekWithKeyboard;
  $("start").textContent = clock(replay.min);
  $("end").textContent = clock(replay.max);
  $("scrub").oninput = (e) => seek(+e.target.value);
  $("prev").onclick = () => seek(replay.second - 10);
  $("next").onclick = () => seek(replay.second + 10);
  $("play").onclick = () => {
    replay.play(!replay.playing);
    update();
  };
  $("speed").onchange = (e) => {
    replay.speed = +e.target.value;
  };
  $("zoom").onchange = chart;
  $("trend").onclick = (e) => {
    const [start, end] = limits();
    seek(Math.round(start + ((end - start) * (e.offsetX - 4)) / (e.target.clientWidth - 8)));
  };
  $("pointA").onclick = () => {
    a = replay.second;
    replay.loop = null;
    update();
  };
  $("pointB").onclick = () => {
    b = replay.second;
    replay.loop = null;
    update();
  };
  $("repeat").onclick = () => {
    try {
      replay.repeat(a, b);
      notify();
      update();
    } catch {
      notify("invalid");
    }
  };
  $("clear").onclick = () => {
    replay.loop = null;
    a = b = null;
    notify();
    update();
  };
  $("search").oninput = transcript;
  $("note").onsubmit = (e) => {
    e.preventDefault();
    const input = $("noteText");
    replay.notes.push({ t: replay.second, label: input.value.trim() || text.saved });
    input.value = "";
    notes();
    $("saved").scrollTop = $("saved").scrollHeight;
  };
  $("quiz").onclick = () => {
    try {
      replay.checkpoint();
      refresh("quiz");
    } catch {
      notify("insufficient");
      update();
    }
  };
  $("debrief").onclick = () => {
    replay.play(false);
    refresh("debrief");
  };
  $("export").onclick = download;
  $("language").onchange = translate;
  rtc = realtime({
    replay,
    audio: $("sound"),
    log,
    notify,
    refresh,
    change,
    relay: (value) => host("setComponentValue", { value, dataType: "json" }),
  });
  $("voice").onclick = () => {
    notify();
    rtc.connect(true, $("language").value);
  };
  $("typed").onclick = () => {
    notify();
    rtc.connect(false, $("language").value);
  };
  $("leave").onclick = rtc.disconnect;
  $("interrupt").onclick = rtc.interrupt;
  $("ask").onsubmit = (e) => {
    e.preventDefault();
    const value = $("query").value.trim();
    if (value && connection === "connected") {
      log(value, true);
      rtc.ask(value);
      $("query").value = "";
    }
  };
  window.addEventListener("pagehide", rtc.disconnect);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      replay.play(false);
      update();
    }
  });
  translate();
  new ResizeObserver(() => {
    chart();
    host("setFrameHeight", { height: Math.ceil($("deck").getBoundingClientRect().height) + 2 });
  }).observe($("deck"));
}
window.addEventListener("message", (event) => {
  if (
    event.source !== parent ||
    event.origin !== location.origin ||
    event.data?.type !== "streamlit:render"
  )
    return;
  const { rows, enabled: allowed, reply } = event.data.args;
  enabled = allowed;
  if (!replay) mount(rows);
  if (!enabled && connection !== "offline") rtc.disconnect();
  change(connection);
  rtc.receive(reply);
});
host("componentReady", { apiVersion: 1 });
