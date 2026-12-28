import { FeatureExtractor } from "./dsp.js";
import { IntroMatcher } from "./matcher.js";

let session = null;
let templateRequest = null;

function loadTemplate() {
  if (!templateRequest) {
    templateRequest = fetch(chrome.runtime.getURL("template.json")).then((response) => {
      if (!response.ok) throw new Error(`模板读取失败（${response.status}）`);
      return response.json();
    });
  }
  return templateRequest;
}

function releaseSession(active) {
  if (!active) return;
  try { active.node.port.onmessage = null; } catch { /* Already detached. */ }
  try { active.node.disconnect(); } catch { /* Already disconnected. */ }
  try { active.source.disconnect(); } catch { /* Already disconnected. */ }
  try { for (const track of active.stream.getTracks()) track.stop(); } catch { /* Already stopped. */ }
  try {
    const closing = active.context.close();
    if (closing?.catch) closing.catch(() => {});
  } catch { /* Already closed. */ }
}

async function stopCapture() {
  const active = session;
  session = null;
  releaseSession(active);
}

function failCapture(active, error) {
  if (session !== active) return;
  session = null;
  releaseSession(active);
  chrome.runtime.sendMessage({
    target: "background",
    type: "CAPTURE_ERROR",
    message: String(error?.message || error || "音频分析失败")
  }).catch(() => {});
}

async function startCapture(streamId) {
  await stopCapture();
  const template = await loadTemplate();
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      mandatory: {
        chromeMediaSource: "tab",
        chromeMediaSourceId: streamId
      }
    },
    video: false
  });

  let context;
  let source;
  let node;
  const active = { stream, context: null, source: null, node: null, closed: false };
  try {
    context = new AudioContext({ latencyHint: "interactive" });
    await context.audioWorklet.addModule(chrome.runtime.getURL("audio-worklet.js"));
    source = context.createMediaStreamSource(stream);
    node = new AudioWorkletNode(context, "intro-capture", {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2]
    });
    active.context = context;
    active.source = source;
    active.node = node;
    active.extractor = new FeatureExtractor(template);
    active.matcher = new IntroMatcher(template);
    session = active;

    node.port.onmessage = (event) => {
      if (session !== active || event.data?.type !== "pcm") return;
      try {
        const frames = active.extractor.push(new Float32Array(event.data.samples));
        for (const frame of frames) {
          const match = active.matcher.addFrame(frame);
          if (!match) continue;
          session = null;
          releaseSession(active);
          chrome.runtime.sendMessage({
            target: "background",
            type: "INTRO_MATCH",
            score: match.score,
            referenceEnd: match.referenceEnd,
            templateDuration: match.templateDuration
          }).catch(() => {});
          return;
        }
      } catch (error) {
        failCapture(active, error);
      }
    };
    source.connect(node);
    node.connect(context.destination);
    await context.resume();
  } catch (error) {
    if (session === active) session = null;
    active.closed = true;
    releaseSession({ ...active, stream, context, source, node });
    throw error;
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || message.target !== "offscreen") return undefined;
  if (message.type === "START_CAPTURE") {
    startCapture(message.streamId).then(
      () => sendResponse({ ok: true }),
      (error) => sendResponse({ ok: false, error: String(error?.message || error) })
    );
    return true;
  }
  if (message.type === "STOP_CAPTURE") {
    stopCapture().then(
      () => sendResponse({ ok: true }),
      () => sendResponse({ ok: true })
    );
    return true;
  }
  return undefined;
});
