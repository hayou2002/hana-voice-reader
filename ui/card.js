import { hana } from "./assets/sdk.js";

const ROUTE = "/api/apps/voice-reader/routes";
const $ = (id) => document.getElementById(id);

const state = {
  config: null,
  meta: null,
  status: null,
  cache: null,
  patches: null,
  diag: [],
  editingId: "",
  draft: null,
  formStep: "preset",
  activeTab: "voices",
  busy: false,
  testAudio: null,
  testUrl: "",
  voiceOptions: [],
  modelOptions: [],
};

function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined && text !== null) element.textContent = text;
  return element;
}

function setText(id, text) {
  const element = $(id);
  if (element) element.textContent = text;
}

function setBanner(text, tone = "") {
  const element = $("banner");
  if (!element) return;
  element.hidden = !text;
  element.textContent = text || "";
  element.classList.remove("ok", "bad", "warn");
  if (tone) element.classList.add(tone);
}

function setBusy(button, busy, label = "") {
  if (!button) return;
  if (busy) {
    if (!button.dataset.idleLabel) button.dataset.idleLabel = button.textContent;
    button.textContent = label || "处理中…";
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
  } else {
    button.textContent = button.dataset.idleLabel || button.textContent;
    button.disabled = false;
    button.removeAttribute("aria-busy");
  }
}

async function api(path, init = {}) {
  const options = {
    ...init,
    headers: {
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(init.headers || {}),
    },
  };
  let response;
  try {
    response = typeof hana?.api?.fetch === "function"
      ? await hana.api.fetch(path, options)
      : await fetch(`${ROUTE}${path}`, { credentials: "same-origin", ...options });
  } catch (error) {
    throw new Error(error?.message || "无法连接到语音朗读服务");
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data?.ok === false) {
    throw new Error(data?.error || data?.message || `请求失败（HTTP ${response.status}）`);
  }
  return data;
}

const get = (path) => api(path);
const post = (path, body = {}) => api(path, { method: "POST", body: JSON.stringify(body) });
const put = (path, body = {}) => api(path, { method: "PUT", body: JSON.stringify(body) });

function protocolOf(serviceId) {
  return (state.meta?.protocols || []).find((item) => item.id === serviceId) || null;
}

function schemeOf(id) {
  return (state.config?.schemes || []).find((item) => item.id === id) || null;
}

function activeScheme() {
  return schemeOf(state.config?.activeSchemeId) || (state.config?.schemes || [])[0] || null;
}

function builtinPresets() {
  return Array.isArray(state.meta?.presets) ? state.meta.presets : [];
}

function customPresets() {
  return Array.isArray(state.config?.speech?.customPresets)
    ? state.config.speech.customPresets
    : [];
}

function presetOverrides() {
  const value = state.config?.speech?.presetOverrides;
  return value && typeof value === "object" ? value : {};
}

function mergePreset(base, override) {
  if (!base) return null;
  if (!override) return base;
  return {
    ...base,
    ...override,
    strategy: { ...(base.strategy || {}), ...(override.strategy || {}) },
    emotion: { ...(base.emotion || {}), ...(override.emotion || {}) },
    persona: { ...(base.persona || {}), ...(override.persona || {}) },
  };
}

function builtinPresetBase(id) {
  return builtinPresets().find((item) => item.id === id) || null;
}

function presetOf(id) {
  const base = builtinPresetBase(id);
  if (base) return mergePreset(base, presetOverrides()[id]);
  return customPresets().find((item) => item.id === id) || null;
}

function activePreset() {
  return presetOf(state.config?.speech?.presetId || "");
}

let deleteArmTimer = null;
let schemeArmTimer = null;
let cacheArmTimer = null;

function presetInstructionText(preset) {
  const text = String(preset?.instruction || "");
  return text.replaceAll("{pace}", "语速自然");
}

function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

function displayDate(value) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

function notify(text, tone = "") {
  setBanner(text, tone);
  if (text) {
    window.clearTimeout(notify.timer);
    notify.timer = window.setTimeout(() => setBanner(""), 4200);
  }
}

function renderHeader() {
  const current = activeScheme();
  const status = state.status || {};
  const dot = $("statusDot");
  if (dot) {
    dot.dataset.tone = current && current.enabled !== false ? "ok" : "bad";
  }
  if (current) {
    setText("summary", `${current.name || "语音方案"} · ${current.model || "未设模型"}`);
    setText("activeName", current.name || "语音方案");
    const protocol = protocolOf(current.serviceId);
    setText(
      "activeDetail",
      [protocol?.label || current.serviceId, current.voice || "默认音色"].filter(Boolean).join(" · "),
    );
  } else {
    setText("summary", "还没有语音方案");
    setText("activeName", "尚未选择方案");
    setText("activeDetail", "添加一个 TTS 方案后即可朗读");
  }
  const auto = state.config?.autoSpeak !== false;
  for (const id of ["autoSpeak", "autoSpeakInline"]) {
    const input = $(id);
    if (input) input.checked = auto;
  }
  const stop = $("stopOnSwitch");
  if (stop) stop.checked = state.config?.stopOnSessionSwitch !== false;
}

function renderSchemeList() {
  const list = $("schemeList");
  if (!list) return;
  list.replaceChildren();
  const schemes = state.config?.schemes || [];
  $("schemeEmpty").hidden = schemes.length > 0;
  for (const scheme of schemes) {
    const protocol = protocolOf(scheme.serviceId);
    const row = node("li", `profile-row${scheme.id === state.config.activeSchemeId ? " is-active" : ""}${scheme.enabled === false ? " is-disabled" : ""}`);
    const top = node("div", "profile-top");
    const current = node("button", "profile-current");
    current.type = "button";
    current.title = scheme.id === state.config.activeSchemeId ? "当前方案" : "设为当前";
    current.setAttribute("aria-label", current.title);
    current.innerHTML = scheme.id === state.config.activeSchemeId
      ? '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m5 12 4 4L19 6"/></svg>'
      : '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="7"/></svg>';
    current.addEventListener("click", () => setActiveScheme(scheme.id));
    top.append(current);

    const copy = node("div", "profile-copy");
    const title = node("div", "profile-title");
    title.append(node("strong", "profile-name", scheme.name || "未命名方案"));
    title.append(node("span", "profile-tag", protocol?.label || scheme.serviceId || "未知协议"));
    copy.append(title);
    copy.append(node("span", "profile-model", `${scheme.model || "未设模型"}${scheme.voice ? ` · ${scheme.voice}` : ""}`));
    top.append(copy);

    const actions = node("div", "profile-actions");
    const toggleLabel = node("label", "switch");
    const toggle = document.createElement("input");
    toggle.type = "checkbox";
    toggle.checked = scheme.enabled !== false;
    toggle.setAttribute("role", "switch");
    toggle.setAttribute("aria-label", `启用 ${scheme.name || "方案"}`);
    toggle.addEventListener("change", () => toggleScheme(scheme.id, toggle.checked));
    const track = node("span", "switch-track");
    track.append(node("span", "switch-thumb"));
    toggleLabel.append(toggle, track);
    const edit = node("button", "button ghost small", "编辑");
    edit.type = "button";
    edit.addEventListener("click", () => openEditor(scheme));
    actions.append(toggleLabel, edit);
    top.append(actions);

    const bottom = node("div", "profile-bottom");
    bottom.append(node("span", `profile-state ${scheme.hasApiKey || scheme.hostProviderId ? "ok" : "warn"}`, scheme.hostProviderId ? "复用 Hana 凭证" : scheme.hasApiKey ? "已保存密钥" : "未配置密钥"));
    if (scheme.id === state.config.activeSchemeId) bottom.append(node("span", "profile-state ok", "当前"));
    row.append(top, bottom);
    list.append(row);
  }
}

