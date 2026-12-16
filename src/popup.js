import {
  CATEGORY_LABELS,
  SCORE_LEVEL_LABELS,
  getActiveProviderConfig,
  mergeSettings,
  resolveEndpointUrl,
} from "./shared.js";
import { shouldShieldEvaluation } from "./decisionClient.js";

const els = {
  enabledToggle: document.getElementById("enabledToggle"),
  headerSubtitle: document.getElementById("headerSubtitle"),
  statScanned: document.getElementById("statScanned"),
  statBlocked: document.getElementById("statBlocked"),
  statTokens: document.getElementById("statTokens"),
  rescanBtn: document.getElementById("rescanBtn"),
  errorBanner: document.getElementById("errorBanner"),
  tabBtns: document.querySelectorAll(".tab-btn"),
  tabPanels: document.querySelectorAll(".tab-panel"),

  // Tab 1: Rules & settings
  summaryBadge: document.getElementById("summaryBadge"),
  summaryModelText: document.getElementById("summaryModelText"),
  gotoApiTabBtn: document.getElementById("gotoApiTabBtn"),
  thresholdRange: document.getElementById("thresholdRange"),
  thresholdVal: document.getElementById("thresholdVal"),
  presetBtns: document.querySelectorAll(".preset-btn"),
  displayModeBtns: document.querySelectorAll("#displayModeGroup .seg-btn"),
  catCheckboxes: document.querySelectorAll("#categoriesGrid input[type='checkbox']"),
  customFocusInput: document.getElementById("customFocusInput"),
  showDebugBadges: document.getElementById("showDebugBadges"),
  skipUpOwner: document.getElementById("skipUpOwner"),
  includeCategoryCheck: document.getElementById("includeCategoryCheck"),
  blockPureMention: document.getElementById("blockPureMention"),
  blockOnSafetyFilter: document.getElementById("blockOnSafetyFilter"),
  whitelistCount: document.getElementById("whitelistCount"),
  whitelistChips: document.getElementById("whitelistChips"),
  clearCacheBtn: document.getElementById("clearCacheBtn"),

  // Tab 2: API & model
  providerBtns: document.querySelectorAll("#providerGroup .seg-btn"),
  aistudioConfigBox: document.getElementById("aistudioConfigBox"),
  aistudioModelSelect: document.getElementById("aistudioModelSelect"),
  customConfigBox: document.getElementById("customConfigBox"),
  apiKeyInput: document.getElementById("apiKeyInput"),
  toggleKeyBtn: document.getElementById("toggleKeyBtn"),
  customProtocolBtns: document.querySelectorAll("#customProtocolGroup .seg-btn"),
  customEndpointInput: document.getElementById("customEndpointInput"),
  resolvedEndpointPreview: document.getElementById("resolvedEndpointPreview"),
  customModelInput: document.getElementById("customModelInput"),
  customApiKeyInput: document.getElementById("customApiKeyInput"),
  toggleCustomKeyBtn: document.getElementById("toggleCustomKeyBtn"),
  customAuthSelect: document.getElementById("customAuthSelect"),
  customTempInput: document.getElementById("customTempInput"),
  testConnBtn: document.getElementById("testConnBtn"),
  connTestResult: document.getElementById("connTestResult"),

  // Tab 3: Sandbox
  sampleBtns: document.querySelectorAll(".sample-btn"),
  testTitleInput: document.getElementById("testTitleInput"),
  testCommentInput: document.getElementById("testCommentInput"),
  runTestBtn: document.getElementById("runTestBtn"),
  testResultBox: document.getElementById("testResultBox"),

  lifetimeStat: document.getElementById("lifetimeStat"),
  saveStatus: document.getElementById("saveStatus"),
};

let currentSettings = mergeSettings({});
let saveTimer = null;

function switchTab(tabName) {
  els.tabBtns.forEach((b) => b.classList.toggle("active", b.dataset.tab === tabName));
  els.tabPanels.forEach((p) => p.classList.toggle("active", p.id === `tab-${tabName}`));
}

