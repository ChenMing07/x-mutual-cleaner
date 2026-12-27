// 互关清理 · 陈铭 — 后台服务（自动续扫冷却闹钟、三档波浪节奏队列、批量白名单与配置导入导出）

const APP_NAME = "互关清理 · 陈铭";
const SCAN_SESSION_KEY = "xmcScanSession";
const RESUME_ALARM_NAME = "xmc-auto-resume";
const KEEPALIVE_ALARM_NAME = "xmc-sw-keepalive";
const RESUME_TTL_MS = 6 * 3600e3;

const SIMPLIFIED_ONLY_RE = /[这们为说对让给关评赞币链创业脑软频录联习验资讯视设计开运营赚钱项实战货涨蓝贴鸡爱妈华陆书买产亲亿仅众优伟传伤伦债储兑兰兴养农净减凑凤凯击划刘则刚删剂剑剧劝办务动劳势协卖卢卫历厉压厌厕厢变叠吗吧呐呗呢咱响哑哗哟哪唤啥啦喂喔么谁觉还经欢谢搞帮进过问样时间发现题应该长记每坚卡费转论丝账员师红陈张杨赵郑孙马邓许吕苏贾阎钟谭邹顾龙赖龚晓阳轩泽诺琪奶柠樱喵爷爸贝铭鹏飞鑫硕]/;
const CN_LOCATION_RE = /(中国|中國|北京|上海|深圳|广州|廣州|杭州|成都|重庆|重慶|南京|武汉|武漢|西安|苏州|蘇州|香港|台湾|台灣|台北|高雄|澳门|澳門|新加坡|\b(?:china|beijing|shanghai|shenzhen|guangzhou|hangzhou|chengdu|taipei|taiwan|hong\s*kong)\b)/i;
const JP_KR_LOCATION_RE = /(日本|東京|大阪|京都|福岡|名古屋|北海道|横浜|韓国|서울|대한민국|\b(?:japan|tokyo|osaka|kyoto|korea|seoul)\b)/i;

function stripDecorKana(s) {
  let t = String(s || "");
  t = t.replace(/[\u30a0\u30fb\u30fc\u30fd\u30fe\u30ff\u309b-\u309e]/g, " ");
  t = t.replace(/[^\u4e00-\u9fffA-Za-z0-9][ツッノソシへっ][^\u4e00-\u9fffA-Za-z0-9]/g, " ");
  t = t.replace(/([\u4e00-\u9fff\u3400-\u4dbf])の([\u4e00-\u9fff\u3400-\u4dbf])/g, "$1$2");
  return t;
}

function isChineseAccountBg(name, bio, loc = "") {
  const nStr = String(name || "").trim();
  const bStr = String(bio || "").trim();
  const lStr = String(loc || "").trim();
  const combined = `${nStr} ${bStr}`.trim();
  const hanName = (nStr.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g) || []).length;
  const hanBio = (bStr.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g) || []).length;
  const hanTotal = hanName + hanBio;
  if (hanTotal === 0) {
    return !!(lStr && CN_LOCATION_RE.test(lStr) && !JP_KR_LOCATION_RE.test(lStr));
  }
  const cleanName = stripDecorKana(nStr);
  const cleanAll = stripDecorKana(combined);
  const realKanaName = (cleanName.match(/[\u3041-\u3096\u30a1-\u30fa]/g) || []).length;
  const realKanaAll = (cleanAll.match(/[\u3041-\u3096\u30a1-\u30fa]/g) || []).length;
  const hangulAll = (combined.match(/[\uac00-\ud7af]/g) || []).length;
  if (SIMPLIFIED_ONLY_RE.test(combined)) {
    if (hangulAll >= 6 && hangulAll > hanTotal * 2) return false;
    if (realKanaAll >= 10 && realKanaAll > hanTotal * 2) return false;
    return true;
  }
  if (hangulAll >= 2 && hangulAll >= hanTotal * 0.5) return false;
  if (hangulAll >= 1 && hanTotal <= 1) return false;
  if (realKanaName >= 2) return false;
  if (realKanaAll >= 4 && realKanaAll >= hanTotal * 0.4) return false;
  if (realKanaAll >= 2 && hanTotal <= 2) return false;
  if (lStr && JP_KR_LOCATION_RE.test(lStr) && !CN_LOCATION_RE.test(lStr) && (realKanaAll >= 1 || hangulAll >= 1)) {
    return false;
  }
  return true;
}

const SAFETY_PRESETS = {
  fast: {
    preset: "fast",
    batchCap: 0,
    hourCap: 0,
    dayCap: 0,
    minDelaySec: 2,
    maxDelaySec: 4,
    waveEvery: 30,
    waveRestMin: 15,
    waveRestMax: 25
  },
  steady: {
    preset: "steady",
    batchCap: 80,
    hourCap: 120,
    dayCap: 300,
    minDelaySec: 3,
    maxDelaySec: 6,
    waveEvery: 25,
    waveRestMin: 20,
    waveRestMax: 35
  },
  gentle: {
    preset: "gentle",
    batchCap: 30,
    hourCap: 50,
    dayCap: 120,
    minDelaySec: 5,
    maxDelaySec: 9,
    waveEvery: 20,
    waveRestMin: 25,
    waveRestMax: 45
  }
};

const DEFAULT_SAFETY = Object.assign({ autoResume: true }, SAFETY_PRESETS.steady);

function setClearBadge(text, color) {
  try {
    chrome.action.setBadgeText({ text: text || "" });
    if (color) chrome.action.setBadgeBackgroundColor({ color });
  } catch (e) {}
}

async function notifyClearAlert(title, message, isError = true) {
  if (isError) {
    setClearBadge("!", "#dc2626");
    await chrome.storage.local.set({ xmcAlertUnread: true }).catch(() => {});
  }
  try {
    if (chrome.notifications?.create) {
      chrome.notifications.create(`xmc-alert-${Date.now()}`, {
        type: "basic",
        iconUrl: chrome.runtime.getURL("icons/icon128.png"),
        title: title || APP_NAME,
        message: String(message || "").slice(0, 180),
        priority: isError ? 2 : 1
      });
    }
  } catch (e) {}
}