function renderSpeechSettings() {
  const config = state.config || {};
  const strategy = config.speech?.strategy || {};
  const emotion = config.speech?.emotion || {};
  const persona = config.speech?.persona || {};
  const cache = config.cache || {};
  const values = {
    stopOnSwitch: config.stopOnSessionSwitch !== false,
    globalSpeed: Number(config.speed) || 1,
    maxChunk: Number(config.maxChunkLength) || 100,
    selectionMode: config.selectionMode || "fullText",
    strategyEnabled: strategy.enabled !== false,
    breathReduce: strategy.breathMode !== "off" && strategy.breathMode !== "natural",
    codeMode: strategy.codeMode || "announce",
    technicalMode: strategy.technicalMode || "pronoun",
    numberMode: strategy.numberMode || "smart",
    emphasis: strategy.emphasis || "moderate",
    paragraphPause: Number(strategy.paragraphPauseMs ?? 180),
    sentencePause: Number(strategy.sentencePauseMs ?? 80),
    skipUrls: strategy.skipUrls !== false,
    skipEmoji: strategy.skipEmoji !== false,
    emotionEnabled: emotion.enabled !== false,
    emotionIntensity: Number(emotion.intensity ?? 1),
    emotionScene: emotion.sceneMode || "auto",
    personaMode: persona.mode || "",
    personaCustom: persona.custom || "",
    quirkMode: persona.quirk || "off",
    cacheEnabled: cache.enabled !== false,
    cacheMaxMB: Number(cache.maxMB) || 200,
    cacheMaxAge: Number(cache.maxAgeDays) || 7,
  };
  for (const [id, value] of Object.entries(values)) {
    const element = $(id);
    if (!element) continue;
    if (element.type === "checkbox") element.checked = Boolean(value);
    else element.value = value;
  }
  setText("globalSpeedValue", `${Number(values.globalSpeed).toFixed(2)}×`);
  setText("emotionIntensityValue", String(values.emotionIntensity));
}

function renderPresetSection() {
  const chips = $("presetChips");
  const selectWrap = $("customPresetSelect");
  const instruction = $("presetInstruction");
  const badge = $("presetBadge");
  const hint = $("presetHint");
  if (!chips || !selectWrap) return;

  const active = activePreset();
  const activeId = state.config?.speech?.presetId || "";
  chips.replaceChildren();
  for (const preset of builtinPresets()) {
    const button = node("button", `preset-chip${preset.id === activeId ? " is-active" : ""}`, preset.name);
    button.type = "button";
    button.title = preset.description || preset.name;
    button.addEventListener("click", () => applyPreset(preset.id));
    chips.append(button);
  }

  const saved = customPresets();
  const menu = $("customPresetMenu");
  menu.replaceChildren();
  if (!saved.length) {
    menu.append(node("div", "preset-menu-empty", "还没有自定义方案"));
  }
  for (const preset of saved) {
    const item = node("button", "preset-menu-item", preset.name);
    item.type = "button";
    item.dataset.id = preset.id;
    item.title = preset.name;
    item.setAttribute("role", "option");
    item.addEventListener("click", () => {
      setPresetSelection(preset.id);
      closePresetMenu();
    });
    menu.append(item);
  }
  setPresetSelection(saved.some((preset) => preset.id === activeId) ? activeId : "");
  if (instruction) {
    const fallback = String(state.config?.speech?.presetInstruction || "");
    instruction.value = active ? presetInstructionText(active) : fallback;
    instruction.placeholder = "例如：像朋友聊天，语速自然，句间留一点呼吸。";
  }
  const overridden = Boolean(activeId && builtinPresetBase(activeId) && presetOverrides()[activeId]);
  const resetButton = $("resetPresetBtn");
  if (resetButton) resetButton.hidden = !overridden;
  if (badge) {
    badge.textContent = active ? `${active.name}${overridden ? " · 已调整" : ""}` : "自定义";
    badge.className = `badge${active ? " ok" : ""}`;
  }
  if (hint) {
    const speech = state.config?.speech || {};
    const strategy = speech.strategy || {};
    const speed = Number(state.config?.speed) || 1;
    const summary = `${active?.name || "当前设置"} · ${speed.toFixed(2)}× · 句停 ${Number(strategy.sentencePauseMs ?? 0)}ms · 段停 ${Number(strategy.paragraphPauseMs ?? 0)}ms`;
    hint.textContent = active?.description
      ? `${summary}。${active.description}${overridden ? "（已保存本机调整）" : ""}`
      : `${summary}。当前细节还没有保存成方案。`;
  }
}

function closePresetMenu() {
  const menu = $("customPresetMenu");
  const button = $("customPresetSelect");
  if (menu) menu.hidden = true;
  if (button) button.setAttribute("aria-expanded", "false");
}

function disarmDelete() {
  clearTimeout(deleteArmTimer);
  deleteArmTimer = null;
  const button = $("deletePresetBtn");
  if (!button) return;
  button.dataset.armedId = "";
  button.textContent = "删除";
  button.classList.remove("is-armed");
}