function showSavedIndicator(text = "已自动保存") {
  els.saveStatus.textContent = text;
}

async function saveSettings(immediate = false) {
  showSavedIndicator("保存中...");
  if (saveTimer) clearTimeout(saveTimer);
  const doSave = async () => {
    await chrome.storage.local.set({ settings: currentSettings });
    showSavedIndicator("已保存");
  };
  if (immediate) {
    await doSave();
  } else {
    saveTimer = setTimeout(doSave, 220);
  }
}

function renderProviderState() {
  const cfg = getActiveProviderConfig(currentSettings);
  const isCustom = cfg.provider === "custom";

  els.providerBtns.forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.provider === cfg.provider);
  });
  els.aistudioConfigBox.classList.toggle("hidden", isCustom);
  els.customConfigBox.classList.toggle("hidden", !isCustom);

  els.customProtocolBtns.forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.protocol === currentSettings.customProtocol);
  });

  const resolvedUrl = resolveEndpointUrl(
    currentSettings.customEndpoint,
    currentSettings.customProtocol
  );
  els.resolvedEndpointPreview.textContent = resolvedUrl
    ? `实际请求地址：${resolvedUrl}`
    : "实际请求地址：请填写基础地址或完整端点";

  if (isCustom) {
    const protoLabel = cfg.protocol === "decisions" ? "Decisions" : "OpenAI 兼容";
    els.summaryBadge.textContent = `自定义 · ${protoLabel}`;
    els.summaryModelText.textContent = cfg.model || "未填写模型";
    els.headerSubtitle.innerHTML = `自定义 (${protoLabel}) · <code>${escapeHtml(
      cfg.model || "未设模型"
    )}</code>`;
  } else {
    els.summaryBadge.textContent = "AI Studio";
    els.summaryModelText.textContent = cfg.model;
    els.headerSubtitle.innerHTML = `AI Studio · <code>${escapeHtml(cfg.model)}</code>`;
  }
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function renderSettings() {
  els.enabledToggle.checked = Boolean(currentSettings.enabled);
  els.aistudioModelSelect.value = currentSettings.aistudioModel || "gemini-decision-2";
  els.apiKeyInput.value = currentSettings.apiKey || "";
  els.customEndpointInput.value = currentSettings.customEndpoint || "";
  els.customModelInput.value = currentSettings.customModel || "";
  els.customApiKeyInput.value = currentSettings.customApiKey || "";
  els.customAuthSelect.value = currentSettings.customAuthType || "bearer";
  els.customTempInput.value = String(
    typeof currentSettings.customTemperature === "number" ? currentSettings.customTemperature : 0.1
  );

  els.thresholdRange.value = String(currentSettings.threshold);
  els.thresholdVal.textContent = Number(currentSettings.threshold).toFixed(2);

  els.presetBtns.forEach((btn) => {
    const val = Number(btn.dataset.val);
    btn.classList.toggle("active", Math.abs(val - currentSettings.threshold) < 0.03);
  });

  els.displayModeBtns.forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.mode === currentSettings.displayMode);
  });

  els.catCheckboxes.forEach((cb) => {
    const cat = cb.dataset.cat;
    cb.checked = currentSettings.blockedCategories[cat] !== false;
  });

  els.customFocusInput.value = currentSettings.customFocus || "";
  els.showDebugBadges.checked = Boolean(currentSettings.showDebugBadges);
  els.skipUpOwner.checked = Boolean(currentSettings.skipUpOwner);
  els.includeCategoryCheck.checked = currentSettings.includeCategoryCheck !== false;
  els.blockPureMention.checked = currentSettings.blockPureMention !== false;
  els.blockOnSafetyFilter.checked = currentSettings.blockOnSafetyFilter !== false;

  renderProviderState();
  renderWhitelist();
}

