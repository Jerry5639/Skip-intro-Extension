(() => {
  const CONTROLLER_KEY = "__tbbtIntroSkipperControllerV2";
  const HOST_ID = "tbbt-intro-skipper-host";
  if (globalThis[CONTROLLER_KEY]) return;

  const controller = {
    host: null,
    root: null,
    panel: null,
    status: null,
    skipButton: null,
    undoButton: null,
    closeButton: null,
    session: null,
    hideTimer: null,
    isTop: false,

    setup() {
      try { this.isTop = window === window.top; } catch { this.isTop = false; }
      if (!this.host) this.mount();
      chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
        if (message?.type === "CAPTURE_STATUS") {
          this.onCaptureStatus(message);
          sendResponse({ ok: true });
        } else if (message?.type === "PROBE_VIDEO") {
          this.onProbeVideo(message);
        } else if (message?.type === "MATCH_ACCEPT") {
          sendResponse({ handled: this.onMatch(message) });
        } else if (message?.type === "NO_VIDEO_FOUND") {
          if (this.isTop) {
            this.clearSession();
            this.setStatus("识别到片头，但页面及所有可访问的框架里都没有找到可控制的视频。\n这可能不是标准网页视频播放器。", "error");
            this.showPanel();
          }
          sendResponse({ ok: true });
        }
      });
    },

    mount() {
      for (const staleHost of document.querySelectorAll(`#${HOST_ID}`)) staleHost.remove();
      const host = document.createElement("div");
      host.id = HOST_ID;
      host.style.cssText = "all: initial; position: fixed; inset: auto 0 0 auto; z-index: 2147483647;";
      const root = host.attachShadow({ mode: "open" });
      root.innerHTML = `
        <style>
          :host { all: initial; }
          .panel {
            box-sizing: border-box; width: min(360px, calc(100vw - 32px)); margin: 0 16px 20px 0;
            padding: 15px 16px; border-radius: 16px; border: 1px solid rgba(148, 163, 184, .28);
            background: rgba(15, 23, 42, .96); color: #f8fafc; font-family:
              "Segoe UI", "Microsoft YaHei", system-ui, sans-serif; font-size: 14px;
            line-height: 1.55; box-shadow: 0 14px 38px rgba(0, 0, 0, .38);
            backdrop-filter: blur(14px);
          }
          .panel[hidden] { display: none; }
          .header { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 6px; }
          .title { font-size: 15px; font-weight: 700; letter-spacing: .01em; color: #f8fafc; }
          .close {
            border: 0; border-radius: 8px; padding: 3px 8px; cursor: pointer;
            color: #cbd5e1; background: transparent; font: inherit; font-size: 13px;
          }
          .close:hover { color: #fff; background: rgba(148, 163, 184, .16); }
          .status { margin: 0; color: #cbd5e1; white-space: pre-line; }
          .status.error { color: #fca5a5; }
          .status.success { color: #bbf7d0; }
          .actions { display: flex; gap: 8px; margin-top: 12px; flex-wrap: wrap; }
          button.primary, button.secondary {
            border: 0; border-radius: 10px; padding: 9px 14px; cursor: pointer;
            font: inherit; font-weight: 650; transition: transform .08s ease, background .15s ease;
          }
          button.primary { color: #052e16; background: #86efac; }
          button.primary:hover { background: #bbf7d0; }
          button.secondary { color: #e2e8f0; background: rgba(148, 163, 184, .16); }
          button.secondary:hover { background: rgba(148, 163, 184, .26); }
          button:active { transform: translateY(1px); }
          button[hidden] { display: none; }
          .privacy { margin: 9px 0 0; color: #94a3b8; font-size: 11px; line-height: 1.5; }
        </style>
        <section class="panel" role="status" aria-live="polite" hidden>
          <div class="header">
            <span class="title">片头识别 · 生活大爆炸</span>
            <button class="close" type="button" aria-label="停止并关闭提示">关闭</button>
          </div>
          <p class="status"></p>
          <div class="actions">
            <button class="primary skip" type="button" hidden></button>
            <button class="secondary undo" type="button" hidden>撤销跳转</button>
          </div>
          <p class="privacy">只在本机分析当前标签页声音；不保存录音、不上传、不自动跳转。</p>
        </section>`;
      (document.documentElement || document.body).appendChild(host);
      this.host = host;
      this.root = root;
      this.panel = root.querySelector(".panel");
      this.status = root.querySelector(".status");
      this.skipButton = root.querySelector(".skip");
      this.undoButton = root.querySelector(".undo");
      this.closeButton = root.querySelector(".close");
      this.closeButton.addEventListener("click", () => this.stop());
      this.skipButton.addEventListener("click", () => this.skip());
      this.undoButton.addEventListener("click", () => this.undo());
      for (const eventName of ["pointerdown", "mousedown", "mouseup", "click", "dblclick", "keydown"]) {
        this.panel.addEventListener(eventName, (event) => event.stopPropagation());
      }
    },

    setStatus(text, tone = "") {
      this.status.textContent = text;
      this.status.className = `status ${tone}`.trim();
    },

    clearHideTimer() {
      if (this.hideTimer) clearTimeout(this.hideTimer);
      this.hideTimer = null;
    },

    clearSession() {
      if (this.session?.video && this.session.onSeeking) {
        this.session.video.removeEventListener("seeking", this.session.onSeeking);
      }
      this.session = null;
      this.skipButton.hidden = true;
      this.undoButton.hidden = true;
    },

    showPanel() {
      this.clearHideTimer();
      this.panel.hidden = false;
    },

    stop() {
      this.clearSession();
      this.panel.hidden = true;
      this.setStatus("");
      chrome.runtime.sendMessage({ target: "background", type: "STOP_REQUEST" }).catch(() => {});
    },

    onCaptureStatus(message) {
      if (message.state === "listening") {
        this.clearSession();
        if (this.isTop) {
          this.setStatus("正在聆听本页声音…\n请让片头开始播放，识别到后由你决定是否跳过。");
          this.showPanel();
        } else {
          this.panel.hidden = true;
        }
        return;
      }
      if (!this.isTop) return;
      if (message.state === "error") {
        this.clearSession();
        this.setStatus(message.message || "操作失败，请点击扩展图标重试。", "error");
        this.showPanel();
        return;
      }
      if (message.state === "stopped" && !this.session) {
        this.panel.hidden = true;
        this.setStatus("");
      }
    },

    collectVideos(root = document, found = []) {
      for (const element of root.querySelectorAll("*")) {
        if (element.tagName === "VIDEO") found.push(element);
        if (element.shadowRoot) this.collectVideos(element.shadowRoot, found);
      }
      return found;
    },

    findActiveVideo() {
      const best = this.rankVideos()[0];
      return best?.video || null;
    },

    rankVideos() {
      const videos = this.collectVideos();
      return videos.map((video) => {
        const rect = video.getBoundingClientRect();
        const style = getComputedStyle(video);
        const clippedWidth = Math.max(0, Math.min(rect.right, window.innerWidth) - Math.max(rect.left, 0));
        const clippedHeight = Math.max(0, Math.min(rect.bottom, window.innerHeight) - Math.max(rect.top, 0));
        const visible = rect.width >= 120 && rect.height >= 80 && clippedWidth > 0 && clippedHeight > 0 &&
          style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity) > 0;
        const playing = !video.paused && !video.ended;
        const area = Math.max(0, rect.width * rect.height);
        const rank = (visible ? 1e12 : 0) + (playing ? 1e9 : 0) + area + Math.min(4, Number(video.readyState) || 0) * 100;
        return { video, rank };
      }).sort((left, right) => right.rank - left.rank);
    },

    onProbeVideo(message) {
      const best = this.rankVideos()[0];
      if (!best) return;
      chrome.runtime.sendMessage({
        target: "background",
        type: "VIDEO_CANDIDATE",
        requestId: message.requestId,
        rank: best.rank
      }).catch(() => {});
    },

    formatTime(totalSeconds) {
      const seconds = Math.max(0, Math.floor(totalSeconds));
      const hours = Math.floor(seconds / 3600);
      const minutes = Math.floor((seconds % 3600) / 60);
      const remainder = seconds % 60;
      const mm = String(minutes).padStart(2, "0");
      const ss = String(remainder).padStart(2, "0");
      return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
    },

    onMatch(message) {
      this.clearSession();
      const video = this.findActiveVideo();
      if (!video) return false;
      if (Math.abs(video.playbackRate - 1) > 0.02) {
        this.setStatus("识别到片头，但当前不是 1× 播放，无法安全计算结束点。\n请恢复正常速度后重新点击扩展图标。", "error");
        this.showPanel();
        return true;
      }

      const remaining = Number(message.templateDuration) - Number(message.referenceEnd);
      const target = video.currentTime + Math.max(0, remaining);
      if (!Number.isFinite(target) || target <= video.currentTime + 0.15) {
        this.setStatus("识别到片头旋律，但片头结束位置已经过去，因此没有显示跳过按钮。", "error");
        this.showPanel();
        return true;
      }
      const safeTarget = Number.isFinite(video.duration) ? Math.min(target, video.duration) : target;
      if (safeTarget <= video.currentTime + 0.15) {
        this.setStatus("片头已接近结束，无需跳转。", "success");
        this.showPanel();
        return true;
      }

      const session = {
        video,
        target: safeTarget,
        previousTime: null,
        skipped: false,
        suppressSeeking: false,
        onSeeking: null
      };
      session.onSeeking = () => {
        if (session.suppressSeeking || session.skipped) return;
        this.clearSession();
        this.setStatus("你已手动调整播放进度，本次跳过提示已取消。");
        this.showPanel();
      };
      video.addEventListener("seeking", session.onSeeking);
      this.session = session;
      this.setStatus(`识别到片头旋律！\n已停止声音分析。点击按钮只会跳转一次，是否跳过由你决定。`, "success");
      this.skipButton.textContent = `跳过片头 · 到 ${this.formatTime(safeTarget)}`;
      this.skipButton.hidden = false;
      this.undoButton.hidden = true;
      this.showPanel();
      return true;
    },

    skip() {
      const session = this.session;
      if (!session || session.skipped) return;
      const { video, target } = session;
      if (!video.isConnected) {
        this.clearSession();
        this.setStatus("视频元素已被页面移除，无法跳过。", "error");
        return;
      }
      if (target <= video.currentTime + 0.1) {
        this.clearSession();
        this.setStatus("当前播放位置已到达片头末尾，无需再跳过。", "success");
        return;
      }
      session.previousTime = video.currentTime;
      session.suppressSeeking = true;
      try {
        video.currentTime = target;
      } catch (error) {
        session.suppressSeeking = false;
        this.setStatus(`浏览器拒绝跳转：${String(error?.message || error)}`, "error");
        return;
      }
      session.skipped = true;
      const onSeeking = session.onSeeking;
      session.onSeeking = null;
      if (onSeeking) video.removeEventListener("seeking", onSeeking);
      this.skipButton.hidden = true;
      this.undoButton.hidden = false;
      this.setStatus("已按你的点击跳过片头，没有自动播放或自动继续跳转。", "success");
    },

    undo() {
      const session = this.session;
      if (!session || !session.skipped || session.previousTime === null) return;
      if (!session.video.isConnected) {
        this.clearSession();
        this.setStatus("视频元素已被页面移除，无法撤销。", "error");
        return;
      }
      try {
        session.video.currentTime = session.previousTime;
        this.clearSession();
        this.setStatus("已撤销跳转，回到之前的位置。", "success");
      } catch (error) {
        this.setStatus(`无法撤销：${String(error?.message || error)}`, "error");
      }
    }
  };

  globalThis[CONTROLLER_KEY] = controller;
  controller.setup();
})();