function setPresetSelection(id) {
  const button = $("customPresetSelect");
  const label = $("customPresetLabel");
  const menu = $("customPresetMenu");
  const deleteButton = $("deletePresetBtn");
  if (!button) return;
  const saved = customPresets();
  const preset = saved.find((item) => item.id === id) || null;
  button.dataset.value = preset ? preset.id : "";
  if (label) {
    label.textContent = preset?.name || (saved.length ? "已存方案" : "暂无方案");
  }
  button.title = preset?.name || "已保存的朗读方案";
  if (menu) {
    for (const item of menu.querySelectorAll(".preset-menu-item")) {
      item.classList.toggle("is-selected", item.dataset.id === preset?.id);
    }
  }
  if (deleteButton) {
    deleteButton.hidden = saved.length === 0;
    deleteButton.disabled = !preset;
  }
  disarmDelete();
}

function renderCache() {
  const stats = state.cache?.stats || state.cache || {};
  setText("cacheFiles", String(stats.files ?? stats.count ?? 0));
  setText("cacheSize", formatBytes(stats.bytes ?? stats.size ?? 0));
  setText("cacheOldest", displayDate(stats.oldest ?? stats.oldestAt));
  setText("cacheNewest", displayDate(stats.newest ?? stats.newestAt));
  const cache = state.config?.cache || {};
  const maxMB = $("cacheMaxMB");
  const maxAge = $("cacheMaxAge");
  if (maxMB) maxMB.value = Number(cache.maxMB) || 200;
  if (maxAge) maxAge.value = Number(cache.maxAgeDays) || 7;
}

function renderDiag() {
  const pre = $("diagLog");
  const empty = $("diagEmpty");
  if (!pre) return;
  const events = Array.isArray(state.diag) ? state.diag : [];
  pre.hidden = events.length === 0;
  if (empty) empty.hidden = events.length !== 0;
  pre.textContent = events
    .slice(-80)
    .map((item) => {
      if (typeof item === "string") return item;
      return `${item.at || item.time || ""} ${item.event || item.type || ""} ${item.detail ? JSON.stringify(item.detail) : ""}`.trim();
    })
    .join("\n");
}

const PATCH_TONE = {
  installed: ["已安装", "ok"],
  absent: ["未安装", "warn"],
  partial: ["部分安装", "warn"],
  restricted: ["无法核验", "warn"],
  unavailable: ["不可用", "bad"],
};

function renderPatches() {
  const status = state.patches?.icon || state.patches?.patches?.icon || null;
  const iconState = $("entryIconState");
  const iconBadge = $("entryIconBadge");
  const hint = $("entryHint");
  const apply = $("entryApplyBtn");
  const restore = $("entryRestoreBtn");
  if (!status) {
    if (iconState) iconState.textContent = "还没读到补丁状态。";
    if (iconBadge) {
      iconBadge.textContent = "未知";
      iconBadge.className = "badge";
    }
    return;
  }
  const [label, tone] = PATCH_TONE[status.state] || PATCH_TONE.absent;
  if (iconBadge) {
    iconBadge.textContent = label;
    iconBadge.className = `badge ${tone}`;
  }
  if (iconState) iconState.textContent = status.message || label;
  if (hint) {
    hint.textContent =
      status.available === false
        ? "补丁脚本不完整，重新安装这个 App 可以修复。"
        : status.state === "restricted"
          ? "Hana 的 App 进程读不到渲染器目录，安装/还原会交给子进程执行。"
          : status.installed
            ? "如果回复下方仍然不是喇叭，请重开一次 Hana 窗口。"
            : "点「安装补丁」后重开一次 Hana 窗口，回复下方会出现小喇叭。";
  }
  if (apply) {
    apply.disabled = status.available === false;
    apply.textContent = status.installed ? "重新安装" : "安装补丁";
  }
  if (restore) restore.disabled = status.restorable !== true;
}

async function loadPatches() {
  try {
    const data = await get("/patch-status");
    state.patches = data;
  } catch (error) {
    state.patches = { icon: { state: "restricted", message: error.message } };
  }
  renderPatches();
}

function renderAll() {
  renderHeader();
  renderSchemeList();
  renderPresetSection();
  renderSpeechSettings();
  renderCache();
  renderPatches();
  renderDiag();
}

function switchTab(tab) {
  state.activeTab = tab;
  for (const button of document.querySelectorAll(".tab")) {
    button.setAttribute("aria-selected", String(button.dataset.tab === tab));
  }
  const panels = { voices: "panelVoices", speech: "panelSpeech", stable: "panelStable" };
  for (const [name, id] of Object.entries(panels)) $(id).hidden = name !== tab;
}

function showStep(step) {
  state.formStep = step;
  $("presetStep").hidden = step !== "preset";
  $("fieldStep").hidden = step !== "field";
}

function schemeDraftFromService(service) {
  return {
    id: "",
    serviceId: service.id,
    name: service.label || "语音方案",
    baseUrl: service.defaultBaseUrl || "",
    model: service.defaultModel || "",
    voice: service.defaultVoice || "",
    format: service.formats?.[0] || "mp3",
    speed: "",
    apiKey: "",
    hasApiKey: false,
    language: "",
    emotion: "",
    pitch: "",
    volume: "",
    languageBoost: "",
    instruction: "",
    outputFormat: "",
    hostProviderId: service.hostProviderId || "",
    enabled: true,
  };
}

function openEditor(scheme = null) {
  disarmSchemeDelete();
  state.editingId = scheme?.id || "";
  state.draft = scheme ? { ...scheme } : null;
  state.voiceOptions = [];
  state.modelOptions = [];
  renderVoiceList([]);
  renderModelList([]);
  $("schemeForm").hidden = false;
  $("schemeFormTitle").textContent = scheme ? "编辑语音方案" : "添加语音方案";
  $("presetStep").hidden = Boolean(scheme);
  $("fieldStep").hidden = !scheme;
  $("presetError").hidden = true;
  $("schemeError").hidden = true;
  $("schemeTestResult").hidden = true;
  $("deleteSchemeBtn").hidden = !scheme;
  if (scheme) {
    renderEditor(scheme);
    showStep("field");
  } else {
    renderPresets();
    showStep("preset");
  }
  $("schemeForm").scrollIntoView({ block: "nearest", behavior: "smooth" });
}

function closeEditor() {
  disarmSchemeDelete();
  $("schemeForm").hidden = true;
  state.draft = null;
  state.editingId = "";
  state.voiceOptions = [];
  state.modelOptions = [];
  renderVoiceList([]);
  renderModelList([]);
}

