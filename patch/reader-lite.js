/**
 * 语音朗读：把回复下方那颗写死的按钮换成小喇叭，并在顶栏挂自动朗读开关。
 *
 * 设计原则（和语音输入保持一致）：
 *   - 只改「我们自己插进去的东西」，不碰宿主 React 节点结构；
 *   - MutationObserver 用 rAF 合并 + 状态幂等，绝不形成写 DOM 的死循环；
 *   - 合成走本扩展的 /plan-speech + /speak-chunk，边合成边播，首段先出声；
 *   - 只自动朗读「当前会话里刚刚生成的那一条」，切换会话立刻停；
 *   - 全程 try/catch：本脚本出错绝不让宿主白屏。
 */
(() => {
  "use strict";

  if (window.__hanaVoiceReaderLite) return;
  window.__hanaVoiceReaderLite = true;

  const BASE = "/api/apps/voice-reader/routes";
  const TITLES = new Set(["朗读", "朗读这条回复", "Read aloud"]);
  const MARK = "data-voice-reader-lite";
  const AUTO_MARK = "data-voice-reader-lite-auto";
  /* 合成并发：2 个足够边播边补，再多容易被供应商限流。 */
  const SYNTH_CONCURRENCY = 2;

  const ICON_SPEAKER = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5 6.5 9H3v6h3.5L11 19V5Z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.5 5.5a9 9 0 0 1 0 13"/></svg>`;
  const ICON_STOP = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="7" y="7" width="10" height="10" rx="2"/></svg>`;
  const ICON_AUTO_ON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5 6.5 9H3v6h3.5L11 19V5Z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/></svg>`;
  const ICON_AUTO_OFF = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5 6.5 9H3v6h3.5L11 19V5Z"/><path d="M16 9l5 6"/><path d="M21 9l-5 6"/></svg>`;

  /* ── 后端通信 ── */

  async function api(path, init = {}) {
    const bridge = window.hana;
    if (!bridge?.getServerPort || !bridge?.getServerToken) {
      throw new Error("Hana 桌面桥不可用");
    }
    const [port, token] = await Promise.all([
      bridge.getServerPort(),
      bridge.getServerToken(),
    ]);
    const response = await fetch(`http://127.0.0.1:${port}${BASE}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...(init.headers || {}),
      },
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data?.ok === false) {
      throw new Error(data?.error || `请求失败（HTTP ${response.status}）`);
    }
    return data;
  }

  /* ── 播放：Web Audio 顺序排程，段与段之间不留缝 ── */

  const playback = {
    generation: 0,
    ctx: null,
    sources: [],
    nextAt: 0,
    /*
     * 记「正在朗读哪条消息」而不是按钮引用。
     * Hana 每次重渲染都会用新按钮替换旧的，按引用记会立刻失效，
     * 表现就是播放中图标被还原成小喇叭、点它又重新开始读。
     */
    messageId: "",
    endTimer: 0,
  };

  function audioContext() {
    if (!playback.ctx) {
      const Ctor = window.AudioContext || window.webkitAudioContext;
      if (!Ctor) throw new Error("当前环境不支持音频播放");
      playback.ctx = new Ctor();
    }
    if (playback.ctx.state === "suspended") void playback.ctx.resume().catch(() => {});
    return playback.ctx;
  }

  function stopPlayback() {
    playback.generation += 1;
    clearTimeout(playback.endTimer);
    playback.endTimer = 0;
    for (const source of playback.sources) {
      try {
        source.stop();
      } catch {
        /* 已经播完的 source 再 stop 会抛错，忽略 */
      }
    }
    playback.sources = [];
    playback.nextAt = 0;
    if (playback.ctx) {
      const ctx = playback.ctx;
      playback.ctx = null;
      void ctx.close().catch(() => {});
    }
    playback.messageId = "";
    /* 让扫描把这一条的按钮恢复成小喇叭（按钮可能已被宿主换成新节点）。 */
    try {
      scan(document);
    } catch {
      /* 恢复图标失败不影响停止播放 */
    }
  }

  function decodeAudio(ctx, base64) {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return new Promise((resolve, reject) => {
      ctx.decodeAudioData(bytes.buffer, resolve, reject);
    });
  }

  function scheduleBuffer(buffer, generation, gapMs = 0) {
    if (generation !== playback.generation) return;
    const ctx = audioContext();
    const gap = Math.max(0, Number(gapMs) || 0) / 1000;
    const at = Math.max(ctx.currentTime + 0.04, playback.nextAt || 0) + gap;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    source.start(at);
    playback.sources.push(source);
    playback.nextAt = at + buffer.duration;
    watchEnd(generation);
  }

  /**
   * 播放收尾：所有已排程的音频播完就把按钮复位。
   * 用定时器而不是最后一个 source 的 onended，是因为中途可能还在补段。
   */
  function watchEnd(generation) {
    clearTimeout(playback.endTimer);
    const tick = () => {
      if (generation !== playback.generation) return;
      const ctx = playback.ctx;
      if (!ctx) return;
      if (ctx.currentTime + 0.15 < playback.nextAt) {
        playback.endTimer = setTimeout(tick, 200);
        return;
      }
      playback.messageId = "";
      playback.sources = [];
      playback.nextAt = 0;
      try {
        scan(document);
      } catch {
        /* 恢复图标失败不影响播放收尾 */
      }
    };
    playback.endTimer = setTimeout(tick, 200);
  }

  /**
   * 边合成边播：先拿分段计划，第一段回来就出声，
   * 后面的段在播放的同时继续合成，按顺序无缝接上。
   */
  async function speak(text, button) {
    stopPlayback();
    const generation = playback.generation;
    playback.messageId = messageNodeOf(button)?.getAttribute("data-message-id") || "";
    setButtonIcon(button, true);

    try {
      const plan = await api("/plan-speech", {
        method: "POST",
        body: JSON.stringify({ text }),
      });
      if (generation !== playback.generation) return;

      const chunks = (plan?.chunks || []).filter((chunk) => String(chunk?.text || "").trim());
      if (!chunks.length) throw new Error("没有可朗读的正文");

      const ctx = audioContext();
      const buffers = new Array(chunks.length).fill(null);
      const failed = new Array(chunks.length).fill(false);
      let nextToSynth = 0;
      let nextToPlay = 0;
      let active = 0;
      let lastError = null;
      let failedChunks = 0;
      let playedChunks = 0;

      const flush = () => {
        while (nextToPlay < chunks.length) {
          if (buffers[nextToPlay]) {
            scheduleBuffer(buffers[nextToPlay], generation, chunks[nextToPlay]?.pauseAfterMs);
            buffers[nextToPlay] = null;
            playedChunks += 1;
            nextToPlay += 1;
            continue;
          }
          if (failed[nextToPlay]) {
            failedChunks += 1;
            nextToPlay += 1;
            continue;
          }
          return;
        }
      };

      let finish;
      const done = new Promise((resolve) => {
        finish = resolve;
      });

      const pump = () => {
        if (generation !== playback.generation) return finish();
        while (active < SYNTH_CONCURRENCY && nextToSynth < chunks.length) {
          const index = nextToSynth;
          nextToSynth += 1;
          active += 1;
          api("/speak-chunk", {
            method: "POST",
            body: JSON.stringify({ chunk: chunks[index] }),
          })
            .then(async (data) => {
              if (generation !== playback.generation) return;
              const audio = String(data?.audio || "");
              if (!audio) throw new Error("这一段没有返回音频");
              buffers[index] = await decodeAudio(ctx, audio);
            })
            .catch((error) => {
              lastError = error;
              failed[index] = true;
            })
            .finally(() => {
              active -= 1;
              if (generation !== playback.generation) return finish();
              flush();
              if (nextToSynth >= chunks.length && active === 0) finish();
              else pump();
            });
        }
      };

      pump();
      await done;
      flush();

      if (nextToPlay === 0) {
        throw lastError || new Error("没有合成出可播放的音频");
      }
      /* 中途丢段必须让用户知道，否则听起来就是「少读了」。 */
      if (failedChunks > 0 && playedChunks > 0) {
        toast(`有 ${failedChunks} 段没合成成功，可能少读了一部分`);
      }
      if (generation === playback.generation) watchEnd(generation);
    } catch (error) {
      if (generation !== playback.generation) return;
      stopPlayback();
      toast(`朗读失败：${error?.message || error}`);
    }
  }

  /* ── 消息按钮：换图标 + 接管点击 ── */

  function setButtonIcon(button, speaking) {
    if (!button) return;
    const next = speaking ? "1" : "0";
    if (button.getAttribute(MARK) === next) return;
    button.setAttribute(MARK, next);
    button.innerHTML = speaking ? ICON_STOP : ICON_SPEAKER;
    const label = speaking ? "停止朗读" : "朗读";
    if (button.getAttribute("title") !== label) button.setAttribute("title", label);
    if (button.getAttribute("aria-label") !== label) button.setAttribute("aria-label", label);
  }

  /** 消息正文：优先取正文块，顺手把 MOOD / 操作行剔掉。 */
  function textOf(node) {
    if (!node) return "";
    const clone = node.cloneNode(true);
    const drop = [
      '[class*="moodWrapper"]',
      '[class*="moodSummary"]',
      '[class*="moodBlock"]',
      '[class*="messageFooterActions"]',
      '[data-message-actions]',
      "button",
      "svg",
      "style",
      "script",
    ];
    for (const selector of drop) {
      for (const element of clone.querySelectorAll(selector)) element.remove();
    }
    return (clone.innerText || clone.textContent || "")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function messageNodeOf(button) {
    return button.closest("[data-message-id]");
  }

  function messageText(button) {
    const message = messageNodeOf(button);
    if (!message) return "";
    /*
     * assistantReading 就是正文块本身，天然不含 MOOD 与操作行。
     * 一条回复可能被宿主拆成多个正文块（流式、工具调用前后各一段），
     * 只取第一个会漏读后面所有内容，所以全部拼接。
     */
    const bodies = [...message.querySelectorAll('[class*="assistantReading"]')];
    const parts = bodies
      .map((body) => (body.innerText || body.textContent || "").trim())
      .filter(Boolean);
    if (parts.length) return parts.join("\n");
    return textOf(message);
  }

  function readButtonOf(node) {
    if (!node) return null;
    for (const button of node.querySelectorAll("button[title]")) {
      if (TITLES.has((button.getAttribute("title") || "").trim())) return button;
      if (button.getAttribute(MARK) === "1") return button;
    }
    return null;
  }

  function patchReadButton(button) {
    const title = (button.getAttribute("title") || "").trim();
    const marked = button.getAttribute(MARK) === "1";
    if (!TITLES.has(title) && !marked) return;
    /*
     * 播放状态由「这条消息是否正在朗读」决定，不看按钮自己有没有标记。
     * 宿主重渲染会换掉按钮节点，标记会丢，但 messageId 还在。
     */
    const messageId = messageNodeOf(button)?.getAttribute("data-message-id") || "";
    const speaking = Boolean(messageId) && messageId === playback.messageId;
    /* 只换图标，不动宿主的结构与事件。 */
    setButtonIcon(button, speaking);
  }

  function onCaptureClick(event) {
    const button = event.target instanceof Element ? event.target.closest("button[title]") : null;
    if (!button) return;
    const messageId = messageNodeOf(button)?.getAttribute("data-message-id") || "";
    const speaking = Boolean(messageId) && messageId === playback.messageId;
    if (speaking) {
      event.preventDefault();
      event.stopImmediatePropagation();
      stopPlayback();
      return;
    }
    const title = (button.getAttribute("title") || "").trim();
    if (!TITLES.has(title) && !button.hasAttribute(MARK)) return;
    const text = messageText(button);
    if (!text) return;
    /*
     * 接管点击：宿主的 messageAction 依赖会话里的 sourceEntryId，
     * 老会话常常取不到正文，所以这里自己取文本、自己合成、自己播放。
     */
    event.preventDefault();
    event.stopImmediatePropagation();
    void speak(text, button);
  }

  /* ── 顶栏自动朗读开关 ── */

  let autoSpeakOn = true;
  let autoSpeakReady = false;

  const AUTO_STYLE_ID = "hana-voice-reader-lite-style";

  function ensureStyle() {
    if (document.getElementById(AUTO_STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = AUTO_STYLE_ID;
    style.textContent = `
      [${AUTO_MARK}] {
        display: inline-flex; align-items: center; justify-content: center;
        width: 28px; height: 28px; padding: 0; margin: 0;
        border: 0; border-radius: 8px; background: transparent;
        color: var(--text-muted, inherit); cursor: pointer;
        -webkit-app-region: no-drag;
        transition: background 120ms ease, color 120ms ease;
      }
      [${AUTO_MARK}]:hover { background: var(--overlay-subtle, rgba(0,0,0,.06)); color: var(--text, inherit); }
      [${AUTO_MARK}][data-state="off"] { color: var(--text-faint, rgba(0,0,0,.35)); }
      [${AUTO_MARK}] svg { width: 17px; height: 17px; }
    `;
    document.head.appendChild(style);
  }

  function updateAutoButton(button) {
    if (!button) return;
    const state = autoSpeakOn ? "on" : "off";
    if (button.getAttribute("data-state") !== state) {
      button.innerHTML = autoSpeakOn ? ICON_AUTO_ON : ICON_AUTO_OFF;
      button.setAttribute("data-state", state);
    }
    const label = autoSpeakOn ? "关闭自动朗读" : "开启自动朗读";
    if (button.getAttribute("title") !== label) button.setAttribute("title", label);
    if (button.getAttribute("aria-label") !== label) button.setAttribute("aria-label", label);
  }

  async function loadAutoSpeak() {
    try {
      const status = await api("/status");
      if (typeof status?.autoSpeak === "boolean") autoSpeakOn = status.autoSpeak;
    } catch {
      /* 读不到就保持默认 */
    }
    autoSpeakReady = true;
    updateAutoButton(document.querySelector(`[${AUTO_MARK}]`));
  }

  function ensureAutoButton() {
    const island = document.querySelector('[data-titlebar-action-island="right"]');
    const header = document.querySelector("header[data-window-titlebar]");
    const trailing = header?.lastElementChild;
    const host = island || (trailing instanceof Element ? trailing : null);
    if (!host) return;
    ensureStyle();
    let button = document.querySelector(`[${AUTO_MARK}]`);
    if (button && button.parentElement !== host) {
      button.remove();
      button = null;
    }
    if (!button) {
      button = document.createElement("button");
      button.type = "button";
      button.setAttribute(AUTO_MARK, "1");
      button.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        autoSpeakOn = !autoSpeakOn;
        updateAutoButton(button);
        api("/auto-speak", {
          method: "POST",
          body: JSON.stringify({ enabled: autoSpeakOn }),
        }).catch(() => {
          autoSpeakOn = !autoSpeakOn;
          updateAutoButton(button);
        });
      });
      if (island) island.insertBefore(button, island.firstChild);
      else host.appendChild(button);
    }
    updateAutoButton(button);
    if (!autoSpeakReady) void loadAutoSpeak();
  }

  /* ── 自动朗读：只认当前会话里刚生成的那一条 ── */

  let currentSession = "";
  /** 已知消息 id：切换会话时把历史全部记下来，避免开新会话就读旧回复。 */
  let knownMessages = new Set();
  let pendingCandidate = "";
  let pendingText = "";
  let pendingTimer = 0;
  let lastSpokenId = "";
  /**
   * 这一轮是否由用户刚发出的消息触发。
   *
   * 用户说「切换会话不要读历史」——所以只有「用户新消息出现 → 随后出现的新回复」
   * 才自动朗读。仅靠「新消息 id」判断会误读历史，因为加载会话时历史也是新出现的。
   */
  let turnActive = false;

  /**
   * 当前会话路径。
   *
   * 宿主会同时保留多个会话面板（普通会话、休闲会话、卡片会话），
   * 隐藏的那些也带着 data-session-path，直接取第一个会认错会话，
   * 表现就是「切了会话却读了另一条」。所以只认可见且最靠后的那个。
   */
  function sessionPathNow() {
    const roots = [
      ...document.querySelectorAll("[data-chat-selection-root][data-session-path]"),
    ];
    let visible = "";
    let fallback = "";
    for (const root of roots) {
      const path = root.getAttribute("data-session-path") || "";
      if (!path) continue;
      fallback = path;
      if (root.closest('[data-active="false"]')) continue;
      if (root.getClientRects().length === 0) continue;
      visible = path;
    }
    /* 宿主切换瞬间可能还没有可见面板，退到最后一个有路径的根节点。 */
    return visible || fallback;
  }

  function allMessages() {
    const roots = [
      ...document.querySelectorAll("[data-chat-selection-root][data-session-path]"),
    ].filter(
      (root) =>
        (root.getAttribute("data-session-path") || "") === currentSession &&
        !root.closest('[data-active="false"]'),
    );
    const scope = roots.length ? roots : [document];
    return scope.flatMap((node) => [...node.querySelectorAll("[data-message-id]")]);
  }

  /** 切换会话：停掉正在播的，把历史消息全部标成已读。 */
  function syncSession() {
    const next = sessionPathNow();
    if (next === currentSession) return;
    currentSession = next;
    stopPlayback();
    clearTimeout(pendingTimer);
    pendingTimer = 0;
    pendingCandidate = "";
    pendingText = "";
    lastSpokenId = "";
    turnActive = false;
    knownMessages = new Set(
      allMessages()
        .map((node) => node.getAttribute("data-message-id") || "")
        .filter(Boolean),
    );
  }

  function latestAssistant() {
    const nodes = allMessages().filter(
      (node) => readButtonOf(node) && !isUserNode(node),
    );
    return nodes[nodes.length - 1] || null;
  }

  /**
   * 用户消息节点。
   *
   * 宿主给用户消息组加 `_messageGroupUser_<hash>` 类名；纯文本气泡还有
   * `data-user-bubble`，但带附件或编辑态时没有，所以类名更可靠。
   */
  function isUserNode(node) {
    if (!node) return false;
    if (node.querySelector("[data-user-bubble]")) return true;
    return /(?:^|\s)_messageGroupUser_/.test(node.getAttribute("class") || "");
  }

  /**
   * 这一轮是否由用户刚发出的消息触发。
   *
   * 判定：最后一条消息是「用户消息」→ 这一轮开始；之后出现助手回复 → 朗读。
   * 加载历史时最后一条通常是助手回复，所以切会话不会读历史。
   */
  function watchUserTurn() {
    const messages = allMessages();
    const last = messages[messages.length - 1];
    if (!last) return;
    const id = last.getAttribute("data-message-id") || "";
    if (isUserNode(last)) {
      if (id) knownMessages.add(id);
      turnActive = true;
    }
  }

  function considerAutoRead() {
    if (!autoSpeakOn || !currentSession) return;
    if (!turnActive) return;
    const node = latestAssistant();
    if (!node) return;
    const id = node.getAttribute("data-message-id") || "";
    if (!id || id === lastSpokenId || knownMessages.has(id)) return;
    const button = readButtonOf(node);
    if (!button) return;
    const text = messageText(button);
    if (!text) return;
    /*
     * 正文还在流式追加时文本会变，此时只重新计时、不朗读。
     * 不能用 streamTailChunk 标记判断：宿主写完也不会移除它。
     */
    if (pendingCandidate === id && pendingText === text) return;

    /*
     * 正文可能还在流式追加，等它稳定一下再读；
     * 期间如果又冒出新回复，定时器会被换成新的候选。
     */
    pendingCandidate = id;
    pendingText = text;
    clearTimeout(pendingTimer);
    pendingTimer = setTimeout(() => {
      pendingTimer = 0;
      if (!autoSpeakOn) return;
      const current = latestAssistant();
      const currentId = current?.getAttribute("data-message-id") || "";
      if (currentId !== id) return;
      const target = readButtonOf(current);
      if (!target) return;
      const settled = messageText(target);
      if (!settled) return;
      if (settled !== text) {
        /* 还没稳定，交给下一轮 tick 重新计时。 */
        pendingCandidate = "";
        return;
      }
      knownMessages.add(id);
      lastSpokenId = id;
      pendingCandidate = "";
      pendingText = "";
      turnActive = false;
      /* speak 内部会先 stopPlayback：新回复直接顶掉没听完的旧回复。 */
      void speak(settled, target);
    }, 900);
  }

  /* ── 启动 ── */

  function toast(text) {
    try {
      window.dispatchEvent(
        new CustomEvent("hana-inline-notice", { detail: { text, type: "warn" } }),
      );
    } catch {
      console.warn(`[voice-reader] ${text}`);
    }
  }

  function scan(root) {
    const scope = root instanceof Element ? root : document;
    if (scope.matches?.("button[title]")) patchReadButton(scope);
    for (const button of scope.querySelectorAll?.("button[title]") ?? []) {
      patchReadButton(button);
    }
  }

  let scheduled = false;
  function schedule() {
    if (scheduled) return;
    scheduled = true;
    const run = () => {
      scheduled = false;
      try {
        ensureAutoButton();
        syncSession();
        watchUserTurn();
        scan(document);
        considerAutoRead();
      } catch (error) {
        console.warn("[voice-reader] tick failed", error);
      }
    };
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(run);
    else setTimeout(run, 16);
  }

  function start() {
    ensureStyle();
    window.addEventListener("click", onCaptureClick, true);
    syncSession();
    schedule();
    const observer = new MutationObserver(() => schedule());
    observer.observe(document.body || document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["title", "data-session-path"],
    });
    window.addEventListener("focus", () => schedule());
    setInterval(() => schedule(), 2000);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start, { once: true });
  } else {
    start();
  }
})();