function renderWhitelist() {
  const list = currentSettings.whitelistUsers || [];
  els.whitelistCount.textContent = String(list.length);
  els.whitelistChips.innerHTML = "";
  if (!list.length) {
    const empty = document.createElement("span");
    empty.style.color = "#94a3b8";
    empty.style.fontSize = "11px";
    empty.textContent = "暂无（可在折叠栏点击「放行此用户」添加）";
    els.whitelistChips.appendChild(empty);
    return;
  }

  for (const name of list) {
    const chip = document.createElement("span");
    chip.className = "wl-chip";
    chip.textContent = `@${name} `;
    const rmBtn = document.createElement("button");
    rmBtn.type = "button";
    rmBtn.textContent = "×";
    rmBtn.title = "移除";
    rmBtn.addEventListener("click", () => {
      currentSettings.whitelistUsers = currentSettings.whitelistUsers.filter((u) => u !== name);
      renderWhitelist();
      saveSettings(true);
    });
    chip.appendChild(rmBtn);
    els.whitelistChips.appendChild(chip);
  }
}

async function refreshStats() {
  const cfg = getActiveProviderConfig(currentSettings);
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab && tab.id !== undefined) {
    chrome.runtime.sendMessage({ type: "GET_TAB_STATS", tabId: tab.id }, (resp) => {
      if (resp && resp.ok && resp.stats) {
        els.statScanned.textContent = String(resp.stats.scanned || 0);
        els.statBlocked.textContent = String(resp.stats.blocked || 0);
        els.statTokens.textContent = String(resp.stats.inputTokens || 0);
        if (resp.stats.lastError) {
          els.errorBanner.textContent = `接口提示：${resp.stats.lastError}`;
          els.errorBanner.classList.remove("hidden");
        } else if (!cfg.ready) {
          els.errorBanner.textContent = `${cfg.missingMessage}，请前往「接口与模型」页签配置。`;
          els.errorBanner.classList.remove("hidden");
        } else {
          els.errorBanner.classList.add("hidden");
        }
      }
    });
  }

  const stored = await chrome.storage.local.get(["lifetimeUsage"]);
  const u = stored.lifetimeUsage || { commentsScanned: 0, inputTokens: 0 };
  els.lifetimeStat.textContent = `累计扫描 ${u.commentsScanned || 0} 条 · ${u.inputTokens || 0} tokens`;
}

function renderTestResult(data, targetEl = els.testResultBox) {
  targetEl.classList.remove("hidden");
  targetEl.innerHTML = "";

  if (!data.ok) {
    const errDiv = document.createElement("div");
    errDiv.style.color = "#dc2626";
    errDiv.textContent = `评测失败：${data.error}`;
    targetEl.appendChild(errDiv);
    if (data.providerCfg?.endpoint) {
      const ep = document.createElement("div");
      ep.className = "meta-line";
      ep.textContent = `请求地址：${data.providerCfg.endpoint} · 模型：${data.providerCfg.model}`;
      targetEl.appendChild(ep);
    }
    return;
  }

  const r = data.result;
  const blocked = shouldShieldEvaluation(r, currentSettings);
  const catLabel = CATEGORY_LABELS[r.category] || r.category;

  const topRow = document.createElement("div");
  topRow.className = "verdict-row";
  const left = document.createElement("span");
  left.textContent = `争议评分 ${r.score.toFixed(2)} / 3.00 · ${catLabel}`;
  const badge = document.createElement("span");
  badge.className = `verdict-badge ${blocked ? "blocked" : "pass"}`;
  badge.textContent = blocked ? "当前阈值：屏蔽" : "当前阈值：放行";
  topRow.appendChild(left);
  topRow.appendChild(badge);
  targetEl.appendChild(topRow);

  if (r.scoreProbabilities) {
    ["0", "1", "2", "3"].forEach((lvl) => {
      const p = r.scoreProbabilities[lvl] || 0;
      const row = document.createElement("div");
      row.className = "prob-row";

      const lbl = document.createElement("span");
      lbl.textContent = SCORE_LEVEL_LABELS[Number(lvl)].slice(0, 6);
      lbl.title = SCORE_LEVEL_LABELS[Number(lvl)];

      const bg = document.createElement("div");
      bg.className = "prob-bar-bg";
      const fill = document.createElement("div");
      fill.className = "prob-bar-fill";
      fill.style.width = `${Math.round(p * 100)}%`;
      bg.appendChild(fill);

      const pct = document.createElement("span");
      pct.style.textAlign = "right";
      pct.textContent = `${Math.round(p * 100)}%`;

      row.appendChild(lbl);
      row.appendChild(bg);
      row.appendChild(pct);
      targetEl.appendChild(row);
    });
  }

  const meta = document.createElement("div");
  meta.className = "meta-line";
  const inTok = r.usage?.total_input_tokens ?? "-";
  const outTok = r.usage?.total_output_tokens ?? 0;
  const modelTag = data.providerCfg?.model ? `${data.providerCfg.model} · ` : "";
  meta.textContent = `${modelTag}耗时 ${data.latencyMs}ms · 置信度 ${Math.round(
    (r.scoreConfidence || 0) * 100
  )}% · 输入 ${inTok} / 输出 ${outTok} tokens`;
  targetEl.appendChild(meta);
}