function renderPresets() {
  const groups = new Map();
  for (const service of state.meta?.protocols || []) {
    const key = service.hostProviderId ? "Hana 内置" : "云端协议";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(service);
  }
  const root = $("presetGroups");
  root.replaceChildren();
  for (const [label, services] of groups) {
    const group = node("section", "protocol-group");
    group.append(node("h3", "protocol-group-title", label));
    const grid = node("div", "protocol-grid");
    for (const service of services) {
      const tile = node("button", "protocol-tile");
      tile.type = "button";
      tile.setAttribute("aria-pressed", "false");
      tile.append(node("span", "protocol-tile-name", service.label));
      tile.append(node("span", "protocol-tile-hint", service.defaultModel || service.protocolId || ""));
      tile.addEventListener("click", () => {
        state.draft = schemeDraftFromService(service);
        state.voiceOptions = [];
        state.modelOptions = [];
        renderVoiceList([]);
        renderModelList([]);
        renderEditor(state.draft);
        showStep("field");
      });
      grid.append(tile);
    }
    group.append(grid);
    root.append(group);
  }
}

function renderEditor(scheme) {
  const service = protocolOf(scheme.serviceId) || {};
  const fields = new Set(service.fields || []);
  const isHost = Boolean(scheme.hostProviderId || service.hostProviderId);
  $("pickedName").textContent = service.label || scheme.serviceId || "语音方案";
  $("pickedHint").textContent = service.hint || "配置连接参数后保存。";
  $("schemeName").value = scheme.name || "";
  $("schemeBaseUrl").value = scheme.baseUrl || service.defaultBaseUrl || "";
  $("schemeModel").value = scheme.model || "";
  $("schemeVoice").value = scheme.voice || "";
  $("schemeSpeed").value = scheme.speed === undefined || scheme.speed === null ? "" : scheme.speed;
  $("schemeFollowGlobal").checked = scheme.speed === undefined || scheme.speed === null || scheme.speed === "";
  $("schemeLanguage").value = scheme.language || "";
  $("schemeEmotion").value = scheme.emotion || "";
  $("schemePitch").value = scheme.pitch || "";
  $("schemeVolume").value = scheme.volume || "";
  $("schemeLanguageBoost").value = scheme.languageBoost || "";
  $("schemeOutputFormat").value = scheme.outputFormat || "";
  $("schemeInstruction").value = scheme.instruction || "";
  $("schemeApiKey").value = "";
  $("schemeApiKey").placeholder = isHost ? "可留空，使用 Hana 内置凭证" : scheme.hasApiKey ? "留空沿用已保存密钥" : "sk-…";
  $("schemeKeyState").textContent = isHost ? "Hana 凭证" : scheme.hasApiKey ? "已保存" : "未配置";
  $("schemeKeyState").classList.toggle("ok", Boolean(isHost || scheme.hasApiKey));
  $("schemeKeyHint").textContent = isHost
    ? "这个方案会自动复用 Hana 设置里的豆包供应商凭证。"
    : "密钥只保存在本机，不会写入对话或日志。";
  const formats = service.formats || ["mp3"];
  const format = $("schemeFormat");
  format.replaceChildren(...formats.map((item) => {
    const option = document.createElement("option");
    option.value = item;
    option.textContent = item.toUpperCase();
    return option;
  }));
  format.value = formats.includes(scheme.format) ? scheme.format : formats[0];
  for (const [id, key] of [
    ["emotionField", "emotion"],
    ["pitchField", "pitch"],
    ["volumeField", "volume"],
    ["languageBoostField", "languageBoost"],
    ["outputFormatField", "outputFormat"],
    ["instructionField", "instruction"],
  ]) {
    const element = $(id);
    if (!element) continue;
    const supported = fields.has(key) || (key === "instruction" && service.supportsInstruction);
    element.hidden = !supported;
  }
  $("advancedFields").hidden = !["emotion", "pitch", "volume", "languageBoost", "outputFormat"].some((key) => fields.has(key));
}

function readEditor() {
  const old = state.draft || {};
  const service = protocolOf(old.serviceId) || {};
  const apiKey = $("schemeApiKey").value.trim();
  const follow = $("schemeFollowGlobal").checked;
  return {
    ...old,
    name: $("schemeName").value.trim() || service.label || "语音方案",
    baseUrl: $("schemeBaseUrl").value.trim(),
    model: $("schemeModel").value.trim(),
    voice: $("schemeVoice").value.trim(),
    format: $("schemeFormat").value,
    speed: follow ? undefined : Number($("schemeSpeed").value) || undefined,
    language: $("schemeLanguage").value.trim(),
    emotion: $("schemeEmotion").value.trim(),
    pitch: $("schemePitch").value.trim(),
    volume: $("schemeVolume").value.trim(),
    languageBoost: $("schemeLanguageBoost").value.trim(),
    outputFormat: $("schemeOutputFormat").value.trim(),
    instruction: $("schemeInstruction").value.trim(),
    ...(apiKey ? { apiKey } : {}),
    enabled: old.enabled !== false,
  };
}

