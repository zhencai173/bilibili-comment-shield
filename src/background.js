import { mergeSettings, getActiveProviderConfig, hashText } from "./shared.js";
import {
  buildRuleSignature,
  evaluateCommentsBatch,
} from "./decisionClient.js";

const MAX_MEMORY_CACHE = 1500;
const MAX_CONCURRENT_REQUESTS = 2;

const memoryCache = new Map();
const tabStats = new Map(); // tabId -> { scanned, blocked, inputTokens, requests, lastError }

let cacheHydrated = false;
let cachePersistTimer = null;
let activeRequests = 0;
const taskQueue = [];

function getCacheKey(item, ruleSig) {
  if (item.role === "reply") {
    const mainText = item.threadContext?.mainText || item.parentText || "";
    if (mainText) {
      return `${ruleSig}:r:${hashText(mainText.slice(0, 120))}:${hashText(item.text)}`;
    }
  }
  return `${ruleSig}:m:${hashText(item.text)}`;
}

function chunkByThreads(items, maxBatchSize) {
  const threadBuckets = [];
  const bucketMap = new Map();
  for (const item of items) {
    const tid = item.threadId || item.key;
    let bucket = bucketMap.get(tid);
    if (!bucket) {
      bucket = [];
      bucketMap.set(tid, bucket);
      threadBuckets.push(bucket);
    }
    bucket.push(item);
  }

  const chunks = [];
  let current = [];
  for (const bucket of threadBuckets) {
    if (bucket.length > maxBatchSize) {
      if (current.length > 0) {
        chunks.push(current);
        current = [];
      }
      for (let i = 0; i < bucket.length; i += maxBatchSize) {
        chunks.push(bucket.slice(i, i + maxBatchSize));
      }
      continue;
    }
    if (current.length + bucket.length > maxBatchSize && current.length > 0) {
      chunks.push(current);
      current = [];
    }
    current.push(...bucket);
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

async function ensureCacheHydrated() {
  if (cacheHydrated) return;
  cacheHydrated = true;
  try {
    const res = await chrome.storage.local.get(["evalCache"]);
    const entries = Array.isArray(res.evalCache) ? res.evalCache : [];
    for (const [k, v] of entries) {
      if (k && v) memoryCache.set(k, v);
    }
  } catch {
    // Ignore storage read error
  }
}

function schedulePersistCache() {
  if (cachePersistTimer) return;
  cachePersistTimer = setTimeout(async () => {
    cachePersistTimer = null;
    try {
      const compactEntries = Array.from(memoryCache.entries()).map(([k, v]) => [
        k,
        {
          score: v.score,
          scoreConfidence: v.scoreConfidence,
          scoreProbabilities: v.scoreProbabilities,
          category: v.category,
          categoryConfidence: v.categoryConfidence,
          safetyBlocked: v.safetyBlocked,
        },
      ]);
      await chrome.storage.local.set({ evalCache: compactEntries });
    } catch {
      // Ignore storage quota error
    }
  }, 1200);
}

function setMemoryCache(key, value) {
  if (memoryCache.has(key)) {
    memoryCache.delete(key);
  } else if (memoryCache.size >= MAX_MEMORY_CACHE) {
    const oldestKey = memoryCache.keys().next().value;
    memoryCache.delete(oldestKey);
  }
  memoryCache.set(key, value);
  schedulePersistCache();
}

async function getStoredSettings() {
  const res = await chrome.storage.local.get(["settings"]);
  return mergeSettings(res.settings);
}

function getOrInitTabStats(tabId) {
  if (!tabId && tabId !== 0) return null;
  if (!tabStats.has(tabId)) {
    tabStats.set(tabId, {
      scanned: 0,
      blocked: 0,
      inputTokens: 0,
      requests: 0,
      lastError: "",
    });
  }
  return tabStats.get(tabId);
}

function enqueueTask(fn) {
  return new Promise((resolve, reject) => {
    taskQueue.push({ fn, resolve, reject });
    drainQueue();
  });
}

function drainQueue() {
  while (activeRequests < MAX_CONCURRENT_REQUESTS && taskQueue.length > 0) {
    const { fn, resolve, reject } = taskQueue.shift();
    activeRequests++;
    Promise.resolve()
      .then(fn)
      .then(resolve, reject)
      .finally(() => {
        activeRequests--;
        drainQueue();
      });
  }
}

async function handleEvaluateBatch(message, sender) {
  await ensureCacheHydrated();
  const settings = await getStoredSettings();
  if (!settings.enabled) {
    return { ok: false, disabled: true, results: [] };
  }
  const providerCfg = getActiveProviderConfig(settings);
  if (!providerCfg.ready) {
    return { ok: false, error: providerCfg.missingMessage, needsKey: true, results: [] };
  }

  const rawComments = Array.isArray(message.comments) ? message.comments : [];
  if (!rawComments.length) {
    return { ok: true, results: [] };
  }

  const ruleSig = buildRuleSignature(settings);
  const resultsByKey = new Map();
  const uncached = [];

  for (const item of rawComments) {
    const cacheKey = getCacheKey(item, ruleSig);
    if (memoryCache.has(cacheKey)) {
      resultsByKey.set(item.key, {
        ...memoryCache.get(cacheKey),
        key: item.key,
        cached: true,
      });
    } else {
      uncached.push({ ...item, _cacheKey: cacheKey });
    }
  }

  const tabId = sender?.tab?.id;
  const stats = getOrInitTabStats(tabId);

  if (uncached.length > 0) {
    const batchSize = Math.max(1, Math.min(35, Number(settings.batchSize) || 25));
    const chunks = chunkByThreads(uncached, batchSize);

    try {
      const evaluatedChunks = await Promise.all(
        chunks.map((chunk) =>
          enqueueTask(() => evaluateCommentsBatch(chunk, message.context || {}, settings))
        )
      );

      let tokensUsed = 0;
      let requestsCount = 0;
      for (let c = 0; c < chunks.length; c++) {
        const chunk = chunks[c];
        const evaluated = evaluatedChunks[c];
        tokensUsed += evaluated.totalInputTokens || 0;
        requestsCount += evaluated.totalRequests || 1;
        for (let i = 0; i < chunk.length; i++) {
          const item = chunk[i];
          const res = evaluated[i];
          setMemoryCache(item._cacheKey, res);
          resultsByKey.set(item.key, res);
        }
      }

      if (stats) {
        stats.requests += requestsCount;
        stats.inputTokens += tokensUsed;
        stats.lastError = "";
      }

      // Accumulate lifetime usage in storage
      const stored = await chrome.storage.local.get(["lifetimeUsage"]);
      const prev = stored.lifetimeUsage || { requests: 0, inputTokens: 0, commentsScanned: 0 };
      await chrome.storage.local.set({
        lifetimeUsage: {
          requests: prev.requests + requestsCount,
          inputTokens: prev.inputTokens + tokensUsed,
          commentsScanned: prev.commentsScanned + uncached.length,
        },
      });
    } catch (err) {
      if (stats) {
        stats.lastError = err.message || "API 调用失败";
      }
      return {
        ok: false,
        error: err.message || "API 调用失败",
        code: err.code || "api_error",
        results: Array.from(resultsByKey.values()),
      };
    }
  }

  const orderedResults = rawComments
    .map((item) => resultsByKey.get(item.key))
    .filter(Boolean);

  return { ok: true, results: orderedResults };
}

async function handleSingleTest(message) {
  const settings = await getStoredSettings();
  const overrides = message.settingsOverride || {};
  const effectiveSettings = mergeSettings({
    ...settings,
    ...overrides,
    apiKey: message.apiKey !== undefined ? message.apiKey : overrides.apiKey ?? settings.apiKey,
    customFocus: message.customFocus !== undefined ? message.customFocus : settings.customFocus,
    includeCategoryCheck: true,
  });

  const providerCfg = getActiveProviderConfig(effectiveSettings);
  if (!providerCfg.ready) {
    return { ok: false, error: providerCfg.missingMessage };
  }

  const t0 = Date.now();
  try {
    const results = await evaluateCommentsBatch(
      [
        {
          key: "test_0",
          text: message.text || "这UP主讲得啥玩意，纯纯误人子弟，也就脑残粉爱看",
        },
      ],
      { title: message.title || "测试视频" },
      effectiveSettings
    );
    const result = results[0];
    if (result) {
      result.usage = {
        total_input_tokens: results.totalInputTokens ?? result.usage?.total_input_tokens ?? 0,
        total_output_tokens: results.totalOutputTokens ?? result.usage?.total_output_tokens ?? 0,
      };
    }
    return {
      ok: true,
      latencyMs: Date.now() - t0,
      providerCfg: {
        provider: providerCfg.provider,
        protocol: providerCfg.protocol,
        model: providerCfg.model,
        endpoint: providerCfg.endpoint,
      },
      result,
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - t0,
      providerCfg: {
        provider: providerCfg.provider,
        protocol: providerCfg.protocol,
        model: providerCfg.model,
        endpoint: providerCfg.endpoint,
      },
      error: err.message || "请求失败",
      code: err.code || "error",
    };
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || !message.type) return false;

  if (message.type === "EVALUATE_COMMENTS") {
    handleEvaluateBatch(message, sender).then(sendResponse);
    return true;
  }

  if (message.type === "TEST_SINGLE_COMMENT") {
    handleSingleTest(message).then(sendResponse);
    return true;
  }

  if (message.type === "REPORT_TAB_COUNTS") {
    const tabId = sender?.tab?.id;
    const stats = getOrInitTabStats(tabId);
    if (stats) {
      stats.scanned = message.scanned ?? stats.scanned;
      stats.blocked = message.blocked ?? stats.blocked;
      if (message.lastError !== undefined) stats.lastError = message.lastError;
    }
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === "GET_TAB_STATS") {
    const stats = getOrInitTabStats(message.tabId);
    sendResponse({ ok: true, stats: stats || { scanned: 0, blocked: 0, inputTokens: 0, requests: 0, lastError: "" } });
    return false;
  }

  if (message.type === "CLEAR_CACHE") {
    memoryCache.clear();
    chrome.storage.local.remove(["evalCache"]).then(() => sendResponse({ ok: true }));
    return true;
  }

  if (message.type === "ADD_WHITELIST_USER") {
    getStoredSettings().then(async (settings) => {
      const user = (message.username || "").trim();
      if (user && !settings.whitelistUsers.includes(user)) {
        settings.whitelistUsers.push(user);
        await chrome.storage.local.set({ settings });
      }
      sendResponse({ ok: true, whitelistUsers: settings.whitelistUsers });
    });
    return true;
  }

  return false;
});

chrome.tabs.onRemoved.addListener((tabId) => {
  tabStats.delete(tabId);
});

chrome.runtime.onInstalled.addListener(async () => {
  const res = await chrome.storage.local.get(["settings"]);
  if (!res.settings) {
    await chrome.storage.local.set({ settings: mergeSettings({}) });
  }
});
