(() => {
  if (window.__BILI_DECISION_SHIELD_LOADED__) return;
  window.__BILI_DECISION_SHIELD_LOADED__ = true;

  const CATEGORY_LABELS = {
    normal: "正常讨论",
    provocation: "引战挑衅",
    insult: "人身攻击",
    group_conflict: "群体对立",
    spam_spoiler: "广告/剧透",
    other: "其他争议",
    safety_blocked: "触发安全过滤",
    mention_spam: "纯@/刷屏@",
  };

  const DEFAULT_SETTINGS = {
    settingsVersion: 2,
    enabled: true,
    apiProvider: "aistudio",
    aistudioModel: "gemini-decision-2",
    apiKey: "",
    customProtocol: "openai",
    customEndpoint: "",
    customApiKey: "",
    customModel: "",
    customAuthType: "bearer",
    customTemperature: 0.1,
    threshold: 1.5,
    minConfidence: 0.4,
    displayMode: "collapse",
    showDebugBadges: false,
    includeCategoryCheck: true,
    batchSize: 25,
    maxCommentLength: 320,
    skipUpOwner: true,
    blockOnSafetyFilter: true,
    blockPureMention: true,
    blockedCategories: {
      provocation: true,
      insult: true,
      group_conflict: true,
      spam_spoiler: false,
      other: true,
    },
    customFocus: "",
    whitelistUsers: [],
  };

  let settings = { ...DEFAULT_SETTINGS };
  let currentUrl = location.href;

  // Map<Element, { text, textHash, cacheKey, threadId, role, mainText, author, parentText, isUpOwner, evaluation, revealed, pending }>
  const trackedElements = new Map();
  // Map<cacheKey, evaluation> local page-level cache for instant re-apply when DOM nodes recycle
  const pageEvaluationCache = new Map();
  const observedRoots = new WeakSet();
  const domThreadIds = new WeakMap();
  let domThreadSeq = 0;

  function getFallbackThreadId(el) {
    if (!el) return `t_anon_${++domThreadSeq}`;
    if (!domThreadIds.has(el)) {
      domThreadIds.set(el, `t_dom_${++domThreadSeq}`);
    }
    return domThreadIds.get(el);
  }

  let scanTimer = null;
  let flushTimer = null;
  let isFlushing = false;
  let lastError = "";

  function mergeSettings(raw = {}) {
    const merged = {
      ...DEFAULT_SETTINGS,
      ...raw,
      blockedCategories: {
        ...DEFAULT_SETTINGS.blockedCategories,
        ...(raw.blockedCategories || {}),
      },
      whitelistUsers: Array.isArray(raw.whitelistUsers) ? raw.whitelistUsers : [],
    };
    if ((raw.settingsVersion || 1) < 2) {
      merged.settingsVersion = 2;
      merged.batchSize = DEFAULT_SETTINGS.batchSize;
      merged.maxCommentLength = DEFAULT_SETTINGS.maxCommentLength;
    }
    return merged;
  }

  function hashText(str) {
    let hash = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
      hash ^= str.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16).padStart(8, "0");
  }

  function shouldShieldEvaluation(evaluation) {
    if (!evaluation) return false;
    if (evaluation.localRule && evaluation.category === "mention_spam") {
      return settings.blockPureMention !== false;
    }
    if (evaluation.safetyBlocked) {
      return settings.blockOnSafetyFilter !== false;
    }

    const threshold = typeof settings.threshold === "number" ? settings.threshold : 1.5;
    const minConf = typeof settings.minConfidence === "number" ? settings.minConfidence : 0.4;

    if (evaluation.score < threshold) return false;
    if (evaluation.scoreConfidence < minConf && evaluation.score < threshold + 0.5) return false;

    const cats = settings.blockedCategories || {};
    if (
      evaluation.category &&
      evaluation.category !== "normal" &&
      Object.prototype.hasOwnProperty.call(cats, evaluation.category) &&
      cats[evaluation.category] === false &&
      evaluation.score < 2.5
    ) {
      return false;
    }

    return true;
  }

  function extractRichText(node, mentionsOut = null) {
    if (!node) return "";
    if (node.nodeType === Node.TEXT_NODE) {
      return node.nodeValue || "";
    }
    if (node.nodeType !== Node.ELEMENT_NODE && node.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) {
      return "";
    }
    if (node.nodeType === Node.ELEMENT_NODE) {
      const tag = node.tagName;
      if (tag === "STYLE" || tag === "SCRIPT") return "";
      if (tag === "IMG") {
        return node.getAttribute("alt") || "";
      }
      if (tag === "BR") {
        return " ";
      }
      if (
        node.classList &&
        (node.classList.contains("gd-shield-banner") ||
          node.classList.contains("gd-debug-pill"))
      ) {
        return "";
      }
      if (mentionsOut && tag === "A") {
        const aText = cleanText(node.textContent);
        if (aText.startsWith("@") && aText.length > 1) {
          mentionsOut.push(aText);
        }
      }
    }

    let out = "";
    if (node.shadowRoot) {
      out += extractRichText(node.shadowRoot, mentionsOut);
    }
    const children = node.childNodes;
    for (let i = 0; i < children.length; i++) {
      out += extractRichText(children[i], mentionsOut);
    }
    return out;
  }

  function isPureOrMultiMentionComment(text, { role = "main", domMentions = [] } = {}) {
    let working = String(text || "").trim();
    if (!working) return false;

    const mentionsList = Array.isArray(domMentions) ? [...domMentions] : [];

    if (role === "reply") {
      const replyPrefixMatch = working.match(/^回复\s*(@[^\s:：]+)\s*[:：]\s*/);
      if (replyPrefixMatch) {
        const repliedHandle = replyPrefixMatch[1];
        working = working.slice(replyPrefixMatch[0].length).trim();
        if (mentionsList.length > 0 && mentionsList[0] === repliedHandle) {
          mentionsList.shift();
        }
      }
    }

    let mentionCount = 0;
    for (const m of mentionsList) {
      const cleanM = String(m || "").trim();
      if (!cleanM.startsWith("@") || cleanM.length < 2) continue;
      const idx = working.indexOf(cleanM);
      if (idx !== -1) {
        working = working.slice(0, idx) + " " + working.slice(idx + cleanM.length);
        mentionCount++;
      }
    }

    const mentionRegex = /(^|[\s,，.。!！?？;；、])@([^\s@:：,，.。!！?？\[\]()（）]+)/g;
    working = working.replace(mentionRegex, (_full, sep) => {
      mentionCount++;
      return sep || " ";
    });

    if (mentionCount >= 2) return true;
    if (mentionCount === 0) return false;

    const stripped = working
      .replace(/\[[^\[\]\s]{1,16}\]/g, "")
      .replace(/[\p{Extended_Pictographic}\p{Emoji_Presentation}\uFE0F\u200D]/gu, "")
      .replace(/[\s\p{P}\p{S}]/gu, "");

    return stripped.length === 0;
  }

  function isTrivialSafeComment(text) {
    // Pure timestamps (e.g. "03:25"), pure numbers, or pure punctuation
    if (/^[\s\d:：.,!?。，！？~～\-_\/\\()（）【】\[\]]+$/.test(text)) {
      return true;
    }
    // Pure harmless praise/reaction emoji tokens
    if (/^(\[(?:赞|支持|打call|点赞|星星眼|喜欢|OK|保佑|鼓掌|比心|大笑|微笑|笑哭|脱单doge)\]\s*)+$/i.test(text)) {
      return true;
    }
    return false;
  }

  function cleanText(raw) {
    return String(raw || "").replace(/\s+/g, " ").trim();
  }

  function queryDeep(root, selector) {
    if (!root) return null;
    const direct = root.querySelector ? root.querySelector(selector) : null;
    if (direct) return direct;
    const all = root.querySelectorAll ? root.querySelectorAll("*") : [];
    for (let i = 0; i < all.length; i++) {
      if (all[i].shadowRoot) {
        const found = queryDeep(all[i].shadowRoot, selector);
        if (found) return found;
      }
    }
    return null;
  }

  function extractModernCommentInfo(host) {
    const sr = host.shadowRoot;
    if (!sr) return null;

    const richText =
      queryDeep(sr, "bili-rich-text") ||
      queryDeep(sr, "#content") ||
      queryDeep(sr, ".reply-content");
    const domMentions = [];
    const text = cleanText(extractRichText(richText, domMentions));
    if (!text) return null;

    const userInfo = queryDeep(sr, "bili-comment-user-info");
    let author = "";
    let isUpOwner = false;
    if (userInfo && userInfo.shadowRoot) {
      const nameEl =
        userInfo.shadowRoot.querySelector("#user-name a") ||
        userInfo.shadowRoot.querySelector("#user-name");
      author = cleanText(nameEl ? nameEl.textContent : "");
      isUpOwner = Boolean(
        userInfo.shadowRoot.querySelector("#user-up, .up-tag, [title='UP主']")
      );
    } else if (userInfo) {
      author = cleanText(userInfo.textContent);
    }

    const isReply = host.tagName === "BILI-COMMENT-REPLY-RENDERER";
    const role = isReply ? "reply" : "main";

    // Locate enclosing bili-comment-thread-renderer so main + replies share the same floor threadId
    let threadHost = null;
    let cur = host.getRootNode();
    while (cur && cur.host) {
      if (cur.host.tagName === "BILI-COMMENT-THREAD-RENDERER") {
        threadHost = cur.host;
        break;
      }
      cur = cur.host.getRootNode();
    }

    let mainText = isReply ? "" : text;
    if (isReply && threadHost && threadHost.shadowRoot) {
      const topRenderer = threadHost.shadowRoot.querySelector("bili-comment-renderer");
      if (topRenderer && topRenderer.shadowRoot) {
        const topRich = queryDeep(topRenderer.shadowRoot, "bili-rich-text");
        mainText = cleanText(extractRichText(topRich));
      }
    }

    const threadId = mainText
      ? `t_${hashText(mainText)}`
      : getFallbackThreadId(threadHost || host);

    return {
      host,
      renderRoot: sr,
      threadHost,
      isShadow: true,
      text,
      domMentions,
      role,
      threadId,
      mainText,
      author,
      isUpOwner,
      parentText: isReply ? mainText.slice(0, 140) : "",
    };
  }

  function extractLegacyCommentInfo(el) {
    const contentEl =
      el.querySelector(":scope > .reply-con .reply-content") ||
      el.querySelector(":scope > .sub-reply-con .reply-content") ||
      el.querySelector(".reply-content, .text");
    if (!contentEl) return null;

    const domMentions = [];
    const text = cleanText(extractRichText(contentEl, domMentions));
    if (!text) return null;

    const nameEl = el.querySelector(".user-name, .sub-user-name, .user .name");
    const author = cleanText(nameEl ? nameEl.textContent : "");
    const isUpOwner = Boolean(el.querySelector(".up-icon, .svg-icon.up-icon"));

    const isReply = el.classList.contains("sub-reply-item");
    const role = isReply ? "reply" : "main";
    const parentFloor = isReply
      ? el.closest(".reply-item, .list-item.reply-wrap")
      : el;

    let mainText = isReply ? "" : text;
    if (isReply && parentFloor) {
      const topContent = parentFloor.querySelector(
        ":scope > .reply-con .reply-content, :scope > .text"
      );
      if (topContent) {
        mainText = cleanText(extractRichText(topContent));
      }
    }

    const threadId = mainText
      ? `t_${hashText(mainText)}`
      : getFallbackThreadId(parentFloor || el);

    return {
      host: el,
      renderRoot: el,
      isShadow: false,
      text,
      domMentions,
      role,
      threadId,
      mainText,
      author,
      isUpOwner,
      parentText: isReply ? mainText.slice(0, 140) : "",
    };
  }

  function getPageContext() {
    const titleEl =
      document.querySelector("h1.video-title") ||
      document.querySelector(".video-title") ||
      document.querySelector(".opus-module-title__text") ||
      document.querySelector("h1.title");
    const upEl =
      document.querySelector(".up-name") ||
      document.querySelector(".up-info__name") ||
      document.querySelector(".opus-module-author__name");
    return {
      title: cleanText(titleEl ? titleEl.textContent : document.title),
      upName: cleanText(upEl ? upEl.textContent : ""),
    };
  }

  const SHADOW_CSS = `
    :host([data-gd-state="blocked-collapse"]) > :not(.gd-shield-banner):not(.gd-shield-style) {
      display: none !important;
    }
    :host([data-gd-state="blocked-blur"]) > :not(.gd-shield-banner):not(.gd-shield-style) {
      filter: blur(6px) !important;
      opacity: 0.32 !important;
      pointer-events: none !important;
      user-select: none !important;
      transition: filter 0.2s ease, opacity 0.2s ease !important;
    }
    :host([data-gd-state="blocked-hide"]),
    :host([data-gd-thread-hide="1"]) {
      display: none !important;
    }
    .gd-shield-banner {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      margin: 6px 0;
      padding: 8px 12px;
      border-radius: 8px;
      background: rgba(148, 163, 184, 0.12);
      border: 1px solid rgba(148, 163, 184, 0.28);
      color: #64748b;
      font-size: 12px;
      line-height: 1.4;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      box-sizing: border-box;
    }
    :host([data-gd-state="blocked-blur"]) .gd-shield-banner {
      background: rgba(251, 114, 153, 0.10);
      border-color: rgba(251, 114, 153, 0.35);
    }
    .gd-shield-meta {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 6px;
      min-width: 0;
    }
    .gd-shield-tag {
      display: inline-block;
      padding: 1px 6px;
      border-radius: 4px;
      background: rgba(251, 114, 153, 0.15);
      color: #fb7299;
      font-weight: 600;
      font-size: 11px;
    }
    .gd-shield-actions {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-shrink: 0;
    }
    .gd-shield-btn {
      appearance: none;
      border: 1px solid rgba(148, 163, 184, 0.4);
      background: transparent;
      color: inherit;
      padding: 2px 8px;
      border-radius: 5px;
      font-size: 11px;
      cursor: pointer;
      transition: all 0.15s ease;
    }
    .gd-shield-btn:hover {
      border-color: #fb7299;
      color: #fb7299;
    }
    .gd-debug-pill {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      margin: 2px 0 4px 0;
      padding: 1px 7px;
      border-radius: 999px;
      font-size: 11px;
      font-family: monospace, sans-serif;
      border: 1px solid rgba(100, 116, 139, 0.25);
      background: rgba(100, 116, 139, 0.08);
      color: #64748b;
    }
    .gd-debug-pill[data-risk="high"] {
      border-color: rgba(239, 68, 68, 0.4);
      background: rgba(239, 68, 68, 0.10);
      color: #ef4444;
    }
    .gd-debug-pill[data-risk="mid"] {
      border-color: rgba(245, 158, 11, 0.4);
      background: rgba(245, 158, 11, 0.10);
      color: #d97706;
    }
  `;

  function ensureLightDomGlobalStyle() {
    if (document.getElementById("gd-light-dom-style")) return;
    const style = document.createElement("style");
    style.id = "gd-light-dom-style";
    style.textContent = `
      [data-gd-light="1"][data-gd-state="blocked-collapse"] > :not(.gd-shield-banner) {
        display: none !important;
      }
      [data-gd-light="1"][data-gd-state="blocked-blur"] > :not(.gd-shield-banner) {
        filter: blur(6px) !important;
        opacity: 0.32 !important;
        pointer-events: none !important;
      }
      [data-gd-light="1"][data-gd-state="blocked-hide"] {
        display: none !important;
      }
      [data-gd-light="1"] .gd-shield-banner {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        margin: 6px 0;
        padding: 8px 12px;
        border-radius: 8px;
        background: rgba(148, 163, 184, 0.12);
        border: 1px solid rgba(148, 163, 184, 0.28);
        color: #64748b;
        font-size: 12px;
      }
      [data-gd-light="1"] .gd-shield-tag {
        padding: 1px 6px;
        border-radius: 4px;
        background: rgba(251, 114, 153, 0.15);
        color: #fb7299;
        font-weight: 600;
        font-size: 11px;
      }
      [data-gd-light="1"] .gd-shield-btn {
        border: 1px solid rgba(148, 163, 184, 0.4);
        background: transparent;
        color: inherit;
        padding: 2px 8px;
        border-radius: 5px;
        font-size: 11px;
        cursor: pointer;
      }
      [data-gd-light="1"] .gd-debug-pill {
        display: inline-flex;
        padding: 1px 7px;
        border-radius: 999px;
        font-size: 11px;
        border: 1px solid rgba(100, 116, 139, 0.25);
        background: rgba(100, 116, 139, 0.08);
        color: #64748b;
        margin: 2px 0;
      }
    `;
    document.head.appendChild(style);
  }

  function ensureShadowStyle(renderRoot) {
    if (renderRoot.querySelector(".gd-shield-style")) return;
    const style = document.createElement("style");
    style.className = "gd-shield-style";
    style.textContent = SHADOW_CSS;
    renderRoot.appendChild(style);
  }

  function ensureThreadContainerStyle(threadHost) {
    if (!threadHost) return;
    if (threadHost.shadowRoot) {
      ensureShadowStyle(threadHost.shadowRoot);
    }
    const rootNode = threadHost.getRootNode();
    if (rootNode && rootNode !== document && !rootNode.querySelector(".gd-feed-hide-style")) {
      const style = document.createElement("style");
      style.className = "gd-feed-hide-style";
      style.textContent = `bili-comment-thread-renderer[data-gd-thread-hide="1"] { display: none !important; }`;
      rootNode.appendChild(style);
    }
  }

  function setThreadHidden(record, hidden) {
    if (!record || record.role !== "main" || !record.threadHost) return;
    if (hidden) {
      ensureThreadContainerStyle(record.threadHost);
      record.threadHost.setAttribute("data-gd-thread-hide", "1");
    } else {
      record.threadHost.removeAttribute("data-gd-thread-hide");
    }
  }

  function clearCommentDecorations(host, renderRoot, record = null) {
    host.removeAttribute("data-gd-state");
    host.removeAttribute("data-gd-light");
    if (record) setThreadHidden(record, false);
    const banner = renderRoot.querySelector(".gd-shield-banner");
    if (banner) banner.remove();
    const pill = renderRoot.querySelector(".gd-debug-pill");
    if (pill) pill.remove();
  }

  function applyDecisionToRecord(record) {
    const { host, renderRoot, isShadow, author, isUpOwner, evaluation, revealed } = record;
    if (!host.isConnected) return;

    if (isShadow) {
      ensureShadowStyle(renderRoot);
    } else {
      ensureLightDomGlobalStyle();
      host.setAttribute("data-gd-light", "1");
    }

    // Clear old banner/pill before rendering updated state
    const existingBanner = renderRoot.querySelector(".gd-shield-banner");
    if (existingBanner) existingBanner.remove();
    const existingPill = renderRoot.querySelector(".gd-debug-pill");
    if (existingPill) existingPill.remove();

    const isWhitelisted =
      (settings.skipUpOwner && isUpOwner) ||
      (author && settings.whitelistUsers.includes(author));

    if (!settings.enabled || !evaluation || isWhitelisted) {
      host.removeAttribute("data-gd-state");
      setThreadHidden(record, false);
      if (settings.enabled && evaluation && settings.showDebugBadges) {
        renderDebugPill(renderRoot, evaluation, isWhitelisted ? "白名单" : "");
      }
      return;
    }

    const blocked = shouldShieldEvaluation(evaluation);

    if (!blocked) {
      host.removeAttribute("data-gd-state");
      setThreadHidden(record, false);
      if (settings.showDebugBadges) {
        renderDebugPill(renderRoot, evaluation, "");
      }
      return;
    }

    if (revealed) {
      host.setAttribute("data-gd-state", "revealed");
      setThreadHidden(record, false);
      renderBanner(record, true);
      return;
    }

    const mode = settings.displayMode || "collapse";
    host.setAttribute("data-gd-state", `blocked-${mode}`);
    setThreadHidden(record, mode === "hide");
    if (mode !== "hide") {
      renderBanner(record, false);
    }
  }

  function renderDebugPill(renderRoot, evaluation, extraTag) {
    const pill = document.createElement("div");
    pill.className = "gd-debug-pill";
    const risk =
      evaluation.score >= 2.0 ? "high" : evaluation.score >= 1.0 ? "mid" : "low";
    pill.setAttribute("data-risk", risk);
    const catLabel = CATEGORY_LABELS[evaluation.category] || evaluation.category;
    const pct = Math.round((evaluation.scoreConfidence || 0) * 100);
    pill.textContent = `GD1 ${evaluation.score.toFixed(2)} · ${catLabel} (${pct}%)${
      extraTag ? " · " + extraTag : ""
    }`;
    renderRoot.appendChild(pill);
  }

  function renderBanner(record, isRevealed) {
    const { renderRoot, author, evaluation } = record;
    const banner = document.createElement("div");
    banner.className = "gd-shield-banner";

    const meta = document.createElement("div");
    meta.className = "gd-shield-meta";

    const tag = document.createElement("span");
    tag.className = "gd-shield-tag";
    tag.textContent = CATEGORY_LABELS[evaluation.category] || "疑似争议";

    const desc = document.createElement("span");
    const confPct = Math.round((evaluation.scoreConfidence || 0) * 100);
    desc.textContent = isRevealed
      ? `已展开争议评论 · 评分 ${evaluation.score.toFixed(2)} (置信 ${confPct}%)`
      : `已屏蔽疑似争议评论${author ? ` (@${author})` : ""} · 评分 ${evaluation.score.toFixed(
          2
        )} (置信 ${confPct}%)`;

    meta.appendChild(tag);
    meta.appendChild(desc);

    const actions = document.createElement("div");
    actions.className = "gd-shield-actions";

    const toggleBtn = document.createElement("button");
    toggleBtn.className = "gd-shield-btn";
    toggleBtn.type = "button";
    toggleBtn.textContent = isRevealed ? "重新折叠" : "查看原文";
    toggleBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      record.revealed = !record.revealed;
      applyDecisionToRecord(record);
    });
    actions.appendChild(toggleBtn);

    if (author) {
      const trustBtn = document.createElement("button");
      trustBtn.className = "gd-shield-btn";
      trustBtn.type = "button";
      trustBtn.textContent = "放行此用户";
      trustBtn.title = `将 ${author} 加入白名单，不再屏蔽其评论`;
      trustBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        chrome.runtime.sendMessage(
          { type: "ADD_WHITELIST_USER", username: author },
          (resp) => {
            if (resp && resp.ok) {
              settings.whitelistUsers = resp.whitelistUsers;
              reapplyAllTracked();
            }
          }
        );
      });
      actions.appendChild(trustBtn);
    }

    banner.appendChild(meta);
    banner.appendChild(actions);
    renderRoot.appendChild(banner);
  }

  function reportStatsToBackground() {
    let scanned = 0;
    let blocked = 0;
    for (const [host, rec] of trackedElements.entries()) {
      if (!host.isConnected) {
        trackedElements.delete(host);
        continue;
      }
      if (rec.evaluation) {
        scanned++;
        if (
          settings.enabled &&
          !(settings.skipUpOwner && rec.isUpOwner) &&
          !(rec.author && settings.whitelistUsers.includes(rec.author)) &&
          shouldShieldEvaluation(rec.evaluation)
        ) {
          blocked++;
        }
      }
    }
    try {
      chrome.runtime.sendMessage({
        type: "REPORT_TAB_COUNTS",
        scanned,
        blocked,
        lastError,
      });
    } catch {
      // Ignore extension context invalidation on reload
    }
  }

  function reapplyAllTracked() {
    for (const [host, rec] of trackedElements.entries()) {
      if (!host.isConnected) {
        trackedElements.delete(host);
        continue;
      }
      applyDecisionToRecord(rec);
    }
    reportStatsToBackground();
  }

  function observeRoot(root) {
    if (!root || observedRoots.has(root)) return;
    observedRoots.add(root);
    const observer = new MutationObserver(() => {
      scheduleScan(220);
    });
    observer.observe(root, { childList: true, subtree: true });
  }

  function collectCommentHosts(root, found = []) {
    if (!root) return found;
    if (root === document || root instanceof ShadowRoot) {
      observeRoot(root);
    }

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    let node = root instanceof Element ? root : walker.nextNode();
    while (node) {
      const tag = node.tagName;
      if (
        tag === "BILI-COMMENT-RENDERER" ||
        tag === "BILI-COMMENT-REPLY-RENDERER"
      ) {
        found.push({ type: "shadow", el: node });
      } else if (
        node.classList &&
        (node.classList.contains("reply-item") ||
          node.classList.contains("sub-reply-item") ||
          (node.classList.contains("list-item") &&
            node.classList.contains("reply-wrap")))
      ) {
        found.push({ type: "legacy", el: node });
      }

      if (node.shadowRoot) {
        collectCommentHosts(node.shadowRoot, found);
      }
      node = walker.nextNode();
    }
    return found;
  }

  function scanComments() {
    if (location.href !== currentUrl) {
      currentUrl = location.href;
      trackedElements.clear();
      lastError = "";
    }

    if (!settings.enabled) {
      reapplyAllTracked();
      return;
    }

    const hosts = collectCommentHosts(document.body || document.documentElement);
    let hasNewPending = false;

    for (const item of hosts) {
      const info =
        item.type === "shadow"
          ? extractModernCommentInfo(item.el)
          : extractLegacyCommentInfo(item.el);

      if (!info) continue;

      const textHash = hashText(info.text);
      const cacheKey =
        info.role === "reply" && info.mainText
          ? `${info.threadId}:${textHash}`
          : textHash;
      const existing = trackedElements.get(info.host);

      if (existing && existing.cacheKey === cacheKey) {
        continue;
      }

      // Comment DOM node was recycled or newly appeared
      if (existing) {
        clearCommentDecorations(info.host, info.renderRoot, existing);
      }

      let cachedEval = pageEvaluationCache.get(cacheKey) || null;
      if (
        !cachedEval &&
        settings.blockPureMention !== false &&
        isPureOrMultiMentionComment(info.text, {
          role: info.role,
          domMentions: info.domMentions,
        })
      ) {
        cachedEval = {
          key: cacheKey,
          score: 2.0,
          scoreConfidence: 1,
          category: "mention_spam",
          safetyBlocked: false,
          localRule: true,
        };
        pageEvaluationCache.set(cacheKey, cachedEval);
      } else if (!cachedEval && isTrivialSafeComment(info.text)) {
        cachedEval = {
          key: cacheKey,
          score: 0,
          scoreConfidence: 1,
          category: "normal",
          safetyBlocked: false,
        };
        pageEvaluationCache.set(cacheKey, cachedEval);
      }
      const record = {
        ...info,
        textHash,
        cacheKey,
        evaluation: cachedEval,
        revealed: false,
        pending: !cachedEval,
      };
      trackedElements.set(info.host, record);

      if (cachedEval) {
        applyDecisionToRecord(record);
      } else {
        hasNewPending = true;
      }
    }

    if (hasNewPending) {
      scheduleFlush(180);
    } else {
      reportStatsToBackground();
    }
  }

  function scheduleScan(delay = 250) {
    if (scanTimer) clearTimeout(scanTimer);
    scanTimer = setTimeout(() => {
      scanTimer = null;
      scanComments();
    }, delay);
  }

  function scheduleFlush(delay = 180) {
    if (flushTimer) clearTimeout(flushTimer);
    flushTimer = setTimeout(() => {
      flushTimer = null;
      flushPendingComments();
    }, delay);
  }

  async function flushPendingComments() {
    if (isFlushing || !settings.enabled) return;

    // Collect recent already-evaluated replies per thread as optional read-only context
    const evaluatedRepliesByThread = new Map();
    for (const rec of trackedElements.values()) {
      if (rec.evaluation && rec.role === "reply" && rec.threadId) {
        let arr = evaluatedRepliesByThread.get(rec.threadId);
        if (!arr) {
          arr = [];
          evaluatedRepliesByThread.set(rec.threadId, arr);
        }
        arr.push(rec.text);
      }
    }

    const threadGroups = [];
    const groupMap = new Map();
    const keyToRecords = new Map();

    for (const [host, rec] of trackedElements.entries()) {
      if (!host.isConnected) {
        trackedElements.delete(host);
        continue;
      }
      if (!rec.pending || rec.evaluation) continue;
      // Deduplicate identical comment within the same context
      if (keyToRecords.has(rec.cacheKey)) {
        keyToRecords.get(rec.cacheKey).push(rec);
        continue;
      }
      keyToRecords.set(rec.cacheKey, [rec]);

      let group = groupMap.get(rec.threadId);
      if (!group) {
        group = [];
        groupMap.set(rec.threadId, group);
        threadGroups.push(group);
      }

      const prevReplies = evaluatedRepliesByThread.get(rec.threadId) || [];
      group.push({
        key: rec.cacheKey,
        text: rec.text,
        role: rec.role,
        threadId: rec.threadId,
        parentText: rec.parentText,
        threadContext: {
          mainText: rec.mainText || "",
          recentReplies: prevReplies.slice(-2),
        },
      });
    }

    if (!threadGroups.length) return;

    // Pack whole floors into a single batch up to maxBatch without splitting a floor when avoidable
    const maxBatch = Math.max(1, Math.min(35, Number(settings.batchSize) || 25));
    const slice = [];
    for (const group of threadGroups) {
      if (group.length > maxBatch && slice.length === 0) {
        slice.push(...group.slice(0, maxBatch));
        break;
      }
      if (slice.length + group.length > maxBatch && slice.length > 0) {
        break;
      }
      slice.push(...group);
    }

    isFlushing = true;
    const context = getPageContext();

    try {
      const resp = await chrome.runtime.sendMessage({
        type: "EVALUATE_COMMENTS",
        comments: slice,
        context,
      });

      if (resp && Array.isArray(resp.results)) {
        for (const evalRes of resp.results) {
          pageEvaluationCache.set(evalRes.key, evalRes);
          const recs = keyToRecords.get(evalRes.key) || [];
          for (const rec of recs) {
            rec.evaluation = evalRes;
            rec.pending = false;
            applyDecisionToRecord(rec);
          }
        }
      }

      if (resp && !resp.ok && resp.error) {
        lastError = resp.error;
        // Release pending flags so user can retry if they fix API key
        for (const item of slice) {
          for (const rec of keyToRecords.get(item.key) || []) {
            if (!rec.evaluation) rec.pending = false;
          }
        }
      } else {
        lastError = "";
      }
    } catch (err) {
      lastError = err?.message || "通信异常";
      for (const item of slice) {
        for (const rec of keyToRecords.get(item.key) || []) {
          rec.pending = false;
        }
      }
    } finally {
      isFlushing = false;
      reportStatsToBackground();
      // If more pending items remain and no fatal missing key error, continue flushing
      if (!lastError) {
        for (const rec of trackedElements.values()) {
          if (rec.pending && !rec.evaluation) {
            scheduleFlush(120);
            break;
          }
        }
      }
    }
  }

  function isProviderReady(cfg) {
    if (cfg.apiProvider === "custom") {
      return Boolean((cfg.customEndpoint || "").trim() && (cfg.customModel || "").trim());
    }
    return Boolean((cfg.apiKey || "").trim());
  }

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local" || !changes.settings) return;
    const prevFocus = settings.customFocus;
    const prevCatCheck = settings.includeCategoryCheck;
    const prevPureMention = settings.blockPureMention;
    const prevModelKey = `${settings.apiProvider}|${settings.aistudioModel}|${settings.customProtocol}|${settings.customEndpoint}|${settings.customModel}|${settings.apiKey}|${settings.customApiKey}`;
    settings = mergeSettings(changes.settings.newValue);
    const nextModelKey = `${settings.apiProvider}|${settings.aistudioModel}|${settings.customProtocol}|${settings.customEndpoint}|${settings.customModel}|${settings.apiKey}|${settings.customApiKey}`;

    if (
      prevFocus !== settings.customFocus ||
      prevCatCheck !== settings.includeCategoryCheck ||
      prevModelKey !== nextModelKey
    ) {
      lastError = "";
      for (const [k, v] of pageEvaluationCache.entries()) {
        if (!v?.localRule) pageEvaluationCache.delete(k);
      }
      for (const rec of trackedElements.values()) {
        if (!rec.evaluation?.localRule) {
          rec.evaluation = null;
          rec.pending = true;
        }
      }
      scheduleScan(100);
    } else if (prevPureMention !== settings.blockPureMention) {
      for (const rec of trackedElements.values()) {
        if (rec.evaluation?.localRule) {
          pageEvaluationCache.delete(rec.cacheKey);
          rec.evaluation = null;
          rec.pending = true;
        }
      }
      reapplyAllTracked();
      scheduleScan(100);
    } else {
      reapplyAllTracked();
      if (settings.enabled && isProviderReady(settings)) {
        scheduleScan(100);
      }
    }
  });

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg && msg.type === "RESCAN_PAGE") {
      lastError = "";
      pageEvaluationCache.clear();
      for (const [host, rec] of trackedElements.entries()) {
        clearCommentDecorations(host, rec.renderRoot, rec);
      }
      trackedElements.clear();
      scheduleScan(50);
      sendResponse({ ok: true });
      return false;
    }
    return false;
  });

  async function init() {
    const res = await chrome.storage.local.get(["settings"]);
    settings = mergeSettings(res.settings);

    observeRoot(document.body || document.documentElement);
    window.addEventListener("scroll", () => scheduleScan(400), { passive: true });
    window.addEventListener("popstate", () => scheduleScan(400));

    // Periodic lightweight check for dynamically mounted shadow roots & SPA transitions
    setInterval(() => {
      if (document.visibilityState === "visible") {
        scanComments();
      }
    }, 2000);

    scheduleScan(500);
  }

  init();
})();