function ensureSchemeId(scheme) {
  if (scheme.id) return scheme;
  return {
    ...scheme,
    id: `sch_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
  };
}

async function saveConfig(next, successMessage) {
  const data = await put("/config", { config: next });
  state.config = data.config || next;
  renderAll();
  if (successMessage) notify(successMessage, "ok");
}

async function saveScheme() {
  const button = $("schemeSaveBtn");
  setBusy(button, true, "保存中…");
  try {
    const draft = ensureSchemeId(readEditor());
    const schemes = [...(state.config?.schemes || [])];
    const index = schemes.findIndex((item) => item.id === draft.id);
    if (index >= 0) schemes[index] = draft;
    else schemes.push(draft);
    const next = {
      ...state.config,
      schemes,
      activeSchemeId: state.config.activeSchemeId || draft.id,
    };
    await saveConfig(next, "语音方案已保存");
    closeEditor();
  } catch (error) {
    $("schemeError").hidden = false;
    $("schemeError").textContent = error.message;
  } finally {
    setBusy(button, false);
  }
}

async function setActiveScheme(id) {
  try {
    await saveConfig({ ...state.config, activeSchemeId: id }, "已切换当前语音方案");
  } catch (error) {
    notify(error.message, "bad");
  }
}

async function toggleScheme(id, enabled) {
  try {
    const schemes = (state.config.schemes || []).map((item) => item.id === id ? { ...item, enabled } : item);
    await saveConfig({ ...state.config, schemes }, enabled ? "方案已启用" : "方案已停用");
  } catch (error) {
    notify(error.message, "bad");
  }
}

async function deleteScheme() {
  const scheme = schemeOf(state.editingId);
  if (!scheme) return;
  try {
    const schemes = (state.config.schemes || []).filter((item) => item.id !== scheme.id);
    const next = {
      ...state.config,
      schemes,
      activeSchemeId: state.config.activeSchemeId === scheme.id ? schemes[0]?.id || "" : state.config.activeSchemeId,
    };
    await saveConfig(next, "方案已删除");
    closeEditor();
  } catch (error) {
    notify(error.message, "bad");
  }
}

function disarmSchemeDelete() {
  clearTimeout(schemeArmTimer);
  schemeArmTimer = null;
  const button = $("deleteSchemeBtn");
  if (!button) return;
  button.dataset.armedId = "";
  button.textContent = "删除";
  button.classList.remove("is-armed");
}

function disarmCacheClear() {
  clearTimeout(cacheArmTimer);
  cacheArmTimer = null;
  const button = $("cacheClearBtn");
  if (!button) return;
  button.dataset.armed = "";
  button.textContent = "清空缓存";
  button.classList.remove("is-armed");
}

async function fetchModels() {
  const button = $("fetchModelsBtn");
  setBusy(button, true, "获取中…");
  try {
    const draft = readEditor();
    const data = await post("/models", {
      serviceId: draft.serviceId,
      schemeId: draft.id,
      hostProviderId: draft.hostProviderId,
      baseUrl: draft.baseUrl,
      apiKey: draft.apiKey || "",
    });
    state.modelOptions = Array.isArray(data.models) ? data.models : [];
    renderModelList(state.modelOptions);
    setText("modelStatus", data.error || `已获取 ${state.modelOptions.length} 个模型，点下方列表选择`);
  } catch (error) {
    setText("modelStatus", error.message);
  } finally {
    setBusy(button, false);
  }
}

async function fetchVoices() {
  const button = $("fetchVoicesBtn");
  setBusy(button, true, "获取中…");
  try {
    const draft = readEditor();
    const data = await post("/voices", {
      serviceId: draft.serviceId,
      schemeId: draft.id,
      hostProviderId: draft.hostProviderId,
      baseUrl: draft.baseUrl,
      apiKey: draft.apiKey || "",
      model: draft.model,
    });
    state.voiceOptions = Array.isArray(data.voices) ? data.voices : [];
    renderVoiceList(state.voiceOptions);
    setText("voiceStatus", data.error || `已获取 ${state.voiceOptions.length} 个音色，点下方列表选择`);
  } catch (error) {
    setText("voiceStatus", error.message);
  } finally {
    setBusy(button, false);
  }
}

/**
 * 音色 / 模型列表：全部渲染，靠搜索框过滤。
 *
 * 豆包有 400+ 音色，截断到 80 个用户根本选不到想要的那个；
 * 但一次铺 400 个按钮在窄卡片里也不现实，所以给搜索框，
 * 默认只显示前 60 个，输入关键词时在全部数据里过滤。
 */
const LIST_INITIAL = 60;
const LIST_MAX_RENDER = 400;

function matchesQuery(item, query) {
  if (!query) return true;
  const text = [item.id, item.displayName, item.name, item.language, item.label]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return text.includes(query);
}

function renderOptionList(root, statusId, inputId, items, toOption, onPick) {
  if (!root) return;
  root.replaceChildren();
  const list = Array.isArray(items) ? items : [];
  if (!list.length) {
    root.hidden = true;
    return;
  }
  root.hidden = false;
  const query = ($("voiceSearch")?.value || "").trim().toLowerCase();
  const filtered = list.filter((item) => matchesQuery(toOption(item), query));
  const limit = query ? LIST_MAX_RENDER : LIST_INITIAL;
  const currentValue = $(inputId)?.value || "";
  for (const item of filtered.slice(0, limit)) {
    const option = toOption(item);
    if (!option.id) continue;
    const button = node("button", "voice-option");
    button.type = "button";
    button.title = option.note || option.id;
    button.append(node("span", "voice-option-name", option.label || option.id));
    if (option.note) button.append(node("span", "voice-option-note", option.note));
    button.addEventListener("click", () => {
      $(inputId).value = option.id;
      for (const entry of root.querySelectorAll(".voice-option")) {
        entry.classList.toggle("is-selected", entry === button);
      }
      setText(statusId, `已选择 ${option.label || option.id}`);
      onPick?.(option);
    });
    if (currentValue === option.id) button.classList.add("is-selected");
    root.append(button);
  }
  const hidden = filtered.length - Math.min(filtered.length, limit);
  if (hidden > 0) {
    root.append(
      node("span", "voice-list-more", `还有 ${hidden} 个，输入关键词继续缩小`),
    );
  }
}

function renderVoiceList(voices) {
  state.voiceOptions = Array.isArray(voices) ? voices : [];
  const search = $("voiceSearch");
  if (search) search.hidden = state.voiceOptions.length <= LIST_INITIAL;
  renderOptionList(
    $("voiceList"),
    "voiceStatus",
    "schemeVoice",
    state.voiceOptions,
    (voice) => ({
      id: voice.id,
      label: voice.displayName || voice.id,
      note: voice.language || "",
    }),
  );
}

function renderModelList(models) {
  state.modelOptions = Array.isArray(models) ? models : [];
  const search = $("voiceSearch");
  if (search && state.modelOptions.length > LIST_INITIAL) search.hidden = false;
  renderOptionList(
    $("modelList"),
    "modelStatus",
    "schemeModel",
    state.modelOptions,
    (item) => {
      const id = typeof item === "string" ? item : item?.id;
      return {
        id,
        label: typeof item === "string" ? item : item?.displayName || item?.name || id,
        note: typeof item === "string" ? "" : item?.id && item.id !== item.displayName ? item.id : "",
      };
    },
  );
}

async function playBase64Audio(data) {
  if (!data.audio) throw new Error("没有返回音频");
  if (state.testUrl) URL.revokeObjectURL(state.testUrl);
  const binary = atob(data.audio);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  state.testUrl = URL.createObjectURL(new Blob([bytes], { type: data.mime || "audio/mpeg" }));
  if (state.testAudio) state.testAudio.pause();
  state.testAudio = new Audio(state.testUrl);
  await state.testAudio.play();
}

async function testScheme() {
  const button = $("testSchemeBtn");
  const result = $("schemeTestResult");
  setBusy(button, true, "合成中…");
  result.hidden = true;
  try {
    const draft = ensureSchemeId(readEditor());
    const schemes = [...(state.config?.schemes || [])];
    const index = schemes.findIndex((item) => item.id === draft.id);
    if (index >= 0) schemes[index] = draft;
    else schemes.push(draft);
    await saveConfig({
      ...state.config,
      schemes,
      activeSchemeId: state.config.activeSchemeId || draft.id,
    });
    state.draft = draft;
    state.editingId = draft.id;
    $("deleteSchemeBtn").hidden = false;
    const data = await post("/test", {
      scheme: draft.id,
      text: "你好，这是一段语音朗读测试。",
      voice: draft.voice,
    });
    if (!data.ok) throw new Error(data.error || "合成失败");
    await playBase64Audio(data);
    result.hidden = false;
    result.className = "test-result ok";
    result.textContent = `测试成功 · ${data.chunks || 1} 段 · ${formatBytes(data.bytes)}`;
  } catch (error) {
    result.hidden = false;
    result.className = "test-result bad";
    result.textContent = error.message;
  } finally {
    setBusy(button, false);
  }
}

function renderStatusMessage(message, tone = "") {
  const element = $("speechStatus");
  if (!element) return;
  element.textContent = message;
  element.className = `hint${tone ? ` ${tone}` : ""}`;
}

function readSpeechForm() {
  return {
    speed: Number($("globalSpeed").value) || 1,
    maxChunkLength: Number($("maxChunk").value) || 100,
    selectionMode: $("selectionMode").value,
    strategy: {
      enabled: $("strategyEnabled").checked,
      breathMode: $("breathReduce").checked ? "reduce" : "natural",
      codeMode: $("codeMode").value,
      technicalMode: $("technicalMode").value,
      numberMode: $("numberMode").value,
      emphasis: $("emphasis").value,
      paragraphPauseMs: Number($("paragraphPause").value) || 0,
      sentencePauseMs: Number($("sentencePause").value) || 0,
      skipUrls: $("skipUrls").checked,
      skipEmoji: $("skipEmoji").checked,
      maxChars: state.config?.speech?.strategy?.maxChars || 12000,
    },
    emotion: {
      enabled: $("emotionEnabled").checked,
      intensity: Number($("emotionIntensity").value) || 0,
      sceneMode: $("emotionScene").value,
    },
    persona: {
      mode: $("personaMode").value,
      custom: $("personaCustom").value.trim(),
      quirk: $("quirkMode").value,
    },
    instruction: String($("presetInstruction")?.value || "").trim().slice(0, 400),
  };
}

function presetMatchesConfig(preset, form) {
  if (!preset) return false;
  if (Math.abs(Number(preset.speed ?? 1) - form.speed) > 0.001) return false;
  for (const key of [
    "enabled",
    "breathMode",
    "sentencePauseMs",
    "paragraphPauseMs",
    "emphasis",
    "codeMode",
    "technicalMode",
    "numberMode",
    "skipUrls",
    "skipEmoji",
  ]) {
    if (preset.strategy?.[key] !== form.strategy[key]) return false;
  }
  for (const key of ["enabled", "intensity", "sceneMode"]) {
    if (preset.emotion?.[key] !== form.emotion[key]) return false;
  }
  for (const key of ["mode", "custom", "quirk"]) {
    if (String(preset.persona?.[key] || "") !== String(form.persona[key] || "")) return false;
  }
  return true;
}

async function applyPreset(id) {
  const preset = presetOf(id);
  if (!preset) return;
  const speech = state.config?.speech || {};
  const next = {
    ...state.config,
    speed: Number(preset.speed) || 1,
    speech: {
      ...speech,
      presetId: preset.id,
      presetInstruction: "",
      strategy: { ...(speech.strategy || {}), ...(preset.strategy || {}) },
      emotion: { ...(speech.emotion || {}), ...(preset.emotion || {}) },
      persona: { ...(speech.persona || {}), ...(preset.persona || {}) },
    },
  };
  try {
    await saveConfig(next, `已应用「${preset.name}」`);
  } catch (error) {
    notify(error.message, "bad");
  }
}

async function resetPresetDefaults() {
  const speech = state.config?.speech || {};
  const id = speech.presetId || "";
  const base = builtinPresetBase(id);
  if (!base) return;
  const next = {
    ...state.config,
    speed: Number(base.speed) || 1,
    speech: {
      ...speech,
      presetId: id,
      presetInstruction: "",
      resetPresetId: id,
      strategy: { ...(speech.strategy || {}), ...(base.strategy || {}) },
      emotion: { ...(speech.emotion || {}), ...(base.emotion || {}) },
      persona: { ...(speech.persona || {}), ...(base.persona || {}) },
    },
  };
  try {
    await saveConfig(next, `已恢复「${base.name}」默认`);
  } catch (error) {
    notify(error.message, "bad");
  }
}

async function saveCustomPreset() {
  const name = String($("presetNameInput")?.value || "").trim();
  if (!name) {
    notify("先给方案起个名字", "warn");
    $("presetNameInput")?.focus();
    return;
  }
  const form = readSpeechForm();
  const id = `sp_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  const preset = {
    id,
    name: name.slice(0, 40),
    speed: form.speed,
      instruction: form.instruction,
    strategy: form.strategy,
    emotion: form.emotion,
    persona: form.persona,
  };
  const speech = state.config?.speech || {};
  const next = {
    ...state.config,
    speech: {
      ...speech,
      presetId: id,
      customPresets: [...customPresets(), preset],
    },
  };
  try {
    await saveConfig(next, `已保存方案「${preset.name}」`);
      $("presetSaveRow").hidden = true;
      $("presetNameInput").value = "";
  } catch (error) {
    notify(error.message, "bad");
  }
}

async function deleteCustomPreset(id) {
  const preset = customPresets().find((item) => item.id === id);
  if (!preset) return;
  const speech = state.config?.speech || {};
  const next = {
    ...state.config,
    speech: {
      ...speech,
      customPresets: customPresets().filter((item) => item.id !== id),
      removePresetId: id,
      presetId: speech.presetId === id ? "" : speech.presetId,
    },
  };
  try {
    await saveConfig(next, `已删除方案「${preset.name}」`);
  } catch (error) {
    notify(error.message, "bad");
  }
}

async function saveSpeechSettings() {
  const button = $("saveSpeechBtn");
  setBusy(button, true, "保存中…");
  try {
    const form = readSpeechForm();
    const speech = state.config?.speech || {};
    const activeId = speech.presetId || "";
    const base = activeId ? builtinPresetBase(activeId) : null;
    const custom = activeId ? customPresets().some((item) => item.id === activeId) : false;

    let presetId = activeId;
    let presetInstruction = "";
    let resetPresetId = "";
    let customPresetsNext = customPresets();
    const presetOverridesNext = { ...presetOverrides() };

    if (base) {
      const untouched =
        presetMatchesConfig(base, form) && form.instruction === presetInstructionText(base);
      if (untouched) {
        delete presetOverridesNext[base.id];
        resetPresetId = base.id;
      } else {
        presetOverridesNext[base.id] = {
          speed: form.speed,
          instruction: form.instruction,
          strategy: form.strategy,
          emotion: form.emotion,
          persona: form.persona,
        };
      }
    } else if (custom) {
      customPresetsNext = customPresetsNext.map((preset) =>
        preset.id === activeId
          ? {
              ...preset,
              speed: form.speed,
              instruction: form.instruction,
              strategy: form.strategy,
              emotion: form.emotion,
              persona: form.persona,
            }
          : preset,
      );
    } else {
      presetId = "";
      presetInstruction = form.instruction;
    }

    const next = {
      ...state.config,
      autoSpeak: $("autoSpeakInline").checked,
      stopOnSessionSwitch: $("stopOnSwitch").checked,
      speed: form.speed,
      maxChunkLength: form.maxChunkLength,
      selectionMode: form.selectionMode,
      speech: {
        ...speech,
        presetId,
        presetInstruction,
        presetOverrides: presetOverridesNext,
        customPresets: customPresetsNext,
        resetPresetId,
        strategy: form.strategy,
        emotion: form.emotion,
        persona: form.persona,
      },
      cache: {
        ...(state.config.cache || {}),
        enabled: $("cacheEnabled").checked,
        maxMB: Number($("cacheMaxMB").value) || 200,
        maxAgeDays: Number($("cacheMaxAge").value) || 7,
        maxEntries: state.config.cache?.maxEntries || 2000,
      },
    };
    await saveConfig(next);
    renderStatusMessage(
      base
        ? `已保存「${base.name}」的本机调整`
        : custom
          ? "已更新当前方案"
          : "已保存，下一次朗读生效",
      "ok",
    );
  } catch (error) {
    renderStatusMessage(error.message, "bad");
  } finally {
    setBusy(button, false);
  }
}

async function setAutoSpeak(enabled) {
  for (const id of ["autoSpeak", "autoSpeakInline"]) {
    const input = $(id);
    if (input) input.checked = enabled;
  }
  try {
    await saveConfig({ ...state.config, autoSpeak: enabled });
  } catch (error) {
    notify(error.message, "bad");
  }
}

async function loadCache() {
  try {
    const data = await get("/cache-stats");
    state.cache = data.stats ? data : { stats: data };
    renderCache();
  } catch (error) {
    notify(error.message, "bad");
  }
}

async function loadDiag() {
  try {
    const data = await get("/diag");
    state.diag = Array.isArray(data.events)
      ? data.events
      : Array.isArray(data.log)
        ? data.log
        : Array.isArray(data.lines)
          ? data.lines
          : [];
    renderDiag();
  } catch {
    state.diag = [];
    renderDiag();
  }
}

async function loadAll() {
  const refresh = $("refreshBtn");
  refresh.disabled = true;
  refresh.setAttribute("aria-busy", "true");
  try {
    const [config, status, cache] = await Promise.all([get("/config"), get("/status"), get("/cache-stats")]);
    state.config = config.config;
    state.meta = config.meta;
    state.status = status;
    state.cache = cache.stats ? cache : { stats: cache };
    renderAll();
    setBanner("");
  } catch (error) {
    setBanner(error.message, "bad");
    if (!state.config) setText("summary", "读取失败");
  } finally {
    refresh.disabled = false;
    refresh.removeAttribute("aria-busy");
  }
}

async function previewActive() {
  const button = $("testBtn");
  setBusy(button, true, "合成中…");
  try {
    const scheme = activeScheme();
    if (!scheme) throw new Error("先添加一个语音方案");
    const data = await post("/test", {
      scheme: scheme.id,
      text: "你好，我是语音朗读。这样听起来还自然吗？",
    });
    if (!data.ok) throw new Error(data.error || "试听失败");
    await playBase64Audio(data);
    notify("试听已开始", "ok");
  } catch (error) {
    notify(error.message, "bad");
  } finally {
    setBusy(button, false);
  }
}

function bindEvents() {
  for (const button of document.querySelectorAll(".tab")) {
    button.addEventListener("click", () => switchTab(button.dataset.tab));
  }
  $("refreshBtn").addEventListener("click", loadAll);
  $("testBtn").addEventListener("click", previewActive);
  $("stopBtn").addEventListener("click", async () => {
    try {
      if (state.testAudio) {
        state.testAudio.pause();
        state.testAudio.currentTime = 0;
      }
      await post("/stop");
      notify("已停止朗读");
    } catch (error) {
      notify(error.message, "bad");
    }
  });
  $("addSchemeBtn").addEventListener("click", () => openEditor(null));
  $("schemeFormClose").addEventListener("click", closeEditor);
  $("changePresetBtn").addEventListener("click", () => showStep("preset"));
  $("schemeSaveBtn").addEventListener("click", saveScheme);
  $("deleteSchemeBtn").addEventListener("click", () => {
    const button = $("deleteSchemeBtn");
    const id = state.editingId || "";
    if (!id) return;
    if (button.dataset.armedId !== id) {
      disarmSchemeDelete();
      button.dataset.armedId = id;
      button.textContent = "确认删除";
      button.classList.add("is-armed");
      schemeArmTimer = setTimeout(disarmSchemeDelete, 8000);
      return;
    }
    disarmSchemeDelete();
    deleteScheme();
  });
  $("testSchemeBtn").addEventListener("click", testScheme);
  $("fetchModelsBtn").addEventListener("click", fetchModels);
  $("fetchVoicesBtn").addEventListener("click", fetchVoices);
  $("voiceSearch")?.addEventListener("input", () => {
    renderVoiceList(state.voiceOptions || []);
    renderModelList(state.modelOptions || []);
  });
  $("schemeFollowGlobal").addEventListener("change", () => {
    $("schemeSpeed").disabled = $("schemeFollowGlobal").checked;
  });
  $("autoSpeak").addEventListener("change", () => setAutoSpeak($("autoSpeak").checked));
  $("autoSpeakInline").addEventListener("change", () => setAutoSpeak($("autoSpeakInline").checked));
  $("globalSpeed").addEventListener("input", () => {
    setText("globalSpeedValue", `${Number($("globalSpeed").value).toFixed(2)}×`);
  });
  $("customPresetSelect").addEventListener("click", () => {
    const menu = $("customPresetMenu");
    const open = menu.hidden;
    menu.hidden = !open;
    $("customPresetSelect").setAttribute("aria-expanded", String(open));
  });
  $("applyPresetBtn").addEventListener("click", () => {
    const id = $("customPresetSelect").dataset.value || "";
    if (!id) {
      notify("先选择一个已保存方案", "warn");
      return;
    }
    applyPreset(id);
  });
  $("resetPresetBtn").addEventListener("click", resetPresetDefaults);
  $("savePresetBtn").addEventListener("click", () => {
    closePresetMenu();
    const row = $("presetSaveRow");
    row.hidden = false;
    $("presetNameInput").focus();
  });
  $("presetNameConfirm").addEventListener("click", saveCustomPreset);
  $("presetNameCancel").addEventListener("click", () => {
    $("presetSaveRow").hidden = true;
    $("presetNameInput").value = "";
  });
  $("presetNameInput").addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      saveCustomPreset();
    } else if (event.key === "Escape") {
      $("presetSaveRow").hidden = true;
    }
  });
  $("deletePresetBtn").addEventListener("click", () => {
    const id = $("customPresetSelect").dataset.value || "";
    if (!id) return;
    const button = $("deletePresetBtn");
    if (button.dataset.armedId !== id) {
      disarmDelete();
      button.dataset.armedId = id;
      button.textContent = "确认删除";
      button.classList.add("is-armed");
      deleteArmTimer = setTimeout(disarmDelete, 8000);
      return;
    }
    disarmDelete();
    deleteCustomPreset(id);
  });
  document.addEventListener("click", (event) => {
    if (!event.target.closest(".preset-select-wrap")) closePresetMenu();
  });
  $("emotionIntensity").addEventListener("input", () => {
    setText("emotionIntensityValue", $("emotionIntensity").value);
  });
  $("saveSpeechBtn").addEventListener("click", saveSpeechSettings);
  $("cachePruneBtn").addEventListener("click", async () => {
    try {
      const data = await post("/cache-prune", {
        maxMB: Number($("cacheMaxMB").value) || 200,
        maxAgeDays: Number($("cacheMaxAge").value) || 7,
      });
      state.cache = data.stats ? data : { stats: data };
      renderCache();
        const removed = Number(data.removed) || 0;
        const files = Number(data.files) || 0;
        const bytes = Number(data.bytes) || 0;
        setText(
          "cacheStatus",
          removed
            ? `已按上限清理：删除 ${removed} 个 / ${formatBytes(bytes)}，现有 ${files} 个`
            : `未超上限，无需删除；现有 ${files} 个，共 ${formatBytes(state.cache?.stats?.bytes || 0)}`,
        );
    } catch (error) {
      setText("cacheStatus", error.message);
    }
  });
  $("cacheClearBtn").addEventListener("click", async () => {
    const button = $("cacheClearBtn");
    if (button.dataset.armed !== "yes") {
      button.dataset.armed = "yes";
      button.textContent = "确认清空";
      button.classList.add("is-armed");
      cacheArmTimer = setTimeout(disarmCacheClear, 8000);
      return;
    }
    disarmCacheClear();
    try {
      const data = await post("/cache-clear");
      state.cache = data.stats ? data : { stats: data };
      renderCache();
      setText("cacheStatus", "缓存已清空");
    } catch (error) {
      setText("cacheStatus", error.message);
    }
  });
  $("diagRefreshBtn").addEventListener("click", loadDiag);
  $("entryApplyBtn").addEventListener("click", () => runPatch("apply"));
  $("entryRestoreBtn").addEventListener("click", () => runPatch("restore"));
  $("entryRefreshBtn").addEventListener("click", loadPatches);
}