async function getWhitelistSet() {
  const { xmcWhitelist = [] } = await chrome.storage.local.get("xmcWhitelist");
  return new Set(
    (Array.isArray(xmcWhitelist) ? xmcWhitelist : [])
      .map(h => String(h || "").toLowerCase().replace(/^@/, ""))
      .filter(Boolean)
  );
}

const EMPTY_DATA = {
  scanVer: 3,
  myHandle: "",
  lastScanAt: 0,
  isPartial: false,
  scannedCount: 0,
  followingCount: 0,
  mutualCount: 0,
  notBackCount: 0,
  nonVerifiedCount: 0,
  nonChineseCount: 0,
  notFollowingBack: [],
  unfollowedDone: {}
};

const IDLE_SCAN = {
  scanning: false,
  waitingReset: false,
  resetAt: 0,
  autoResume: true,
  proactive: false,
  resumeHandle: "",
  scanned: 0,
  totalHint: 0,
  notBack: 0,
  tabId: null,
  message: "",
  kind: "info"
};

const IDLE_QUEUE = { running: false, done: 0, total: 0, message: "", kind: "info" };

const BJ_OFFSET = 8 * 3600e3;
let queueCancelFlag = false;
let queueActive = false;
let queueRunToken = 0;
let workerTabId = null;
let queuePreferredTabId = null;

function startKeepAliveAlarm() {
  try {
    if (chrome.alarms && chrome.alarms.create) {
      chrome.alarms.create(KEEPALIVE_ALARM_NAME, { periodInMinutes: 0.4 });
    }
  } catch (e) {}
}

async function clearKeepAliveAlarmIfIdle() {
  if (queueActive) return;
  try {
    const { mutualScanState = IDLE_SCAN } = await chrome.storage.local.get("mutualScanState");
    if (mutualScanState?.scanning) return;
    if (chrome.alarms && chrome.alarms.clear) {
      await chrome.alarms.clear(KEEPALIVE_ALARM_NAME);
    }
  } catch (e) {}
}

async function clearAutoResumeAlarm() {
  try {
    if (chrome.alarms && chrome.alarms.clear) {
      await chrome.alarms.clear(RESUME_ALARM_NAME);
    }
  } catch (e) {}
}

async function markNotDiscardable(tabId) {
  if (!tabId) return;
  try { await chrome.tabs.update(tabId, { autoDiscardable: false }); } catch (e) {}
}

async function closeWorkerTab() {
  if (workerTabId !== null) {
    const id = workerTabId;
    workerTabId = null;
    try { await chrome.tabs.remove(id); } catch (e) {}
  }
}

