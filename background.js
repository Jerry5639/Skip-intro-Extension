const OFFSCREEN_PATH = "offscreen.html";
const CAPTURE_BADGE_BACKGROUND = "#166534";
const ERROR_BADGE_BACKGROUND = "#991b1b";
const DEFAULT_BADGE_BACKGROUND = "#334155";

let activeCapture = null;
let busy = false;
let operationQueue = Promise.resolve();
const matchCollectors = new Map();

function queueOperation(task) {
  const operation = operationQueue.then(task, task);
  operationQueue = operation.catch(() => {});
  return operation;
}

async function setBadge(text, color = DEFAULT_BADGE_BACKGROUND, title = "识别《生活大爆炸》片头（点击开始/停止）") {
  await chrome.action.setBadgeText({ text });
  if (text) await chrome.action.setBadgeBackgroundColor({ color });
  await chrome.action.setTitle({ title });
}

async function ensureOffscreenDocument() {
  if (await chrome.offscreen.hasDocument()) return;
  try {
    await chrome.offscreen.createDocument({
      url: OFFSCREEN_PATH,
      reasons: ["USER_MEDIA", "AUDIO_PLAYBACK"],
      justification: "捕获当前标签页的音频并在本机识别片头，同时保持原视频声音可听。"
    });
  } catch (error) {
    if (!/single offscreen|already exists/i.test(String(error))) throw error;
  }
}

async function sendToContent(tabId, message, options = {}) {
  try {
    return await chrome.tabs.sendMessage(tabId, message, options);
  } catch {
    // A closed or navigated tab simply has no panel left to update.
    return undefined;
  }
}

function collectVideoCandidates(tabId, requestId, timeoutMs = 350) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      const collector = matchCollectors.get(requestId);
      if (!collector) return;
      matchCollectors.delete(requestId);
      resolve(collector.candidates);
    }, timeoutMs);
    const collector = { tabId, candidates: [], resolve, timer };
    matchCollectors.set(requestId, collector);
    sendToContent(tabId, { type: "PROBE_VIDEO", requestId });
  });
}

async function dispatchMatchToVideo(tabId, message) {
  const requestId = crypto.randomUUID();
  const candidates = await collectVideoCandidates(tabId, requestId);
  candidates.sort((left, right) => right.rank - left.rank);
  for (const candidate of candidates) {
    const response = await sendToContent(tabId, {
      type: "MATCH_ACCEPT",
      requestId,
      referenceEnd: message.referenceEnd,
      templateDuration: message.templateDuration,
      score: message.score
    }, { frameId: candidate.frameId });
    if (response?.handled) return;
  }
  await sendToContent(
    tabId,
    { type: "NO_VIDEO_FOUND", requestId },
    { frameId: 0 }
  );
}

function friendlyError(error) {
  const raw = String(error?.message || error || "未知错误");
  if (/active stream/i.test(raw)) return "无法捕获：当前已有标签页正在被捕获。";
  if (/permission|denied|not been invoked/i.test(raw)) return "无法捕获：请在要识别的视频标签页点击扩展图标后重试。";
  if (/cannot be scripted|chrome:\/\/|edge:\/\/|extensions gallery|missing host permission/i.test(raw)) {
    return "此页面受浏览器保护，扩展不能注入。请打开普通的 http/https 视频页面。";
  }
  if (/no video|not found/i.test(raw)) return raw;
  return `操作失败：${raw}`;
}

async function stopCapture(options = {}) {
  const { keepBadge = false } = options;
  const capture = activeCapture;
  activeCapture = null;

  try {
    await chrome.runtime.sendMessage({ target: "offscreen", type: "STOP_CAPTURE" });
  } catch {
    // The offscreen page may not exist or may already have stopped.
  }
  try {
    if (await chrome.offscreen.hasDocument()) await chrome.offscreen.closeDocument();
  } catch {
    // Document teardown races are harmless here.
  }
  if (!keepBadge) await setBadge("");
  if (capture) await sendToContent(capture.tabId, { type: "CAPTURE_STATUS", state: "stopped" });
}