function bindEvents() {
  els.tabBtns.forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  els.gotoApiTabBtn.addEventListener("click", () => switchTab("api"));

  els.enabledToggle.addEventListener("change", () => {
    currentSettings.enabled = els.enabledToggle.checked;
    saveSettings(true);
  });

  // Tab 2: Provider & custom endpoint
  els.providerBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      currentSettings.apiProvider = btn.dataset.provider;
      renderProviderState();
      saveSettings(true);
      refreshStats();
    });
  });

  els.customProtocolBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      currentSettings.customProtocol = btn.dataset.protocol;
      // Switch default auth header sensibly if user hasn't customized endpoint yet
      currentSettings.customAuthType =
        currentSettings.customProtocol === "decisions" ? "goog" : "bearer";
      els.customAuthSelect.value = currentSettings.customAuthType;
      renderProviderState();
      saveSettings(true);
    });
  });

  els.aistudioModelSelect.addEventListener("change", () => {
    currentSettings.aistudioModel = els.aistudioModelSelect.value;
    renderProviderState();
    saveSettings(true);
  });

  els.apiKeyInput.addEventListener("input", () => {
    currentSettings.apiKey = els.apiKeyInput.value.trim();
    saveSettings(false);
  });

  els.toggleKeyBtn.addEventListener("click", () => {
    const isPwd = els.apiKeyInput.type === "password";
    els.apiKeyInput.type = isPwd ? "text" : "password";
    els.toggleKeyBtn.textContent = isPwd ? "隐藏" : "显示";
  });

  els.customEndpointInput.addEventListener("input", () => {
    currentSettings.customEndpoint = els.customEndpointInput.value.trim();
    renderProviderState();
    saveSettings(false);
  });

  els.customModelInput.addEventListener("input", () => {
    currentSettings.customModel = els.customModelInput.value.trim();
    renderProviderState();
    saveSettings(false);
  });

  els.customApiKeyInput.addEventListener("input", () => {
    currentSettings.customApiKey = els.customApiKeyInput.value.trim();
    saveSettings(false);
  });

  els.toggleCustomKeyBtn.addEventListener("click", () => {
    const isPwd = els.customApiKeyInput.type === "password";
    els.customApiKeyInput.type = isPwd ? "text" : "password";
    els.toggleCustomKeyBtn.textContent = isPwd ? "隐藏" : "显示";
  });

  els.customAuthSelect.addEventListener("change", () => {
    currentSettings.customAuthType = els.customAuthSelect.value;
    saveSettings(true);
  });

  els.customTempInput.addEventListener("input", () => {
    const v = Number(els.customTempInput.value);
    if (!Number.isNaN(v)) {
      currentSettings.customTemperature = Math.max(0, Math.min(2, v));
      saveSettings(false);
    }
  });

  els.testConnBtn.addEventListener("click", () => {
    els.testConnBtn.disabled = true;
    els.testConnBtn.textContent = "正在测试连通性...";
    saveSettings(true).then(() => {
      chrome.runtime.sendMessage(
        {
          type: "TEST_SINGLE_COMMENT",
          settingsOverride: currentSettings,
          title: "测试视频标题",
          text: "也就只有孝子才看得下去这种洗地视频了，真搞笑[doge]",
        },
        (resp) => {
          els.testConnBtn.disabled = false;
          els.testConnBtn.textContent = "测试当前接口连通性";
          renderTestResult(resp || { ok: false, error: "无响应" }, els.connTestResult);
        }
      );
    });
  });

  // Tab 1: Threshold & Rules
  els.thresholdRange.addEventListener("input", () => {
    currentSettings.threshold = Number(els.thresholdRange.value);
    els.thresholdVal.textContent = currentSettings.threshold.toFixed(2);
    els.presetBtns.forEach((btn) => {
      btn.classList.toggle(
        "active",
        Math.abs(Number(btn.dataset.val) - currentSettings.threshold) < 0.03
      );
    });
    saveSettings(false);
  });

  els.presetBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      currentSettings.threshold = Number(btn.dataset.val);
      renderSettings();
      saveSettings(true);
    });
  });

  els.displayModeBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      currentSettings.displayMode = btn.dataset.mode;
      renderSettings();
      saveSettings(true);
    });
  });

  els.catCheckboxes.forEach((cb) => {
    cb.addEventListener("change", () => {
      currentSettings.blockedCategories[cb.dataset.cat] = cb.checked;
      saveSettings(true);
    });
  });

  els.customFocusInput.addEventListener("input", () => {
    currentSettings.customFocus = els.customFocusInput.value;
    saveSettings(false);
  });

  els.showDebugBadges.addEventListener("change", () => {
    currentSettings.showDebugBadges = els.showDebugBadges.checked;
    saveSettings(true);
  });

  els.skipUpOwner.addEventListener("change", () => {
    currentSettings.skipUpOwner = els.skipUpOwner.checked;
    saveSettings(true);
  });

  els.includeCategoryCheck.addEventListener("change", () => {
    currentSettings.includeCategoryCheck = els.includeCategoryCheck.checked;
    saveSettings(true);
  });

  els.blockPureMention.addEventListener("change", () => {
    currentSettings.blockPureMention = els.blockPureMention.checked;
    saveSettings(true);
  });

  els.blockOnSafetyFilter.addEventListener("change", () => {
    currentSettings.blockOnSafetyFilter = els.blockOnSafetyFilter.checked;
    saveSettings(true);
  });

  els.clearCacheBtn.addEventListener("click", () => {
    chrome.runtime.sendMessage({ type: "CLEAR_CACHE" }, () => {
      showSavedIndicator("缓存已清空");
    });
  });

  els.rescanBtn.addEventListener("click", async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab && tab.id !== undefined) {
      chrome.tabs.sendMessage(tab.id, { type: "RESCAN_PAGE" }, () => {
        setTimeout(refreshStats, 500);
      });
    }
  });

  // Tab 3: Sandbox
  els.sampleBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      els.testCommentInput.value = btn.dataset.text || "";
    });
  });

  els.runTestBtn.addEventListener("click", () => {
    const text = els.testCommentInput.value.trim();
    if (!text) return;
    const cfg = getActiveProviderConfig(currentSettings);
    els.runTestBtn.disabled = true;
    els.runTestBtn.textContent = `正在调用 ${cfg.model || "模型"}...`;
    chrome.runtime.sendMessage(
      {
        type: "TEST_SINGLE_COMMENT",
        settingsOverride: currentSettings,
        title: els.testTitleInput.value.trim(),
        text,
      },
      (resp) => {
        els.runTestBtn.disabled = false;
        els.runTestBtn.textContent = "调用当前模型评测";
        renderTestResult(resp || { ok: false, error: "无响应" }, els.testResultBox);
      }
    );
  });
}

async function init() {
  const res = await chrome.storage.local.get(["settings"]);
  currentSettings = mergeSettings(res.settings);
  renderSettings();
  bindEvents();
  refreshStats();
  setInterval(refreshStats, 1500);
}

init();
