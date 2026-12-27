const $ = id => document.getElementById(id);

const PRESET_MAP = {
  fast: { batchCap: 0, hourCap: 0, dayCap: 0, minDelaySec: 2, maxDelaySec: 4, waveEvery: 30, waveRestMin: 15, waveRestMax: 25, desc: "不限上限 · 隔 2–4 秒 · 每清 30 人休整 15–25 秒" },
  steady: { batchCap: 80, hourCap: 120, dayCap: 300, minDelaySec: 3, maxDelaySec: 6, waveEvery: 25, waveRestMin: 20, waveRestMax: 35, desc: "单批 80 / 日上限 300 · 隔 3–6 秒 · 每清 25 人休整" },
  gentle: { batchCap: 30, hourCap: 50, dayCap: 120, minDelaySec: 5, maxDelaySec: 9, waveEvery: 20, waveRestMin: 25, waveRestMax: 45, desc: "单批 30 / 日上限 120 · 隔 5–9 秒 · 低频高保号" }
};

const VERIFIED_SVG = `<svg class="vbadge" viewBox="0 0 24 24" fill="currentColor" aria-label="蓝V"><path d="M22.25 12c0-1.43-.88-2.67-2.19-3.34.46-1.39.2-2.9-.81-3.91s-2.52-1.27-3.91-.81c-.66-1.31-1.91-2.19-3.34-2.19s-2.67.88-3.33 2.19c-1.4-.46-2.91-.2-3.92.81s-1.26 2.52-.8 3.91c-1.31.67-2.2 1.91-2.2 3.34s.89 2.67 2.2 3.34c-.46 1.39-.21 2.9.8 3.91s2.52 1.26 3.91.81c.67 1.31 1.91 2.19 3.34 2.19s2.68-.88 3.34-2.19c1.39.45 2.9.2 3.91-.81s1.27-2.52.81-3.91c1.31-.67 2.19-1.91 2.19-3.34zm-11.71 4.2L6.8 12.46l1.41-1.42 2.26 2.26 4.8-5.23 1.47 1.36-6.2 6.77z"/></svg>`;
const SHIELD_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>`;

let curTabId = null;
let curTheme = "dark";
let stateData = null;
let scanState = null;
let queueState = null;
let quotaState = null;
let checkpointState = null;
let whitelistArr = [];
let detectedHandle = "";

let activeFilter = "all"; // all | notBack | notBlue | notZh
let activeCombo = "none"; // none | nb_nz | nb_nv | nv_nz | all3
let activeSort = "default"; // default | followers_asc | followers_desc
let searchQ = "";
let selectedSet = new Set();
let showSafety = false;
let editingHandle = false;
let renderLimit = 150;
let lastListSig = "";
let localBanner = null; // { text, kind }

function applyTheme(mode) {
  curTheme = mode === "light" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", curTheme);
  if ($("iconSun")) $("iconSun").hidden = curTheme === "light";
  if ($("iconMoon")) $("iconMoon").hidden = curTheme === "dark";
  if ($("themeBtn")) $("themeBtn").title = curTheme === "dark" ? "切换为浅色" : "切换为深色";
}

function fmtTime(ts) {
  if (!ts) return "未扫描";
  const d = new Date(ts);
  const p = n => String(n).padStart(2, "0");
  return `上次 ${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function fmtCountdown(ms) {
  const sec = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function fmtFollowers(n) {
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0) return "";
  if (n >= 100000000) return `${(n / 100000000).toFixed(1).replace(/\.0$/, "")}亿粉`;
  if (n >= 10000) return `${(n / 10000).toFixed(n >= 100000 ? 0 : 1).replace(/\.0$/, "")}万粉`;
  if (n >= 1000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k粉`;
  return `${n}粉`;
}

function esc(str) {
  return String(str || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function getEffectiveHandle() {
  return String(detectedHandle || stateData?.myHandle || "").trim().replace(/^@/, "").toLowerCase();
}

function getAllPendingList() {
  const raw = (stateData && stateData.notFollowingBack) || [];
  const doneMap = (stateData && stateData.unfollowedDone) || {};
  const wlSet = new Set(whitelistArr);
  return raw.filter(u => {
    if (!u || !u.handle) return false;
    const h = String(u.handle).toLowerCase();
    return !doneMap[h] && !wlSet.has(h);
  });
}

function matchesTab(u, flt) {
  if (flt === "notBack") return u.followsYou !== true;
  if (flt === "notBlue") return !u.verified;
  if (flt === "notZh") return u.isChinese === false;
  return true;
}

function matchesCombo(u, combo) {
  const nb = u.followsYou !== true;
  const nv = !u.verified;
  const nz = u.isChinese === false;
  if (combo === "nb_nz") return nb && nz;
  if (combo === "nb_nv") return nb && nv;
  if (combo === "nv_nz") return nv && nz;
  if (combo === "all3") return nb && nv && nz;
  return true;
}

function getFilteredList() {
  const pending = getAllPendingList();
  const q = searchQ.trim().toLowerCase();
  const out = pending.filter(u => {
    if (activeCombo !== "none") {
      if (!matchesCombo(u, activeCombo)) return false;
    } else if (!matchesTab(u, activeFilter)) {
      return false;
    }
    if (q) {
      const hay = `${u.name || ""} ${u.handle || ""} ${u.bio || ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (activeSort === "followers_asc") {
    out.sort((a, b) => {
      const fa = typeof a.followersCount === "number" && a.followersCount >= 0 ? a.followersCount : Number.MAX_SAFE_INTEGER;
      const fb = typeof b.followersCount === "number" && b.followersCount >= 0 ? b.followersCount : Number.MAX_SAFE_INTEGER;
      return fa - fb;
    });
  } else if (activeSort === "followers_desc") {
    out.sort((a, b) => {
      const fa = typeof a.followersCount === "number" && a.followersCount >= 0 ? a.followersCount : -1;
      const fb = typeof b.followersCount === "number" && b.followersCount >= 0 ? b.followersCount : -1;
      return fb - fa;
    });
  } else {
    out.sort((a, b) => {
      const rank = x => {
        const nb = x.followsYou !== true;
        const nv = !x.verified;
        const nz = x.isChinese === false;
        if (nb && (nv || nz)) return 0;
        if (nb) return 1;
        if (nz) return 2;
        return 3;
      };
      const diff = rank(a) - rank(b);
      if (diff !== 0) return diff;
      const fa = typeof a.followersCount === "number" && a.followersCount >= 0 ? a.followersCount : Number.MAX_SAFE_INTEGER;
      const fb = typeof b.followersCount === "number" && b.followersCount >= 0 ? b.followersCount : Number.MAX_SAFE_INTEGER;
      return fa - fb;
    });
  }
  return out;
}

function renderStatusStrip() {
  const box = $("msgBanner");
  const bar = $("stripBar");
  const txt = $("stripTxt");
  const acts = $("stripActions");
  const sc = scanState || {};
  const qu = queueState || {};

  // 1. 临时本地反馈优先
  if (localBanner && localBanner.text) {
    box.hidden = false;
    box.className = `status-strip ${localBanner.kind || "info"}`;
    bar.style.width = "0%";
    txt.textContent = localBanner.text;
    acts.innerHTML = `<button class="strip-close" data-strip="dismissLocal" type="button" title="关闭">×</button>`;
    return;
  }

  // 2. 正在运行的批量取关优先显示
  if (qu.running) {
    box.hidden = false;
    box.className = `status-strip ${qu.kind || "info"}`;
    const pct = qu.total > 0 ? Math.min(100, Math.round((qu.done / qu.total) * 100)) : 0;
    bar.style.width = `${pct}%`;
    txt.textContent = qu.message || "正在清理…";
    acts.innerHTML = "";
    return;
  }

  // 3. 正在扫描优先显示
  if (sc.scanning) {
    box.hidden = false;
    box.className = `status-strip ${sc.kind || "info"}`;
    const scanned = Number(sc.scanned) || 0;
    const total = Number(sc.totalHint) || 0;
    const pct = total > 0 ? Math.min(99, Math.max(4, Math.round((scanned / total) * 100))) : 0;
    bar.style.width = `${pct}%`;
    txt.textContent = sc.message || "扫描中…";
    acts.innerHTML = "";
    return;
  }

  // 4. 冷却倒计时（绝不被已结束的「已停止取关」等旧消息盖掉）
  if (sc.waitingReset && sc.resetAt > 0) {
    const remMs = Math.max(0, sc.resetAt - Date.now());
    const scanned = Number(sc.scanned || checkpointState?.scanned || stateData?.scannedCount) || 0;
    const total = Math.max(scanned, Number(sc.totalHint || checkpointState?.totalHint || stateData?.followingCount) || 0);
    const pct = total > 0 ? Math.min(99, Math.max(4, Math.round((scanned / total) * 100))) : 50;
    const progTxt = total > scanned ? `${scanned}/${total}` : `${scanned}人`;
    const cdTxt = remMs > 0 ? fmtCountdown(remMs) : "即将开始";
    box.hidden = false;
    box.className = "status-strip warn";
    bar.style.width = `${pct}%`;
    if (sc.autoResume) {
      txt.textContent = `已扫 ${progTxt} · 冷却 ${cdTxt} 后自动续扫`;
      txt.title = sc.proactive ? "已提前刹车避开 429 频控，冷却结束将自动续扫" : "遇到 X 接口限流，已保留进度，冷却结束将自动续扫";
      acts.innerHTML = `<button class="strip-act" data-strip="pauseAuto" type="button">暂停续扫</button>`;
    } else {
      txt.textContent = `已扫 ${progTxt} · 接口冷却 ${cdTxt}`;
      txt.title = "点击右侧可开启冷却结束自动续扫";
      acts.innerHTML = `<button class="strip-act" data-strip="enableAuto" type="button">自动续扫</button>`;
    }
    return;
  }

  // 5. 已结束的取关/扫描提示
  const doneMsg = qu.message ? { text: qu.message, kind: qu.kind || "info" }
    : (sc.message ? { text: sc.message, kind: sc.kind || "info" } : null);
  if (doneMsg) {
    box.hidden = false;
    box.className = `status-strip ${doneMsg.kind}`;
    bar.style.width = "0%";
    txt.textContent = doneMsg.text;
    acts.innerHTML = `<button class="strip-close" data-strip="dismissBg" type="button" title="关闭">×</button>`;
    return;
  }

  box.hidden = true;
  bar.style.width = "0%";
  txt.textContent = "";
  acts.innerHTML = "";
}

function renderWhitelist() {
  $("wlCnt").textContent = String(whitelistArr.length);
  $("wlClear").hidden = whitelistArr.length === 0;
  const box = $("wlChips");
  if (!whitelistArr.length) {
    box.innerHTML = `<span style="font-size:11px;color:var(--muted)">点击列表盾牌图标或上方输入用户名，永久保护不想取关的账号</span>`;
    return;
  }
  box.innerHTML = whitelistArr.map(h =>
    `<span class="wl-chip">@${esc(h)}<button type="button" data-unwl="${esc(h)}" title="移出白名单">×</button></span>`
  ).join("");
}

function renderSafetyPanel(q) {
  $("btnSafety").className = showSafety ? "icon-btn on" : "icon-btn";
  $("safetyBox").hidden = !showSafety;
  if (!showSafety) return;

  $("chkAutoResume").checked = q.autoResume !== false;
  const curPreset = q.preset || "fast";
  $("preFast").className = curPreset === "fast" ? "on" : "";
  $("preSteady").className = curPreset === "steady" ? "on" : "";
  $("preGentle").className = curPreset === "gentle" ? "on" : "";
  $("presetHint").textContent = PRESET_MAP[curPreset]?.desc || `自定义 · 间隔 ${q.minDelaySec}–${q.maxDelaySec} 秒 · 每清 ${q.waveEvery || 30} 人波浪休整`;

  if (document.activeElement?.closest("#safetyBox") == null) {
    $("sfBatch").value = q.batchCap;
    $("sfHour").value = q.hourCap;
    $("sfDay").value = q.dayCap;
    $("sfMinD").value = q.minDelaySec;
    $("sfMaxD").value = q.maxDelaySec;
  }
  renderWhitelist();
}

function renderAll(forceList = false) {
  if (!stateData) return;
  const d = stateData;
  const q = quotaState || { preset: "fast", autoResume: true, hourCount: 0, hourCap: 0, dayCount: 0, dayCap: 0, batchCap: 0, minDelaySec: 2, maxDelaySec: 4 };
  const sc = scanState || {};
  const qu = queueState || {};
  const doneMap = d.unfollowedDone || {};
  const pendingAll = getAllPendingList();

  // 顶部账号显示
  const effHandle = getEffectiveHandle();
  if (!editingHandle) {
    $("acctBtn").hidden = false;
    $("inpHandle").hidden = true;
    $("acctBtn").textContent = effHandle ? `@${effHandle}` : "设置账号";
  }
  $("subMeta").textContent = fmtTime(d.lastScanAt);

  // 状态胶囊
  const pill = $("scanTag");
  if (sc.scanning) {
    pill.textContent = "扫描中";
    pill.className = "pill run";
  } else if (qu.running) {
    pill.textContent = "清理中";
    pill.className = "pill run";
  } else if (sc.waitingReset) {
    pill.textContent = "冷却中";
    pill.className = "pill cool";
  } else {
    pill.textContent = d.lastScanAt ? (d.isPartial ? "断点中" : "已同步") : "待机";
    pill.className = "pill";
  }

  // 核心数据
  const scannedVal = sc.scanning ? (sc.scanned || 0) : (Number(d.scannedCount) || Number(d.followingCount) || 0);
  const totalVal = sc.scanning
    ? Math.max(scannedVal, Number(sc.totalHint) || 0)
    : Math.max(scannedVal, Number(d.followingCount) || 0);
  const showFraction = (sc.scanning || d.isPartial) && totalVal > scannedVal && scannedVal > 0;

  $("stNotBack").textContent = String(sc.scanning ? (sc.notBack || 0) : pendingAll.length);
  $("stFollowing").textContent = showFraction ? `${scannedVal}/${totalVal}` : String(totalVal);
  $("lblFollowing").textContent = showFraction ? "已扫/关注" : "当前关注";
  const safeMutual = Math.min(Number(d.mutualCount) || 0, Math.max(scannedVal, totalVal));
  $("stMutual").textContent = String(safeMutual);
  $("stDay").textContent = q.dayCap > 0 ? `${q.dayCount}/${q.dayCap}` : String(q.dayCount || 0);

  // 主扫描按钮（支持断点续扫 / 重头扫）
  const hasCheckpoint = !!(checkpointState && checkpointState.scanned > 0);
  const scanBtn = $("btnScan");
  const freshBtn = $("btnFreshScan");
  if (sc.scanning) {
    scanBtn.textContent = "停止扫描";
    scanBtn.className = "scan-btn stop";
    freshBtn.hidden = true;
  } else if (sc.waitingReset || hasCheckpoint) {
    scanBtn.textContent = sc.waitingReset ? "立即续扫" : "继续扫描";
    scanBtn.className = "scan-btn";
    freshBtn.hidden = false;
  } else {
    scanBtn.textContent = "开始扫描";
    scanBtn.className = "scan-btn";
    freshBtn.hidden = true;
  }

  renderSafetyPanel(q);
  renderStatusStrip();

  // 分类标签计数
  const cntNB = pendingAll.filter(u => u.followsYou !== true).length;
  const cntNV = pendingAll.filter(u => !u.verified).length;
  const cntNZ = pendingAll.filter(u => u.isChinese === false).length;
  $("fltAll").textContent = pendingAll.length ? `全部 ${pendingAll.length}` : "全部";
  $("fltNotBack").textContent = cntNB ? `未回关 ${cntNB}` : "未回关";
  $("fltNotBlue").textContent = cntNV ? `非蓝V ${cntNV}` : "非蓝V";
  $("fltNotZh").textContent = cntNZ ? `非中文 ${cntNZ}` : "非中文";
  const tabMuted = activeCombo !== "none";
  $("fltAll").className = !tabMuted && activeFilter === "all" ? "on" : "";
  $("fltNotBack").className = !tabMuted && activeFilter === "notBack" ? "on" : "";
  $("fltNotBlue").className = !tabMuted && activeFilter === "notBlue" ? "on" : "";
  $("fltNotZh").className = !tabMuted && activeFilter === "notZh" ? "on" : "";

  // 组合筛选下拉实时计数
  const cntNbNz = pendingAll.filter(u => matchesCombo(u, "nb_nz")).length;
  const cntNbNv = pendingAll.filter(u => matchesCombo(u, "nb_nv")).length;
  const cntNvNz = pendingAll.filter(u => matchesCombo(u, "nv_nz")).length;
  const cntAll3 = pendingAll.filter(u => matchesCombo(u, "all3")).length;
  const comboSel = $("selCombo");
  comboSel.options[0].textContent = "组合";
  comboSel.options[1].textContent = `未回+非中 (${cntNbNz})`;
  comboSel.options[2].textContent = `未回+非蓝 (${cntNbNv})`;
  comboSel.options[3].textContent = `非蓝+非中 (${cntNvNz})`;
  comboSel.options[4].textContent = `三项全中 (${cntAll3})`;
  comboSel.value = activeCombo;
  comboSel.className = activeCombo !== "none" ? "sel sel-combo active" : "sel sel-combo";

  const sortSel = $("selSort");
  sortSel.value = activeSort;
  sortSel.className = activeSort !== "default" ? "sel sel-sort active" : "sel sel-sort";

  // 渲染列表（签名防抖，避免 1s 轮询导致滚动抖动与悬停闪烁）
  const list = getFilteredList();
  const visibleSlice = list.slice(0, renderLimit);
  const sig = JSON.stringify([
    d.lastScanAt,
    pendingAll.length,
    list.length,
    visibleSlice.length,
    activeFilter,
    activeCombo,
    activeSort,
    searchQ,
    qu.running ? 1 : 0,
    visibleSlice.map(u => `${u.handle}:${selectedSet.has(String(u.handle).toLowerCase()) ? 1 : 0}:${u.followersCount}`).join(",")
  ]);

  if (forceList || sig !== lastListSig) {
    lastListSig = sig;
    const box = $("userList");
    if (!list.length) {
      const emptyMsg = d.lastScanAt
        ? (pendingAll.length === 0 ? "当前关注列表非常干净，全部为互关蓝V中文账号" : "当前筛选条件下暂无匹配账号")
        : "点击「开始扫描」，自动筛出未回关、非蓝V与非中文账号";
      box.innerHTML = `<div class="empty">${emptyMsg}</div>`;
    } else {
      const rowsHtml = visibleSlice.map(u => {
        const h = String(u.handle).toLowerCase();
        const isDone = !!doneMap[h];
        const followsYou = u.followsYou === true;
        const checked = selectedSet.has(h) && !isDone ? "checked" : "";
        const avaHtml = u.avatar
          ? `<img class="ava" src="${esc(u.avatar)}" loading="lazy">`
          : `<div class="ava"></div>`;
        const fcTxt = fmtFollowers(u.followersCount);
        const reasonTags = `${!followsYou ? `<span class="rtag nb">未回关</span>` : ""}${!u.verified ? `<span class="rtag nv">非蓝V</span>` : ""}${u.isChinese === false ? `<span class="rtag">非中文</span>` : ""}`;
        const tipLines = [`${u.name || h} (@${h})`];
        if (fcTxt) tipLines.push(`粉丝：${fcTxt}`);
        if (u.loc) tipLines.push(`地区：${u.loc}`);
        if (u.bio) tipLines.push(`简介：${u.bio}`);
        const tipAttr = esc(tipLines.join("\n"));
        return `
          <div class="row" data-handle="${esc(h)}">
            <input type="checkbox" class="row-chk" data-h="${esc(h)}" ${checked} ${isDone ? "disabled" : ""}>
            <a class="ava-link" href="https://x.com/${esc(h)}" target="_blank" rel="noopener" title="${tipAttr}">${avaHtml}</a>
            <a class="meta" href="https://x.com/${esc(h)}" target="_blank" rel="noopener" title="${tipAttr}">
              <div class="name-row">
                <span class="name-txt">${esc(u.name || h)}</span>
                ${u.verified ? VERIFIED_SVG : ""}
                ${fcTxt ? `<span class="fcount">${esc(fcTxt)}</span>` : ""}
              </div>
              <div class="sub-row">
                <span class="handle-txt">@${esc(h)}</span>
                <span class="tags">${reasonTags}</span>
              </div>
            </a>
            <div class="row-actions">
              <button class="act-mini" data-wl="${esc(h)}" type="button" title="加入白名单永久保留">${SHIELD_SVG}</button>
              <button class="act-mini" data-rm="${esc(h)}" type="button" title="从列表移出">×</button>
              <button class="unfollow-one" data-unf="${esc(h)}" type="button" ${isDone || qu.running ? "disabled" : ""}>${isDone ? "已清" : "取关"}</button>
            </div>
          </div>`;
      }).join("");
      const moreHtml = list.length > visibleSlice.length
        ? `<button class="load-more" id="btnLoadMore" type="button">展开更多（剩余 ${list.length - visibleSlice.length} 位）</button>`
        : "";
      box.innerHTML = rowsHtml + moreHtml;
    }
  }

  // 底部批处理栏状态
  const selectable = list.filter(u => !doneMap[String(u.handle).toLowerCase()]);
  $("chkAll").checked = selectable.length > 0 && selectable.every(u => selectedSet.has(String(u.handle).toLowerCase()));

  const top50 = selectable.slice(0, 50);
  const top50AllChecked = top50.length > 0 && top50.every(u => selectedSet.has(String(u.handle).toLowerCase()));
  $("btnPick50").disabled = selectable.length === 0;
  $("btnPick50").textContent = top50AllChecked ? "取消前 50" : (selectable.length < 50 ? `选前 ${selectable.length}` : "选前 50");

  const selCount = selectable.filter(u => selectedSet.has(String(u.handle).toLowerCase())).length;
  const wlBatchBtn = $("btnWlBatch");
  wlBatchBtn.hidden = selCount === 0 || qu.running;
  wlBatchBtn.textContent = `保护 (${selCount})`;

  const batchBtn = $("btnBatch");
  if (qu.running) {
    batchBtn.textContent = "停止清理";
    batchBtn.className = "batch-btn stop";
    batchBtn.disabled = false;
  } else {
    batchBtn.textContent = selCount > 0 ? `取关 (${selCount})` : "取关选中";
    batchBtn.className = "batch-btn";
    batchBtn.disabled = selCount === 0;
  }
}

function showToast(text, kind = "ok", ms = 2400) {
  localBanner = { text, kind };
  renderStatusStrip();
  if (ms > 0) {
    setTimeout(() => {
      if (localBanner && localBanner.text === text) {
        localBanner = null;
        renderStatusStrip();
      }
    }, ms);
  }
}

function refresh() {
  chrome.runtime.sendMessage({ type: "mutualGetState" }, res => {
    if (chrome.runtime.lastError || !res?.ok) return;
    stateData = res.data;
    scanState = res.scan;
    queueState = res.queue;
    quotaState = res.quota;
    checkpointState = res.checkpoint || null;
    whitelistArr = Array.isArray(res.whitelist) ? res.whitelist : [];
    if (scanState?.scanning || queueState?.running) localBanner = null;
    const validHandles = new Set(getFilteredList().map(u => String(u.handle).toLowerCase()));
    [...selectedSet].forEach(h => { if (!validHandles.has(String(h).toLowerCase())) selectedSet.delete(h); });
    renderAll();
  });
}

// 顶部账号 inline 编辑
$("acctBtn").onclick = () => {
  editingHandle = true;
  $("acctBtn").hidden = true;
  const inp = $("inpHandle");
  inp.hidden = false;
  const cur = getEffectiveHandle();
  inp.value = cur ? `@${cur}` : "";
  inp.focus();
  inp.select();
};

function commitHandleEdit() {
  if (!editingHandle) return;
  editingHandle = false;
  const raw = ($("inpHandle").value || "").trim().replace(/^@/, "").toLowerCase();
  $("inpHandle").hidden = true;
  $("acctBtn").hidden = false;
  if (raw && /^[a-z0-9_]{1,15}$/.test(raw)) {
    detectedHandle = raw;
    if (stateData) stateData.myHandle = raw;
    chrome.runtime.sendMessage({ type: "mutualSaveHandle", handle: raw }, () => refresh());
  } else {
    renderAll();
  }
}

$("inpHandle").onblur = commitHandleEdit;
$("inpHandle").onkeydown = e => {
  if (e.key === "Enter") commitHandleEdit();
  if (e.key === "Escape") { editingHandle = false; $("inpHandle").hidden = true; $("acctBtn").hidden = false; }
};

$("themeBtn").onclick = () => {
  const next = curTheme === "light" ? "dark" : "light";
  applyTheme(next);
  chrome.storage.sync.set({ xmcThemeMode: next });
};

$("btnSafety").onclick = () => { showSafety = !showSafety; renderAll(); };

$("chkAutoResume").onchange = e => {
  const autoResume = !!e.target.checked;
  chrome.runtime.sendMessage({ type: "mutualSaveSafety", safety: { autoResume } }, res => {
    if (res?.ok) {
      quotaState = res.quota;
      showToast(autoResume ? "已开启冷却后自动续扫" : "已关闭自动续扫（仍保留断点）", "ok", 2000);
      refresh();
    }
  });
};

function selectPreset(key) {
  const p = PRESET_MAP[key];
  if (!p) return;
  const safety = Object.assign({ preset: key, autoResume: $("chkAutoResume").checked }, p);
  chrome.runtime.sendMessage({ type: "mutualSaveSafety", safety }, res => {
    if (res?.ok) {
      quotaState = res.quota;
      $("sfBatch").value = res.quota.batchCap;
      $("sfHour").value = res.quota.hourCap;
      $("sfDay").value = res.quota.dayCap;
      $("sfMinD").value = res.quota.minDelaySec;
      $("sfMaxD").value = res.quota.maxDelaySec;
      showToast(`已切换为「${key === "fast" ? "极速" : key === "steady" ? "稳健" : "温和"}」节奏`, "ok", 1800);
      renderAll();
    }
  });
}

$("preFast").onclick = () => selectPreset("fast");
$("preSteady").onclick = () => selectPreset("steady");
$("preGentle").onclick = () => selectPreset("gentle");

$("sfSave").onclick = () => {
  const safety = {
    preset: "custom",
    autoResume: $("chkAutoResume").checked,
    batchCap: $("sfBatch").value,
    hourCap: $("sfHour").value,
    dayCap: $("sfDay").value,
    minDelaySec: $("sfMinD").value,
    maxDelaySec: $("sfMaxD").value
  };
  chrome.runtime.sendMessage({ type: "mutualSaveSafety", safety }, res => {
    if (res?.ok) {
      quotaState = res.quota;
      showSafety = false;
      showToast("取关设置已保存", "ok", 2000);
      renderAll();
    }
  });
};

// 白名单手动添加 / 移出 / 清空 / 导出 / 导入
function addManualWhitelist() {
  const raw = ($("wlAddInp").value || "").trim().replace(/^@/, "").toLowerCase();
  if (!/^[a-z0-9_]{1,15}$/.test(raw)) {
    showToast("请输入有效的 @用户名", "warn", 2000);
    return;
  }
  $("wlAddInp").value = "";
  chrome.runtime.sendMessage({ type: "mutualAddWhitelist", handle: raw }, res => {
    if (res?.ok) {
      whitelistArr = res.whitelist || [];
      showToast(`已永久保护 @${raw}`, "ok", 1800);
      refresh();
    }
  });
}
$("wlAddBtn").onclick = addManualWhitelist;
$("wlAddInp").onkeydown = e => { if (e.key === "Enter") addManualWhitelist(); };

$("wlChips").addEventListener("click", e => {
  const btn = e.target.closest("[data-unwl]");
  if (!btn) return;
  const h = btn.getAttribute("data-unwl");
  chrome.runtime.sendMessage({ type: "mutualRemoveWhitelist", handle: h }, res => {
    if (res?.ok) {
      whitelistArr = res.whitelist || [];
      renderWhitelist();
    }
  });
});

$("wlClear").onclick = () => {
  chrome.runtime.sendMessage({ type: "mutualClearWhitelist" }, () => {
    whitelistArr = [];
    renderWhitelist();
    showToast("已清空白名单", "info", 1800);
  });
};

$("wlExport").onclick = () => {
  chrome.runtime.sendMessage({ type: "mutualExportConfig" }, res => {
    if (!res?.ok || !res.payload) return;
    const blob = new Blob([JSON.stringify(res.payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const d = new Date();
    const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
    a.href = url;
    a.download = `互关清理配置-${stamp}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    showToast(`已导出 ${res.payload.whitelist?.length || 0} 位白名单与设置`, "ok", 2200);
  });
};

$("wlImport").onclick = () => $("wlFileInp").click();
$("wlFileInp").onchange = e => {
  const file = e.target.files?.[0];
  e.target.value = "";
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const payload = JSON.parse(String(reader.result || "{}"));
      chrome.runtime.sendMessage({ type: "mutualImportConfig", payload }, res => {
        if (res?.ok) {
          showToast(`导入成功，新增白名单 ${res.importedWl || 0} 位`, "ok", 2400);
          refresh();
        } else {
          showToast(res?.error || "导入失败", "warn", 2400);
        }
      });
    } catch (err) {
      showToast("JSON 文件解析失败", "warn", 2400);
    }
  };
  reader.readAsText(file);
};

// 状态条内快捷操作
$("stripActions").addEventListener("click", e => {
  const btn = e.target.closest("[data-strip]");
  if (!btn) return;
  const act = btn.getAttribute("data-strip");
  if (act === "dismissLocal") {
    localBanner = null;
    renderStatusStrip();
  } else if (act === "dismissBg") {
    chrome.runtime.sendMessage({ type: "mutualDismissBanner" }, () => refresh());
  } else if (act === "pauseAuto") {
    chrome.runtime.sendMessage({ type: "mutualCancelAutoResume", clearCheckpoint: false }, () => refresh());
  } else if (act === "enableAuto") {
    chrome.runtime.sendMessage({ type: "mutualSaveSafety", safety: { autoResume: true } }, () => refresh());
  }
});

// 筛选 / 组合 / 排序
function setTabFilter(flt) {
  activeFilter = flt;
  activeCombo = "none";
  renderLimit = 150;
  renderAll(true);
}
$("fltAll").onclick = () => setTabFilter("all");
$("fltNotBack").onclick = () => setTabFilter("notBack");
$("fltNotBlue").onclick = () => setTabFilter("notBlue");
$("fltNotZh").onclick = () => setTabFilter("notZh");

$("selCombo").onchange = e => {
  activeCombo = e.target.value || "none";
  renderLimit = 150;
  renderAll(true);
};
$("selSort").onchange = e => {
  activeSort = e.target.value || "default";
  renderLimit = 150;
  renderAll(true);
};
$("inpSearch").oninput = e => {
  searchQ = e.target.value || "";
  renderLimit = 150;
  renderAll(true);
};

// 扫描按钮
function launchScan(fresh) {
  showToast(fresh ? "正在从头连接关注列表…" : "正在连接关注列表…", "info", 0);
  const handle = getEffectiveHandle();
  chrome.runtime.sendMessage({ type: "mutualStartScan", tabId: curTabId, handle, fresh }, res => {
    if (!res?.ok) {
      showToast(res?.error || "启动扫描失败", "warn", 3200);
    } else {
      localBanner = null;
    }
    refresh();
  });
}

$("btnScan").onclick = () => {
  if (scanState?.scanning) {
    chrome.runtime.sendMessage({ type: "mutualStopScan" }, refresh);
    return;
  }
  const hasCheckpoint = !!(checkpointState && checkpointState.scanned > 0);
  launchScan(!hasCheckpoint && !scanState?.waitingReset);
};

$("btnFreshScan").onclick = () => launchScan(true);

// 批量选择与操作
$("chkAll").onchange = e => {
  const list = getFilteredList();
  const doneMap = stateData?.unfollowedDone || {};
  if (e.target.checked) list.filter(u => !doneMap[String(u.handle).toLowerCase()]).forEach(u => selectedSet.add(String(u.handle).toLowerCase()));
  else list.forEach(u => selectedSet.delete(String(u.handle).toLowerCase()));
  renderAll(true);
};

$("btnPick50").onclick = () => {
  const list = getFilteredList();
  const doneMap = stateData?.unfollowedDone || {};
  const selectable = list.filter(u => !doneMap[String(u.handle).toLowerCase()]);
  const top50 = selectable.slice(0, 50).map(u => String(u.handle).toLowerCase());
  const allChecked = top50.length > 0 && top50.every(h => selectedSet.has(h));
  if (allChecked) top50.forEach(h => selectedSet.delete(h));
  else top50.forEach(h => selectedSet.add(h));
  renderAll(true);
};

$("btnWlBatch").onclick = () => {
  const list = getFilteredList();
  const doneMap = stateData?.unfollowedDone || {};
  const handles = list
    .filter(u => selectedSet.has(String(u.handle).toLowerCase()) && !doneMap[String(u.handle).toLowerCase()])
    .map(u => String(u.handle).toLowerCase());
  if (!handles.length) return;
  handles.forEach(h => selectedSet.delete(h));
  chrome.runtime.sendMessage({ type: "mutualAddWhitelistBatch", handles }, res => {
    if (res?.ok) {
      whitelistArr = res.whitelist || whitelistArr;
      showToast(`已将 ${handles.length} 位账号加入白名单永久保护`, "ok", 2400);
      refresh();
    }
  });
};

$("btnBatch").onclick = () => {
  if (queueState?.running) {
    queueState = Object.assign({}, queueState, { running: false, message: "已停止清理", kind: "warn" });
    renderAll();
    chrome.runtime.sendMessage({ type: "mutualStopQueue" }, () => refresh());
    return;
  }
  const list = getFilteredList();
  const doneMap = stateData?.unfollowedDone || {};
  const handles = list
    .filter(u => selectedSet.has(String(u.handle).toLowerCase()) && !doneMap[String(u.handle).toLowerCase()])
    .map(u => String(u.handle).toLowerCase());
  if (!handles.length) return;
  localBanner = null;
  chrome.runtime.sendMessage({ type: "mutualStartQueue", handles, tabId: curTabId }, res => {
    if (!res?.ok) {
      showToast(res?.error || "启动队列失败", "warn", 2600);
    }
    refresh();
  });
};

// 列表内单行点击
$("userList").addEventListener("click", e => {
  if (e.target.id === "btnLoadMore") {
    renderLimit += 150;
    renderAll(true);
    return;
  }
  const wlBtn = e.target.closest("[data-wl]");
  if (wlBtn) {
    const h = String(wlBtn.getAttribute("data-wl") || "").toLowerCase();
    if (!h) return;
    selectedSet.delete(h);
    if (!whitelistArr.includes(h)) whitelistArr.push(h);
    renderAll(true);
    showToast(`已将 @${h} 加入白名单保护`, "ok", 2000);
    chrome.runtime.sendMessage({ type: "mutualAddWhitelist", handle: h }, () => refresh());
    return;
  }
  const rmBtn = e.target.closest("[data-rm]");
  if (rmBtn) {
    const h = String(rmBtn.getAttribute("data-rm") || "").toLowerCase();
    if (!h) return;
    selectedSet.delete(h);
    if (stateData) {
      stateData.notFollowingBack = (stateData.notFollowingBack || []).filter(u => String(u?.handle || "").toLowerCase() !== h);
      renderAll(true);
    }
    chrome.runtime.sendMessage({ type: "mutualRemoveOne", handle: h }, () => refresh());
    return;
  }
  const unfBtn = e.target.closest("[data-unf]");
  if (unfBtn && !unfBtn.disabled) {
    const h = String(unfBtn.getAttribute("data-unf") || "").toLowerCase();
    unfBtn.disabled = true;
    unfBtn.textContent = "…";
    showToast(`正在取关 @${h}…`, "info", 0);
    chrome.runtime.sendMessage({ type: "mutualUnfollowOne", handle: h, tabId: curTabId }, res => {
      if (res?.ok) {
        selectedSet.delete(h);
        if (stateData) {
          stateData.notFollowingBack = (stateData.notFollowingBack || []).filter(u => String(u?.handle || "").toLowerCase() !== h);
          if (!res.already) {
            stateData.unfollowedDone = Object.assign({}, stateData.unfollowedDone || {}, { [h]: Date.now() });
          }
          renderAll(true);
        }
        showToast(
          res.already
            ? `@${h} 本来就没关注，已移出列表`
            : `已取关 @${h}（今日 ${res.quota?.dayCount || 0}${res.quota?.dayCap > 0 ? "/" + res.quota.dayCap : ""}）`,
          "ok",
          2400
        );
      } else {
        showToast(res?.error || `取关 @${h} 失败`, res?.rateLimited || res?.quotaHit ? "err" : "warn", 3200);
      }
      refresh();
    });
  }
});

$("userList").addEventListener("change", e => {
  if (e.target.classList.contains("row-chk")) {
    const h = String(e.target.getAttribute("data-h") || "").toLowerCase();
    if (e.target.checked) selectedSet.add(h); else selectedSet.delete(h);
    renderAll(true);
  }
});

// 初始化
chrome.storage.sync.get({ xmcThemeMode: "dark" }, s => applyTheme(s.xmcThemeMode));
try {
  chrome.runtime.sendMessage({ type: "clearAlertBadge" }, () => { void chrome.runtime.lastError; });
} catch (e) {}

chrome.tabs.query({ active: true, currentWindow: true }, tabs => {
  curTabId = tabs?.[0]?.id || null;
  if (curTabId && /^https:\/\/(x\.com|twitter\.com)\//i.test(tabs[0]?.url || "")) {
    chrome.tabs.sendMessage(curTabId, { type: "detectMyHandle" }, res => {
      if (!chrome.runtime.lastError && res?.handle) {
        detectedHandle = String(res.handle).toLowerCase();
        renderAll();
      }
    });
  }
  refresh();
});

setInterval(refresh, 1000);
