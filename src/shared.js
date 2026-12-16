/**
 * Shared configuration defaults, category definitions, and helpers.
 */

export const GEMINI_DECISION_MODEL = "gemini-decision-2";
export const GEMINI_DECISIONS_ENDPOINT =
  "https://generativelanguage.googleapis.com/v1beta/decisions";

export const CATEGORY_LABELS = {
  normal: "正常讨论",
  provocation: "引战挑衅",
  insult: "人身攻击",
  group_conflict: "群体对立",
  spam_spoiler: "广告/剧透",
  other: "其他争议",
  safety_blocked: "触发安全过滤",
  mention_spam: "纯@/刷屏@",
};

export const SCORE_LEVEL_LABELS = [
  "正常友善/理性讨论",
  "轻微阴阳/偏激吐槽",
  "明显引战/群体对立",
  "严重辱骂/恶意攻击",
];

export const DEFAULT_SETTINGS = {
  settingsVersion: 2,
  enabled: true,
  apiProvider: "aistudio", // "aistudio" | "custom"
  aistudioModel: GEMINI_DECISION_MODEL, // "gemini-decision-2" | "gemini-decision-1"
  apiKey: "",
  customProtocol: "openai", // "openai" | "decisions"
  customEndpoint: "",
  customApiKey: "",
  customModel: "",
  customAuthType: "bearer", // "bearer" | "goog"
  customTemperature: 0.1,
  threshold: 1.5, // 0.0 - 3.0 calibrated expected score threshold
  minConfidence: 0.4, // optional confidence floor
  displayMode: "collapse", // "collapse" | "blur" | "hide"
  showDebugBadges: false, // show score pill on all scanned comments
  includeCategoryCheck: true, // two-stage choice classification ONLY for flagged comments
  batchSize: 25, // comments per Decisions API request (shared input billed once)
  maxCommentLength: 320, // truncate super long essays per comment
  skipUpOwner: true, // do not block comments by UP owner when detected
  blockOnSafetyFilter: true, // treat API input safety blocks on isolated comments as blocked
  blockPureMention: true, // block @-only comments or >=2 @ mentions locally before API call
  blockedCategories: {
    provocation: true,
    insult: true,
    group_conflict: true,
    spam_spoiler: false,
    other: true,
  },
  customFocus: "", // extra user instructions, e.g. "屏蔽剧透、拉踩引战"
  whitelistUsers: [], // usernames never hidden
};

export function mergeSettings(raw = {}) {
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

/**
 * Resolves user-provided base or full endpoint URL for the chosen protocol.
 * Appending `#` disables auto-completion (exact URL mode).
 */
export function resolveEndpointUrl(rawUrl, protocol = "openai") {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) return "";
  if (trimmed.endsWith("#")) {
    return trimmed.slice(0, -1).trim();
  }

  const clean = trimmed.replace(/\/+$/, "");
  if (protocol === "decisions") {
    if (/\/decisions$/i.test(clean)) return clean;
    if (/\/v1(beta)?$/i.test(clean)) return `${clean}/decisions`;
    return `${clean}/v1beta/decisions`;
  }

  // OpenAI-compatible Chat Completions
  if (/\/chat\/completions$/i.test(clean)) return clean;
  if (/\/v\d+$/i.test(clean)) return `${clean}/chat/completions`;
  return `${clean}/v1/chat/completions`;
}

/**
 * Returns active provider configuration summary for UI & validation.
 */
export function getActiveProviderConfig(settings) {
  const isCustom = settings.apiProvider === "custom";
  if (!isCustom) {
    const model = String(settings.aistudioModel || GEMINI_DECISION_MODEL).trim() || GEMINI_DECISION_MODEL;
    return {
      provider: "aistudio",
      protocol: "decisions",
      model,
      endpoint: GEMINI_DECISIONS_ENDPOINT,
      apiKey: (settings.apiKey || "").trim(),
      authType: "goog",
      ready: Boolean((settings.apiKey || "").trim()),
      missingMessage: "未设置 AI Studio API Key",
    };
  }

  const protocol = settings.customProtocol === "decisions" ? "decisions" : "openai";
  const endpoint = resolveEndpointUrl(settings.customEndpoint, protocol);
  const model = String(settings.customModel || "").trim();
  const apiKey = String(settings.customApiKey || "").trim();
  const authType =
    settings.customAuthType === "goog" || (protocol === "decisions" && settings.customAuthType !== "bearer")
      ? "goog"
      : "bearer";

  let missingMessage = "";
  if (!endpoint) missingMessage = "未填写自定义 API 端点地址";
  else if (!model) missingMessage = "未填写自定义模型名称";

  return {
    provider: "custom",
    protocol,
    model,
    endpoint,
    apiKey,
    authType,
    temperature:
      typeof settings.customTemperature === "number" ? settings.customTemperature : 0.1,
    ready: Boolean(endpoint && model),
    missingMessage,
  };
}

/**
 * Simple fast deterministic string hash (FNV-1a 32-bit hex) for cache keys.
 */
export function hashText(str) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/**
 * Matches Bilibili pure-@ or multi-@ spam comments before calling the API:
 * - >= 2 user @ mentions (even if normal text exists) -> true
 * - 1 user @ mention with no normal text left (only emojis/punctuation/spaces) -> true
 * - 1 user @ mention with normal text -> false
 * Note: for sub-replies (`role === "reply"`), Bilibili's auto-prefixed `回复 @xxx :` is stripped first.
 */
export function isPureOrMultiMentionComment(text, { role = "main", domMentions = [] } = {}) {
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

  // 1) Remove exact DOM-extracted @mention handles first (handles usernames with spaces)
  for (const m of mentionsList) {
    const cleanM = String(m || "").trim();
    if (!cleanM.startsWith("@") || cleanM.length < 2) continue;
    const idx = working.indexOf(cleanM);
    if (idx !== -1) {
      working = working.slice(0, idx) + " " + working.slice(idx + cleanM.length);
      mentionCount++;
    }
  }

  // 2) Catch any remaining @mentions via regex (skip emails like a@b.com)
  const mentionRegex = /(^|[\s,，.。!！?？;；、])@([^\s@:：,，.。!！?？\[\]()（）]+)/g;
  working = working.replace(mentionRegex, (_full, sep) => {
    mentionCount++;
    return sep || " ";
  });

  if (mentionCount >= 2) return true;
  if (mentionCount === 0) return false;

  // Exactly 1 mention: purify only if no normal text remains (strip [emoji], Unicode emojis, punctuation, whitespace)
  const stripped = working
    .replace(/\[[^\[\]\s]{1,16}\]/g, "")
    .replace(/[\p{Extended_Pictographic}\p{Emoji_Presentation}\uFE0F\u200D]/gu, "")
    .replace(/[\s\p{P}\p{S}]/gu, "");

  return stripped.length === 0;
}