async function runPatch(action) {
  const button = action === "apply" ? $("entryApplyBtn") : $("entryRestoreBtn");
  const path = action === "apply" ? "/patch-apply" : "/patch-restore";
  setBusy(button, true, action === "apply" ? "安装中…" : "还原中…");
  try {
    const data = await post(path, { kind: "icon" });
    if (data?.status) state.patches = { ...(state.patches || {}), icon: data.status };
    renderPatches();
    notify(data?.message || (action === "apply" ? "补丁已安装" : "补丁已还原"), "ok");
  } catch (error) {
    notify(error.message, "bad");
    await loadPatches();
  } finally {
    setBusy(button, false);
  }
}

function setupScrollIndicator() {
  const indicator = document.createElement("div");
  indicator.className = "scroll-indicator";
  document.body.append(indicator);
  let hideTimer = null;

  function activeScroller() {
    const card = document.querySelector(".card-scroll");
    if (card) {
      const overflow = getComputedStyle(card).overflowY;
      if (overflow !== "visible" && card.scrollHeight > card.clientHeight + 1) return card;
    }
    return document.scrollingElement;
  }

  function update(show) {
    const scroller = activeScroller();
    if (!scroller) return;
    const isRoot = scroller === document.scrollingElement;
    const clientHeight = isRoot ? window.innerHeight : scroller.clientHeight;
    const scrollHeight = scroller.scrollHeight;
    if (scrollHeight <= clientHeight + 1) {
      indicator.classList.remove("is-visible");
      return;
    }
    const rect = isRoot ? { top: 0, right: window.innerWidth } : scroller.getBoundingClientRect();
    const thumbHeight = Math.max(
      36,
      Math.min(clientHeight - 24, (clientHeight * clientHeight) / scrollHeight),
    );
    const travel = Math.max(0, clientHeight - thumbHeight - 12);
    const maxScroll = Math.max(1, scrollHeight - clientHeight);
    const progress = Math.min(1, Math.max(0, scroller.scrollTop / maxScroll));
    indicator.style.height = `${thumbHeight}px`;
    indicator.style.top = `${rect.top + 6 + progress * travel}px`;
    indicator.style.right = `${Math.max(3, window.innerWidth - rect.right + 4)}px`;
    if (show) {
      indicator.classList.add("is-visible");
      clearTimeout(hideTimer);
      hideTimer = setTimeout(() => indicator.classList.remove("is-visible"), 2000);
    }
  }

  let frame = 0;
  const onScroll = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      update(true);
    });
  };
  window.addEventListener("scroll", onScroll, { passive: true });
  const card = document.querySelector(".card-scroll");
  if (card) card.addEventListener("scroll", onScroll, { passive: true });
  window.addEventListener("resize", () => update(false), { passive: true });
  if (typeof ResizeObserver === "function") {
    const observer = new ResizeObserver(() => update(false));
    observer.observe(document.body);
    if (card) observer.observe(card);
  }
  update(false);
}

async function boot() {
  setupScrollIndicator();
  if (typeof hana?.ready === "function") {
    try {
      await hana.ready();
    } catch {
      /* 宿主没有 ready 钩子时继续用 API 探测 */
    }
  }
  bindEvents();
  switchTab("voices");
  await loadAll();
  await loadPatches();
  await loadDiag();
}

boot().catch((error) => {
  setBanner(error.message || String(error), "bad");
});
