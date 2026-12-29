import { respondToTools } from "./engine.js";

// The host relays an SDP offer once. Media and tool responses use the peer connection.
export function realtime({ replay, relay, audio, change, notify, log, refresh }) {
  let active = null;
  function disconnect() {
    const current = active;
    active = null;
    if (current) {
      clearTimeout(current.deadline);
      clearTimeout(current.limit);
      current.source?.getTracks().forEach((track) => track.stop());
      current.channel?.close();
      current.peer?.close();
      audio.srcObject = null;
      audio.controls = false;
    }
    change("offline");
  }
  function fail(current) {
    if (current !== active) return;
    disconnect();
    notify("failed");
  }
  function send(event) {
    if (active?.channel?.readyState !== "open") return;
    active.channel.send(JSON.stringify(event));
  }
  async function connect(microphone, lang) {
    if (active) return;
    const current = {};
    active = current;
    change("connecting");
    current.deadline = setTimeout(() => fail(current), 35000);
    try {
      current.nonce = crypto.randomUUID();
      const peer = (current.peer = new RTCPeerConnection());
      peer.onconnectionstatechange = () => {
        if (["failed", "closed"].includes(peer.connectionState)) fail(current);
      };
      peer.ontrack = ({ streams, track }) => {
        if (current !== active) return;
        audio.srcObject = streams[0] || new MediaStream([track]);
        audio.play().catch(() => {
          if (current === active) {
            audio.controls = true;
            notify("noAudio");
          }
        });
      };
      if (microphone) {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (current !== active) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        current.source = stream;
        for (const track of stream.getAudioTracks()) {
          track.onended = () => fail(current);
          peer.addTrack(track, stream);
        }
      } else {
        peer.addTransceiver("audio", { direction: "recvonly" });
      }
      const dc = (current.channel = peer.createDataChannel("oai-events"));
      dc.onopen = () => {
        if (current !== active) return;
        clearTimeout(current.deadline);
        current.limit = setTimeout(() => {
          if (active === current) {
            disconnect();
            notify("long");
          }
        }, 900000);
        change("connected");
      };
      dc.onerror = dc.onclose = () => fail(current);
      dc.onmessage = ({ data }) => {
        if (active !== current) return;
        try {
          const event = JSON.parse(data);
          if (event.type === "response.created") current.responding = true;
          if (event.type === "response.done") {
            current.responding = false;
            if (event.response?.status === "failed") notify("error");
          }
          if (event.type === "response.output_audio_transcript.done") log(event.transcript);
          if (event.type === "response.output_text.done") log(event.text);
          if (event.type === "error") notify("error");
          respondToTools(event, replay, send, refresh);
        } catch {
          notify("error");
        }
      };
      await peer.setLocalDescription(await peer.createOffer());
      if (current === active) relay({ nonce: current.nonce, offer: peer.localDescription.sdp, lang });
    } catch {
      fail(current);
    }
  }
  async function receive(reply) {
    const current = active;
    if (!current || !reply || reply.nonce !== current.nonce || current.answered) return;
    current.answered = true;
    if (!reply.answer) return fail(current);
    try {
      await current.peer.setRemoteDescription({ type: "answer", sdp: reply.answer });
    } catch {
      fail(current);
    }
  }
  function interrupt() {
    if (active?.responding) send({ type: "response.cancel" });
    send({ type: "output_audio_buffer.clear" });
  }
  function ask(text) {
    if (active?.responding) interrupt();
    send({
      type: "conversation.item.create",
      item: { type: "message", role: "user", content: [{ type: "input_text", text }] },
    });
    send({ type: "response.create" });
  }
  return { connect, disconnect, receive, interrupt, ask };
}