async function startCapture(tab, streamIdPromise) {
  const url = tab.url || tab.pendingUrl || "";
  if (!/^https?:\/\//i.test(url)) throw new Error("此页面受浏览器保护或不是普通网页，请换到非 DRM 的 http/https 视频页面。");
  if (!tab.id) throw new Error("没有找到当前标签页。");

  await setBadge("…", DEFAULT_BADGE_BACKGROUND, "正在准备片头识别…");
  const streamId = await streamIdPromise;
  if (!streamId) throw new Error("浏览器没有返回标签页音频流。");
  await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: ["content.js"] });
  await ensureOffscreenDocument();
  const response = await chrome.runtime.sendMessage({
    target: "offscreen",
    type: "START_CAPTURE",
    tabId: tab.id,
    streamId
  });
  if (!response?.ok) throw new Error(response?.error || "音频分析器未能启动。");

  activeCapture = { tabId: tab.id, startedAt: Date.now() };
  await setBadge("听", CAPTURE_BADGE_BACKGROUND, "正在识别片头；点击扩展图标停止");
  await sendToContent(tab.id, { type: "CAPTURE_STATUS", state: "listening" });
}

chrome.action.onClicked.addListener((tab) => {
  if (activeCapture || busy) {
    queueOperation(async () => {
      await stopCapture();
    });
    return;
  }

  busy = true;
  const streamIdPromise = chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
  streamIdPromise.catch(() => {});
  queueOperation(async () => {
    try {
      await startCapture(tab, streamIdPromise);
    } catch (error) {
      const message = friendlyError(error);
      activeCapture = null;
      try {
        await stopCapture();
      } catch {
        // Preserve the original start error.
      }
      await setBadge("!", ERROR_BADGE_BACKGROUND, message);
      if (tab.id) await sendToContent(tab.id, { type: "CAPTURE_STATUS", state: "error", message });
    } finally {
      busy = false;
    }
  });
});

chrome.tabs.onRemoved.addListener((tabId) => {
  if (activeCapture?.tabId === tabId) {
    queueOperation(async () => {
      await stopCapture();
    });
  }
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (tabId === activeCapture?.tabId && changeInfo.status === "loading") {
    queueOperation(async () => {
      await stopCapture();
    });
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || message.target !== "background") return undefined;

  if (message.type === "STOP_REQUEST") {
    queueOperation(async () => {
      await stopCapture();
    }).then(
      () => sendResponse({ ok: true }),
      (error) => sendResponse({ ok: false, error: friendlyError(error) })
    );
    return true;
  }

  if (message.type === "INTRO_MATCH") {
    if (!sender.url || !sender.url.endsWith(`/${OFFSCREEN_PATH}`)) return undefined;
    queueOperation(async () => {
      const capture = activeCapture;
      if (!capture) return;
      await stopCapture({ keepBadge: true });
      await setBadge("✓", CAPTURE_BADGE_BACKGROUND, "已识别片头。请回到视频页面确认手动跳过。");
      await dispatchMatchToVideo(capture.tabId, message);
    }).catch(async (error) => {
      await setBadge("!", ERROR_BADGE_BACKGROUND, friendlyError(error));
    });
    return undefined;
  }

  if (message.type === "CAPTURE_ERROR") {
    if (!sender.url || !sender.url.endsWith(`/${OFFSCREEN_PATH}`)) return undefined;
    queueOperation(async () => {
      const capture = activeCapture;
      if (capture) {
        await stopCapture();
        await sendToContent(capture.tabId, {
          type: "CAPTURE_STATUS",
          state: "error",
          message: "音频处理中断，请重新点击扩展图标。"
        });
      }
    }).catch(() => {});
  }

  if (message.type === "VIDEO_CANDIDATE") {
    const collector = matchCollectors.get(message.requestId);
    if (!collector || sender.tab?.id !== collector.tabId || sender.frameId === undefined) return undefined;
    collector.candidates.push({
      frameId: sender.frameId,
      rank: Number(message.rank) || 0
    });
    return undefined;
  }
  return undefined;
});