async function ensureWorkerTabAlive(initialUrl) {
  if (workerTabId !== null) {
    try {
      const t = await chrome.tabs.get(workerTabId);
      if (t && t.id) {
        await markNotDiscardable(t.id);
        return { tabId: t.id, reused: true };
      }
    } catch (e) {
      workerTabId = null;
    }
  }
  const tab = await chrome.tabs.create({ url: initialUrl, active: false });
  workerTabId = tab.id;
  await markNotDiscardable(workerTabId);
  await waitTabComplete(workerTabId, 18000);
  await sleep(900);
  return { tabId: workerTabId, reused: false };
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
const randInt = (a, b) => Math.floor(a + Math.random() * (Math.max(a, b) - a + 1));

function getBjDayStart(now = Date.now()) {
  const bjNow = now + BJ_OFFSET;
  return bjNow - (bjNow % 86400e3) - BJ_OFFSET;
}

function normalizeSafety(raw) {
  const s = Object.assign({}, DEFAULT_SAFETY, raw || {});
  const preset = ["fast", "steady", "gentle", "custom"].includes(s.preset) ? s.preset : "steady";
  const base = SAFETY_PRESETS[preset] || SAFETY_PRESETS.steady;
  const rawBatch = parseInt(s.batchCap, 10);
  const rawHour = parseInt(s.hourCap, 10);
  const rawDay = parseInt(s.dayCap, 10);
  const minD = Math.max(1, Math.min(120, parseInt(s.minDelaySec, 10) || base.minDelaySec));
  const maxD = Math.max(minD, Math.min(180, parseInt(s.maxDelaySec, 10) || base.maxDelaySec));
  const waveEvery = Number.isFinite(parseInt(s.waveEvery, 10))
    ? Math.max(0, Math.min(200, parseInt(s.waveEvery, 10)))
    : base.waveEvery;
  const waveRestMin = Math.max(5, Math.min(180, parseInt(s.waveRestMin, 10) || base.waveRestMin));
  const waveRestMax = Math.max(waveRestMin, Math.min(240, parseInt(s.waveRestMax, 10) || base.waveRestMax));
  return {
    preset,
    autoResume: s.autoResume !== false,
    batchCap: Number.isFinite(rawBatch) ? Math.max(0, Math.min(500, rawBatch)) : base.batchCap,
    hourCap: Number.isFinite(rawHour) ? Math.max(0, Math.min(300, rawHour)) : base.hourCap,
    dayCap: Number.isFinite(rawDay) ? Math.max(0, Math.min(5000, rawDay)) : base.dayCap,
    minDelaySec: minD,
    maxDelaySec: maxD,
    waveEvery,
    waveRestMin,
    waveRestMax
  };
}

async function getSafety() {
  const { mutualSafety } = await chrome.storage.sync.get("mutualSafety");
  return normalizeSafety(mutualSafety);
}

async function getQuotaStats() {
  const [{ unfollowStamps = [] }, safety] = await Promise.all([
    chrome.storage.local.get("unfollowStamps"),
    getSafety()
  ]);
  const now = Date.now();
  const valid = (Array.isArray(unfollowStamps) ? unfollowStamps : []).filter(t => now - t < 48 * 3600e3);
  const hourCount = valid.filter(t => now - t < 3600e3).length;
  const dayStart = getBjDayStart(now);
  const dayCount = valid.filter(t => t >= dayStart).length;
  const oldestHour = valid.filter(t => now - t < 3600e3).sort((a, b) => a - b)[0] || now;
  const dayHit = safety.dayCap > 0 && dayCount >= safety.dayCap;
  const hourHit = safety.hourCap > 0 && hourCount >= safety.hourCap;
  const hourWaitSec = hourHit ? Math.max(30, Math.ceil((oldestHour + 3600e3 - now) / 1000)) : 0;
  return {
    preset: safety.preset,
    autoResume: safety.autoResume,
    hourCount,
    hourCap: safety.hourCap,
    dayCount,
    dayCap: safety.dayCap,
    batchCap: safety.batchCap,
    minDelaySec: safety.minDelaySec,
    maxDelaySec: safety.maxDelaySec,
    waveEvery: safety.waveEvery,
    waveRestMin: safety.waveRestMin,
    waveRestMax: safety.waveRestMax,
    hourWaitSec,
    canUnfollow: !hourHit && !dayHit
  };
}

async function setScanState(patch) {
  const { mutualScanState = IDLE_SCAN } = await chrome.storage.local.get("mutualScanState");
  const next = Object.assign({}, IDLE_SCAN, mutualScanState, patch);
  await chrome.storage.local.set({ mutualScanState: next });
  return next;
}

async function setQueueState(patch) {
  const { mutualQueueState = IDLE_QUEUE } = await chrome.storage.local.get("mutualQueueState");
  const next = Object.assign({}, IDLE_QUEUE, mutualQueueState, patch);
  await chrome.storage.local.set({ mutualQueueState: next });
  return next;
}

async function removeFromListOnly(handlesInput) {
  const handles = (Array.isArray(handlesInput) ? handlesInput : [handlesInput])
    .map(h => String(h || "").toLowerCase().replace(/^@/, ""))
    .filter(Boolean);
  if (!handles.length) return getQuotaStats();
  const rmSet = new Set(handles);
  const { mutualData } = await chrome.storage.local.get("mutualData");
  if (mutualData && typeof mutualData === "object") {
    await chrome.storage.local.set({
      mutualData: Object.assign({}, mutualData, {
        notFollowingBack: (mutualData.notFollowingBack || []).filter(u => !rmSet.has(String(u?.handle || "").toLowerCase()))
      })
    });
  }
  return getQuotaStats();
}

async function recordUnfollowStamp(handle) {
  const { unfollowStamps = [], mutualData, [SCAN_SESSION_KEY]: session = null } = await chrome.storage.local.get([
    "unfollowStamps",
    "mutualData",
    SCAN_SESSION_KEY
  ]);
  const now = Date.now();
  const list = (Array.isArray(unfollowStamps) ? unfollowStamps : []).filter(t => now - t < 48 * 3600e3);
  list.push(now);
  const patch = { unfollowStamps: list };
  if (handle && mutualData && typeof mutualData === "object") {
    const h = String(handle).toLowerCase().replace(/^@/, "");
    const done = Object.assign({}, mutualData.unfollowedDone || {});
    done[h] = now;
    const targetRec = (mutualData.notFollowingBack || []).find(u => String(u?.handle || "").toLowerCase() === h);
    const wasMutual = targetRec ? targetRec.followsYou === true : false;
    const nextPending = (mutualData.notFollowingBack || []).filter(u => String(u?.handle || "").toLowerCase() !== h);
    const nextScanned = Math.max(0, (Number(mutualData.scannedCount || mutualData.followingCount) || 0) - 1);
    const nextFollowing = Math.max(nextScanned, Math.max(0, (Number(mutualData.followingCount) || 0) - 1));
    const rawMutual = Math.max(0, (Number(mutualData.mutualCount) || 0) - (wasMutual ? 1 : 0));
    patch.mutualData = Object.assign({}, mutualData, {
      unfollowedDone: done,
      notFollowingBack: nextPending,
      scannedCount: nextScanned,
      followingCount: nextFollowing,
      mutualCount: Math.min(rawMutual, nextFollowing)
    });
    if (session && session.seen && Object.prototype.hasOwnProperty.call(session.seen, h)) {
      const nextSeen = Object.assign({}, session.seen);
      delete nextSeen[h];
      patch[SCAN_SESSION_KEY] = Object.assign({}, session, { seen: nextSeen, updatedAt: now });
    }
  }
  await chrome.storage.local.set(patch);
  return getQuotaStats();
}

function waitTabComplete(tabId, timeoutMs = 20000) {
  return new Promise(resolve => {
    let done = false;
    const timer = setTimeout(() => {
      if (!done) { done = true; chrome.tabs.onUpdated.removeListener(onUpd); resolve(false); }
    }, timeoutMs);
    const onUpd = (id, info) => {
      if (id === tabId && info.status === "complete") {
        if (!done) { done = true; clearTimeout(timer); chrome.tabs.onUpdated.removeListener(onUpd); resolve(true); }
      }
    };
    chrome.tabs.onUpdated.addListener(onUpd);
  });
}

async function unfollowOneSmart(handle, preferredTabId = null) {
  const clean = String(handle || "").trim().replace(/^@/, "").toLowerCase();
  if (!clean) return { ok: false, error: "用户名无效" };

  const quota = await getQuotaStats();
  if (!quota.canUnfollow) {
    const why = quota.dayCap > 0 && quota.dayCount >= quota.dayCap
      ? `今日已达上限 ${quota.dayCount}/${quota.dayCap}（明日 0 点重置，或在设置调整）`
      : `本小时已达 ${quota.hourCount}/${quota.hourCap}，请歇 ${Math.ceil(quota.hourWaitSec / 60)} 分钟`;
    return { ok: false, quotaHit: true, error: why, quota };
  }

  if (preferredTabId) {
    try {
      const live = await chrome.tabs.sendMessage(preferredTabId, { type: "tryInlineUnfollow", handle: clean });
      if (live && live.found) {
        if (live.ok) {
          const nextQ = live.already ? await removeFromListOnly(clean) : await recordUnfollowStamp(clean);
          return { ok: true, already: !!live.already, quota: nextQ };
        }
        return Object.assign({}, live, { quota });
      }
    } catch (e) {}
  }

  try {
    const targetUrl = `https://x.com/${clean}`;
    const { tabId: wId, reused } = await ensureWorkerTabAlive(targetUrl);
    let navigated = !reused;

    if (reused) {
      try {
        const navRes = await chrome.tabs.sendMessage(wId, { type: "spaNavigateProfile", handle: clean });
        if (navRes && navRes.ok) navigated = true;
      } catch (e) {}
      if (!navigated) {
        await chrome.tabs.update(wId, { url: targetUrl });
        await waitTabComplete(wId, 18000);
        await sleep(900);
      }
    }

    const res = await chrome.tabs.sendMessage(wId, { type: "execProfileUnfollow", handle: clean });
    if (res && res.ok) {
      const nextQ = res.already ? await removeFromListOnly(clean) : await recordUnfollowStamp(clean);
      return { ok: true, already: !!res.already, quota: nextQ };
    }
    return Object.assign({}, res || { ok: false, error: "目标页面未响应" }, { quota });
  } catch (e) {
    return { ok: false, error: e?.message || "打开目标主页失败", quota };
  }
}

async function runBatchQueueBg(handles, preferredTabId) {
  if (queueActive) return;
  queueActive = true;
  queueCancelFlag = false;
  queuePreferredTabId = preferredTabId || null;
  queueRunToken++;
  const myToken = queueRunToken;
  const isCancelled = () => queueCancelFlag || myToken !== queueRunToken;
  startKeepAliveAlarm();
  if (queuePreferredTabId) await markNotDiscardable(queuePreferredTabId);

  try {
    const quota = await getQuotaStats();
    const limit = quota.batchCap > 0 ? Math.min(handles.length, quota.batchCap) : handles.length;
    const targets = handles.slice(0, limit);
    let doneCnt = 0;
    let waveCounter = 0;
    let splashFails = 0;
    let revertFails = 0;

    for (let i = 0; i < targets.length; i++) {
      if (isCancelled()) {
        await setQueueState({ running: false, done: doneCnt, total: limit, message: `已停止，本次取关 ${doneCnt} 人`, kind: "warn" });
        return;
      }
      const h = String(targets[i] || "").toLowerCase().replace(/^@/, "");
      if (!h) continue;
      const [{ mutualData: latestData }, wlSet] = await Promise.all([
        chrome.storage.local.get("mutualData"),
        getWhitelistSet()
      ]);
      if (wlSet.has(h) || latestData?.unfollowedDone?.[h]) {
        await removeFromListOnly(h);
        continue;
      }
      setClearBadge(doneCnt > 0 ? String(doneCnt) : "清", "#d97706");
      await setQueueState({ running: true, done: doneCnt, total: limit, message: `清理中 ${i + 1}/${limit} · @${h}`, kind: "info" });
      const res = await unfollowOneSmart(h, preferredTabId);
      if (isCancelled()) {
        if (myToken === queueRunToken) {
          const totalDone = doneCnt + (res?.ok && !res?.already ? 1 : 0);
          await setQueueState({ running: false, done: totalDone, total: limit, message: `已停止，本次取关 ${totalDone} 人`, kind: "warn" });
        }
        return;
      }
      if (res.rateLimited) {
        const msg = `触发 X 限制已急停（${res.error}），建议歇 24 小时`;
        await setQueueState({ running: false, done: doneCnt, total: limit, message: msg, kind: "err" });
        await notifyClearAlert(`${APP_NAME} 风控急停`, msg, true);
        return;
      }
      if (res.quotaHit) {
        await setQueueState({ running: false, done: doneCnt, total: limit, message: res.error, kind: "warn" });
        return;
      }
      if (res.splashStuck) {
        splashFails++;
        if (splashFails >= 2) {
          const msg = "X 页面连续卡黑屏（临时限流），已自动停止，请歇 15–30 分钟再试";
          await setQueueState({ running: false, done: doneCnt, total: limit, message: msg, kind: "err" });
          await notifyClearAlert(`${APP_NAME} 已暂停`, msg, true);
          return;
        }
        await setQueueState({ running: true, done: doneCnt, total: limit, message: "页面加载偏慢，冷却 6 秒后继续下一位…", kind: "warn" });
        await sleep(6000);
        continue;
      }
      if (res.reverted) {
        revertFails++;
        if (revertFails >= 2) {
          const msg = "X 连续回滚取关（临时限流），已自动停止，列表未误删，请歇 15–30 分钟再试";
          await setQueueState({ running: false, done: doneCnt, total: limit, message: msg, kind: "err" });
          await notifyClearAlert(`${APP_NAME} 已停止`, msg, true);
          return;
        }
        await setQueueState({ running: true, done: doneCnt, total: limit, message: `@${h} 被回滚，保留在列表，5 秒后继续…`, kind: "warn" });
        await sleep(5000);
        continue;
      }
      if (res.ok) {
        doneCnt++;
        waveCounter++;
        splashFails = 0;
        revertFails = 0;
      }
      if (i + 1 < targets.length && !isCancelled()) {
        const qNow = res.quota || quota;
        // 波浪自然休整：每清满一定人数自动短歇，避开高频连发检测
        if (qNow.waveEvery > 0 && waveCounter >= qNow.waveEvery) {
          waveCounter = 0;
          const restSec = randInt(qNow.waveRestMin || 15, qNow.waveRestMax || 30);
          for (let r = restSec; r > 0; r--) {
            if (isCancelled()) break;
            await setQueueState({
              running: true,
              done: doneCnt,
              total: limit,
              message: `已清 ${doneCnt}/${limit} · 波浪休整 ${r}s 后继续`,
              kind: "info"
            });
            await sleep(950 + Math.floor(Math.random() * 120));
          }
          continue;
        }
        const waitSec = randInt(qNow.minDelaySec || 2, qNow.maxDelaySec || 4);
        for (let r = waitSec; r > 0; r--) {
          if (isCancelled()) break;
          await setQueueState({
            running: true,
            done: doneCnt,
            total: limit,
            message: `已清 ${doneCnt}/${limit} · ${r}s 后 @${targets[i + 1]}`,
            kind: "info"
          });
          await sleep(880 + Math.floor(Math.random() * 240));
        }
      }
    }
    if (myToken === queueRunToken) {
      await setQueueState({
        running: false,
        done: doneCnt,
        total: limit,
        message: isCancelled()
          ? `已停止，本次取关 ${doneCnt} 人`
          : (doneCnt > 0 ? `本批清理完成，共取关 ${doneCnt} 人` : ""),
        kind: isCancelled() ? "warn" : "ok"
      });
      if (!isCancelled() && doneCnt >= 5) {
        await notifyClearAlert(`${APP_NAME} 清理完成`, `已安全取关 ${doneCnt} 位账号。`, false);
      }
    }
  } finally {
    if (myToken === queueRunToken) {
      queueActive = false;
      queuePreferredTabId = null;
      const [{ xmcAlertUnread }, { mutualScanState = IDLE_SCAN }] = await Promise.all([
        chrome.storage.local.get("xmcAlertUnread").catch(() => ({})),
        chrome.storage.local.get("mutualScanState").catch(() => ({}))
      ]);
      if (!xmcAlertUnread) {
        if (mutualScanState?.waitingReset && mutualScanState?.autoResume) {
          setClearBadge("等", "#d97706");
        } else {
          setClearBadge("", "#d97706");
        }
      }
      await closeWorkerTab();
      await clearKeepAliveAlarmIfIdle();
    }
  }
}

async function startScanFlow(tabId, manualHandle = "", opts = {}) {
  const fresh = !!opts.fresh;
  const isAutoResume = !!opts.isAutoResume;
  await clearAutoResumeAlarm();

  if (queueActive) {
    queueCancelFlag = true;
    queueRunToken++;
    queueActive = false;
  }
  await setQueueState({ running: false, message: "" });
  if (fresh) {
    await chrome.storage.local.remove(SCAN_SESSION_KEY).catch(() => {});
  }

  const { mutualData = EMPTY_DATA } = await chrome.storage.local.get("mutualData");
  const isProtectedXTab = u => /\/(i\/spaces|spaces|i\/broadcasts|messages|notifications\/mentions|compose)(\/|\?|$)/i.test(String(u || ""));
  let targetTabId = tabId;
  let tab = null;
  if (targetTabId) {
    try { tab = await chrome.tabs.get(targetTabId); } catch (e) {}
  }
  if (!tab || !/^https:\/\/(x\.com|twitter\.com)\//i.test(tab.url || "") || isProtectedXTab(tab.url)) {
    const xTabs = await chrome.tabs.query({ url: ["https://x.com/*", "https://twitter.com/*"] });
    const safeTabs = (xTabs || []).filter(t => !isProtectedXTab(t.url));
    tab = safeTabs.find(t => /\/following(?:\?|$)/i.test(t.url || "")) || safeTabs[0] || null;
  }

  let handle = String(manualHandle || "").trim().replace(/^@/, "").toLowerCase();
  if (!handle && tab) {
    try {
      const det = await chrome.tabs.sendMessage(tab.id, { type: "detectMyHandle" });
      if (det?.handle) handle = det.handle;
    } catch (e) {}
  }
  if (!handle && mutualData?.myHandle) handle = String(mutualData.myHandle).toLowerCase();

  if (!handle) {
    await setScanState({ scanning: false, waitingReset: false, message: "未识别到账号，请点顶部账号名填写 @用户名", kind: "warn" });
    return { ok: false, error: "未识别到账号，请点顶部账号名填写 @用户名" };
  }

  const targetUrl = `https://x.com/${handle}/following`;
  if (!tab) {
    tab = await chrome.tabs.create({ url: targetUrl, active: !isAutoResume });
    targetTabId = tab.id;
    await markNotDiscardable(targetTabId);
    startKeepAliveAlarm();
    await setScanState({ scanning: true, waitingReset: false, resetAt: 0, tabId: targetTabId, message: `正在打开 /${handle}/following…`, kind: "info" });
    await waitTabComplete(targetTabId, 20000);
    await sleep(1600);
  } else {
    targetTabId = tab.id;
    await markNotDiscardable(targetTabId);
    startKeepAliveAlarm();
    const onFollowing = /^https:\/\/(x\.com|twitter\.com)\/[A-Za-z0-9_]+\/following(?:\?|$)/i.test(tab.url || "") &&
      (tab.url || "").toLowerCase().includes(`/${handle}/following`);
    if (!onFollowing) {
      await setScanState({ scanning: true, waitingReset: false, resetAt: 0, tabId: targetTabId, message: `正在前往 /${handle}/following…`, kind: "info" });
      await chrome.tabs.update(targetTabId, { url: targetUrl });
      await waitTabComplete(targetTabId, 20000);
      await sleep(1600);
    } else {
      let needReload = false;
      try {
        const hk = await chrome.tabs.sendMessage(targetTabId, { type: "checkHookReady" });
        if (!hk || !hk.injected || !hk.ready) needReload = true;
      } catch (e) {
        needReload = true;
      }
      if (needReload) {
        await setScanState({ scanning: true, waitingReset: false, resetAt: 0, tabId: targetTabId, message: "正在刷新关注页以启用接口直读…", kind: "info" });
        await chrome.tabs.reload(targetTabId);
        await waitTabComplete(targetTabId, 20000);
        await sleep(1600);
      } else {
        await setScanState({ scanning: true, waitingReset: false, resetAt: 0, tabId: targetTabId, message: isAutoResume ? "冷却结束，正在自动续扫…" : "准备扫描关注列表…", kind: "info" });
      }
    }
  }

  try {
    setClearBadge("扫", "#d97706");
    await chrome.tabs.sendMessage(targetTabId, { type: "startFollowingScan", handle, fresh, isAutoResume });
    return { ok: true, tabId: targetTabId, handle };
  } catch (e) {
    setClearBadge("", "#d97706");
    await setScanState({ scanning: false, waitingReset: false, message: "页面尚未就绪，请再点一次扫描", kind: "warn" });
    return { ok: false, error: "页面尚未就绪，请再点一次扫描" };
  }
}

async function getActiveSessionSummary() {
  try {
    const { [SCAN_SESSION_KEY]: s = null } = await chrome.storage.local.get(SCAN_SESSION_KEY);
    if (!s || !s.cursor || /^0\|/.test(s.cursor)) return null;
    if (Date.now() - (Number(s.updatedAt) || 0) >= RESUME_TTL_MS) return null;
    return {
      handle: s.handle || "",
      scanned: s.seen ? Object.keys(s.seen).length : 0,
      totalHint: Number(s.totalHint) || 0,
      updatedAt: Number(s.updatedAt) || 0
    };
  } catch (e) {
    return null;
  }
}

chrome.runtime.onInstalled.addListener(async () => {
  const { mutualSafety } = await chrome.storage.sync.get("mutualSafety");
  await chrome.storage.sync.set({ mutualSafety: normalizeSafety(mutualSafety) });

  const { mutualData } = await chrome.storage.local.get("mutualData");
  if (!mutualData || (mutualData.scanVer !== 2 && mutualData.scanVer !== 3)) {
    await chrome.storage.local.set({
      mutualData: Object.assign({}, EMPTY_DATA, {
        myHandle: mutualData?.myHandle || "",
        unfollowedDone: mutualData?.unfollowedDone || {}
      })
    });
  } else {
    const done = mutualData.unfollowedDone || {};
    // 升级后立刻用新算法重算存量列表的中文判定，自动救回被旧版误判的中文账号（如含「・」「の」颜文字的昵称）
    const cleaned = [];
    for (const u of (mutualData.notFollowingBack || [])) {
      if (!u || !u.handle || done[String(u.handle).toLowerCase()]) continue;
      const nextU = Object.assign({}, u);
      if (nextU.isChinese === false && isChineseAccountBg(nextU.name, nextU.bio, nextU.loc)) {
        nextU.isChinese = true;
      }
      if (nextU.followsYou === true && nextU.verified === true && nextU.isChinese !== false) {
        continue;
      }
      cleaned.push(nextU);
    }
    const fCnt = Math.max(0, Number(mutualData.followingCount) || 0);
    const nbCnt = cleaned.filter(u => u.followsYou !== true).length;
    const fixedMutual = Math.min(Math.max(0, Number(mutualData.mutualCount) || 0), Math.max(0, fCnt - nbCnt));
    await chrome.storage.local.set({
      mutualData: Object.assign({}, EMPTY_DATA, mutualData, {
        scanVer: 3,
        mutualCount: fixedMutual,
        notBackCount: nbCnt,
        nonVerifiedCount: cleaned.filter(u => !u.verified).length,
        nonChineseCount: cleaned.filter(u => u.isChinese === false).length,
        notFollowingBack: cleaned
      })
    });
  }
  await clearAutoResumeAlarm();
  await chrome.storage.local.set({ mutualScanState: IDLE_SCAN, mutualQueueState: IDLE_QUEUE });
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === "mutualGetState") {
    Promise.all([
      chrome.storage.local.get({ mutualData: EMPTY_DATA, mutualScanState: IDLE_SCAN, mutualQueueState: IDLE_QUEUE, xmcWhitelist: [] }),
      getQuotaStats(),
      getActiveSessionSummary()
    ]).then(async ([loc, quota, checkpoint]) => {
      let qState = Object.assign({}, IDLE_QUEUE, loc.mutualQueueState || {});
      if (qState.running && !queueActive) {
        qState = Object.assign({}, qState, { running: false, message: "" });
        await chrome.storage.local.set({ mutualQueueState: qState });
      }
      const wlArr = (Array.isArray(loc.xmcWhitelist) ? loc.xmcWhitelist : [])
        .map(h => String(h || "").toLowerCase().replace(/^@/, ""))
        .filter(Boolean);
      const wlSet = new Set(wlArr);
      const data = Object.assign({}, EMPTY_DATA, loc.mutualData || {});
      if (wlSet.size && Array.isArray(data.notFollowingBack)) {
        data.notFollowingBack = data.notFollowingBack.filter(u => u && u.handle && !wlSet.has(String(u.handle).toLowerCase()));
      }
      const scState = Object.assign({}, IDLE_SCAN, loc.mutualScanState || {});
      // 若等待续扫的倒计时已过期且未开启自动续扫，清理 waitingReset 标记但保留 checkpoint
      if (scState.waitingReset && !scState.autoResume && scState.resetAt > 0 && Date.now() >= scState.resetAt) {
        scState.waitingReset = false;
        scState.message = checkpoint ? `接口冷却已结束，点「继续扫描」可接着扫` : "";
        scState.kind = "ok";
        await chrome.storage.local.set({ mutualScanState: scState });
      }
      sendResponse({
        ok: true,
        data,
        scan: scState,
        queue: qState,
        quota,
        whitelist: wlArr,
        checkpoint
      });
    }).catch(e => sendResponse({ ok: false, error: e?.message || String(e) }));
    return true;
  }

  if (msg?.type === "clearAlertBadge") {
    chrome.storage.local.set({ xmcAlertUnread: false }).then(async () => {
      const { mutualScanState = IDLE_SCAN } = await chrome.storage.local.get("mutualScanState");
      if (!queueActive && !mutualScanState?.scanning) {
        setClearBadge(mutualScanState?.waitingReset && mutualScanState?.autoResume ? "等" : "", "#d97706");
      }
      sendResponse({ ok: true });
    });
    return true;
  }

  if (msg?.type === "mutualDismissBanner") {
    (async () => {
      const [{ mutualScanState = IDLE_SCAN }, { mutualQueueState = IDLE_QUEUE }] = await Promise.all([
        chrome.storage.local.get("mutualScanState"),
        chrome.storage.local.get("mutualQueueState")
      ]);
      if (!mutualScanState.scanning && !mutualScanState.waitingReset && mutualScanState.message) {
        await setScanState({ message: "" });
      }
      if (!mutualQueueState.running && mutualQueueState.message) {
        await setQueueState({ message: "" });
      }
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (msg?.type === "mutualSaveHandle") {
    (async () => {
      const h = String(msg.handle || "").trim().replace(/^@/, "").toLowerCase();
      const { mutualData = EMPTY_DATA } = await chrome.storage.local.get("mutualData");
      await chrome.storage.local.set({
        mutualData: Object.assign({}, EMPTY_DATA, mutualData, { myHandle: h })
      });
      sendResponse({ ok: true, handle: h });
    })();
    return true;
  }

  if (msg?.type === "mutualAddWhitelist") {
    (async () => {
      const h = String(msg.handle || "").trim().replace(/^@/, "").toLowerCase();
      if (!h) { sendResponse({ ok: false }); return; }
      const wlSet = await getWhitelistSet();
      wlSet.add(h);
      const wlArr = [...wlSet].slice(0, 3000);
      await chrome.storage.local.set({ xmcWhitelist: wlArr });
      await removeFromListOnly(h);
      sendResponse({ ok: true, whitelist: wlArr });
    })();
    return true;
  }

  if (msg?.type === "mutualAddWhitelistBatch") {
    (async () => {
      const handles = (Array.isArray(msg.handles) ? msg.handles : [])
        .map(h => String(h || "").trim().replace(/^@/, "").toLowerCase())
        .filter(Boolean);
      if (!handles.length) { sendResponse({ ok: false }); return; }
      const wlSet = await getWhitelistSet();
      handles.forEach(h => wlSet.add(h));
      const wlArr = [...wlSet].slice(0, 3000);
      await chrome.storage.local.set({ xmcWhitelist: wlArr });
      await removeFromListOnly(handles);
      sendResponse({ ok: true, added: handles.length, whitelist: wlArr });
    })();
    return true;
  }

  if (msg?.type === "mutualRemoveWhitelist") {
    (async () => {
      const h = String(msg.handle || "").trim().replace(/^@/, "").toLowerCase();
      const wlSet = await getWhitelistSet();
      wlSet.delete(h);
      const wlArr = [...wlSet];
      await chrome.storage.local.set({ xmcWhitelist: wlArr });
      sendResponse({ ok: true, whitelist: wlArr });
    })();
    return true;
  }

  if (msg?.type === "mutualClearWhitelist") {
    chrome.storage.local.set({ xmcWhitelist: [] }).then(() => sendResponse({ ok: true, whitelist: [] }));
    return true;
  }

  if (msg?.type === "mutualExportConfig") {
    Promise.all([
      getSafety(),
      chrome.storage.local.get({ xmcWhitelist: [] })
    ]).then(([safety, loc]) => {
      sendResponse({
        ok: true,
        payload: {
          app: APP_NAME,
          version: "3.1.0",
          exportedAt: new Date().toISOString(),
          safety,
          whitelist: Array.isArray(loc.xmcWhitelist) ? loc.xmcWhitelist : []
        }
      });
    }).catch(e => sendResponse({ ok: false, error: e?.message || String(e) }));
    return true;
  }

  if (msg?.type === "mutualImportConfig") {
    (async () => {
      try {
        const inc = msg.payload || {};
        let importedWl = 0;
        if (Array.isArray(inc.whitelist)) {
          const wlSet = await getWhitelistSet();
          const before = wlSet.size;
          inc.whitelist.forEach(h => {
            const c = String(h || "").trim().replace(/^@/, "").toLowerCase();
            if (/^[a-z0-9_]{1,15}$/.test(c)) wlSet.add(c);
          });
          const wlArr = [...wlSet].slice(0, 3000);
          importedWl = wlArr.length - before;
          await chrome.storage.local.set({ xmcWhitelist: wlArr });
          await removeFromListOnly(wlArr);
        }
        if (inc.safety && typeof inc.safety === "object") {
          const next = normalizeSafety(inc.safety);
          await chrome.storage.sync.set({ mutualSafety: next });
        }
        sendResponse({ ok: true, importedWl, quota: await getQuotaStats() });
      } catch (e) {
        sendResponse({ ok: false, error: "配置文件格式不正确" });
      }
    })();
    return true;
  }

  if (msg?.type === "mutualSaveSafety") {
    (async () => {
      const cur = await getSafety();
      const inc = msg.safety || {};
      const next = normalizeSafety(Object.assign({}, cur, inc));
      await chrome.storage.sync.set({ mutualSafety: next });
      // 如果当前正处于冷却等待中，同步更新自动续扫闹钟状态
      const { mutualScanState = IDLE_SCAN } = await chrome.storage.local.get("mutualScanState");
      if (mutualScanState?.waitingReset && mutualScanState.resetAt > Date.now()) {
        if (next.autoResume) {
          chrome.alarms.create(RESUME_ALARM_NAME, { when: mutualScanState.resetAt });
          setClearBadge("等", "#d97706");
        } else {
          await clearAutoResumeAlarm();
          if (!queueActive) setClearBadge("", "#d97706");
        }
        await setScanState({ autoResume: next.autoResume });
      }
      sendResponse({ ok: true, quota: await getQuotaStats() });
    })();
    return true;
  }

  if (msg?.type === "mutualStartScan") {
    startScanFlow(msg.tabId, msg.handle, { fresh: !!msg.fresh, isAutoResume: false })
      .then(r => sendResponse(r))
      .catch(e => sendResponse({ ok: false, error: e?.message || String(e) }));
    return true;
  }

  if (msg?.type === "mutualStopScan") {
    (async () => {
      await clearAutoResumeAlarm();
      const { mutualScanState = IDLE_SCAN } = await chrome.storage.local.get("mutualScanState");
      if (mutualScanState.tabId) {
        try { await chrome.tabs.sendMessage(mutualScanState.tabId, { type: "stopFollowingScan" }); } catch (e) {}
      }
      if (!queueActive) setClearBadge("", "#d97706");
      await setScanState({ scanning: false, waitingReset: false, resetAt: 0, message: "正在停止并保存进度…", kind: "warn" });
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (msg?.type === "mutualCancelAutoResume") {
    (async () => {
      await clearAutoResumeAlarm();
      if (msg.clearCheckpoint) {
        await chrome.storage.local.remove(SCAN_SESSION_KEY).catch(() => {});
      }
      if (!queueActive) setClearBadge("", "#d97706");
      await setScanState({
        waitingReset: false,
        resetAt: 0,
        message: msg.clearCheckpoint ? "" : "已暂停自动续扫，进度已保留，随时可点「继续扫描」",
        kind: "info"
      });
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (msg?.type === "mutualScanCooldown") {
    (async () => {
      const safety = await getSafety();
      const resetAtMs = Math.max(Date.now() + 10000, Number(msg.resetAtMs) || (Date.now() + 15 * 60e3));
      const { mutualScanState = IDLE_SCAN } = await chrome.storage.local.get("mutualScanState");
      const savedTabId = sender?.tab?.id || mutualScanState?.tabId || null;
      await clearAutoResumeAlarm();
      if (safety.autoResume) {
        try { chrome.alarms.create(RESUME_ALARM_NAME, { when: resetAtMs }); } catch (e) {}
        if (!queueActive) setClearBadge("等", "#d97706");
      } else {
        if (!queueActive) setClearBadge("", "#d97706");
      }
      await setScanState({
        scanning: false,
        waitingReset: true,
        resetAt: resetAtMs,
        autoResume: safety.autoResume,
        proactive: !!msg.proactive,
        resumeHandle: String(msg.handle || ""),
        tabId: savedTabId,
        scanned: Number(msg.scanned) || 0,
        totalHint: Number(msg.totalHint) || 0,
        notBack: Number(msg.notBack) || 0,
        message: "",
        kind: "warn"
      });
      await clearKeepAliveAlarmIfIdle();
      sendResponse({ ok: true, autoResume: safety.autoResume, resetAt: resetAtMs });
    })();
    return true;
  }

  if (msg?.type === "mutualScanCompleted") {
    (async () => {
      await clearAutoResumeAlarm();
      if (!queueActive) setClearBadge("", "#d97706");
      if (msg.usedMultiRound) {
        await notifyClearAlert(
          `${APP_NAME} 全量扫描完成`,
          `共扫描 ${msg.scanned || 0} 位关注，筛出 ${msg.notBack || 0} 位待清理账号。`,
          false
        );
      }
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (msg?.type === "mutualScanProgress") {
    const patch = msg.patch || {};
    setScanState(patch).then(async next => {
      if (next.scanning) {
        startKeepAliveAlarm();
        setClearBadge("扫", "#d97706");
        if (next.tabId) await markNotDiscardable(next.tabId);
      } else {
        if (!queueActive && !(next.waitingReset && next.autoResume)) {
          setClearBadge("", "#d97706");
        }
        await clearKeepAliveAlarmIfIdle();
      }
      sendResponse({ ok: true });
    });
    return true;
  }

  if (msg?.type === "mutualUnfollowOne") {
    unfollowOneSmart(msg.handle, msg.tabId)
      .then(async r => {
        if (!queueActive) await closeWorkerTab();
        sendResponse(r);
      })
      .catch(async e => {
        if (!queueActive) await closeWorkerTab();
        sendResponse({ ok: false, error: e?.message || String(e) });
      });
    return true;
  }

  if (msg?.type === "mutualRemoveOne") {
    removeFromListOnly(msg.handle)
      .then(quota => sendResponse({ ok: true, quota }))
      .catch(e => sendResponse({ ok: false, error: e?.message || String(e) }));
    return true;
  }

  if (msg?.type === "mutualStartQueue") {
    const handles = Array.isArray(msg.handles) ? msg.handles.filter(Boolean) : [];
    if (!handles.length) { sendResponse({ ok: false, error: "未勾选任何账号" }); return false; }
    if (queueActive) { sendResponse({ ok: false, error: "取关队列已在运行" }); return false; }
    runBatchQueueBg(handles, msg.tabId || null);
    sendResponse({ ok: true });
    return false;
  }

  if (msg?.type === "mutualStopQueue") {
    queueCancelFlag = true;
    queueRunToken++;
    queueActive = false;
    queuePreferredTabId = null;
    closeWorkerTab().catch(() => {});
    clearKeepAliveAlarmIfIdle().catch(() => {});
    setQueueState({ running: false, message: "已停止取关", kind: "warn" })
      .then(() => sendResponse({ ok: true }));
    return true;
  }

  if (msg?.type === "mutualBgSleep") {
    const ms = Math.min(120000, Math.max(10, Number(msg.ms) || 100));
    setTimeout(() => { try { sendResponse({ ok: true }); } catch (e) {} }, ms);
    return true;
  }
});

if (chrome.alarms && chrome.alarms.onAlarm) {
  chrome.alarms.onAlarm.addListener(async alarm => {
    if (alarm?.name === RESUME_ALARM_NAME) {
      const [{ mutualScanState = IDLE_SCAN }, safety, checkpoint] = await Promise.all([
        chrome.storage.local.get("mutualScanState"),
        getSafety(),
        getActiveSessionSummary()
      ]);
      if (!mutualScanState?.waitingReset || mutualScanState?.scanning || !safety.autoResume) {
        return;
      }
      // 如果此时用户正在批量取关，顺延 60 秒再续扫，避免打断取关
      if (queueActive) {
        const deferAt = Date.now() + 60 * 1000;
        chrome.alarms.create(RESUME_ALARM_NAME, { when: deferAt });
        await setScanState({ resetAt: deferAt });
        return;
      }
      await startScanFlow(mutualScanState.tabId, mutualScanState.resumeHandle || checkpoint?.handle || "", {
        fresh: !checkpoint,
        isAutoResume: true
      });
      return;
    }

    if (alarm?.name !== KEEPALIVE_ALARM_NAME) return;
    const { mutualScanState = IDLE_SCAN } = await chrome.storage.local.get("mutualScanState");
    const isScanning = !!mutualScanState?.scanning;
    if (!queueActive && !isScanning) {
      await clearKeepAliveAlarmIfIdle();
      return;
    }
    if (isScanning && mutualScanState.tabId) {
      await markNotDiscardable(mutualScanState.tabId);
      try { await chrome.tabs.sendMessage(mutualScanState.tabId, { type: "xmcHeartbeat" }); } catch (e) {}
    }
    if (queueActive && workerTabId) {
      await markNotDiscardable(workerTabId);
      try { await chrome.tabs.sendMessage(workerTabId, { type: "xmcHeartbeat" }); } catch (e) {}
    }
    if (queueActive && queuePreferredTabId) {
      await markNotDiscardable(queuePreferredTabId);
    }
  });
}

chrome.runtime.onConnect.addListener(port => {
  if (port.name !== "xmc-keepalive") return;
  const iv = setInterval(() => {
    try { port.postMessage({ pong: Date.now() }); } catch (e) { clearInterval(iv); }
  }, 18000);
  port.onDisconnect.addListener(() => clearInterval(iv));
  port.onMessage.addListener(() => {});
});
