// 互关清理 · 陈铭 — 页面执行脚本（智能限流刹车、跨轮精准累计与防回滚取关）
(() => {
  if (window.__xmcWorkerLoaded) return;
  window.__xmcWorkerLoaded = true;

  const RATE_LIMIT_RE = /(rate limit|unable to (?:follow|unfollow)|try again later|automated|temporarily restricted|limit exceeded|稍后再试|无法(?:关注|取消关注)|达到限制|可能是自动产生|操作过于频繁|请求受限)/i;
  const SCAN_SESSION_KEY = "xmcScanSession";
  const SCAN_META_KEY = "mutualScanMeta";
  const API_STAMPS_KEY = "xmcApiReqStamps";
  const API_WINDOW_MS = 15 * 60e3;
  const SAFE_WINDOW_REQ_CAP = 44;
  const RESUME_TTL_MS = 6 * 3600e3;

  const SIMPLIFIED_ONLY_RE = /[这们为说对让给关评赞币链创业脑软频录联习验资讯视设计开运营赚钱项实战货涨蓝贴鸡爱妈华陆书买产亲亿仅众优伟传伤伦债储兑兰兴养农净减凑凤凯击划刘则刚删剂剑剧劝办务动劳势协卖卢卫历厉压厌厕厢变叠吗吧呐呗呢咱响哑哗哟哪唤啥啦喂喔么谁觉还经欢谢搞帮进过问样时间发现题应该长记每坚卡费转论丝账员师红陈张杨赵郑孙马邓许吕苏贾阎钟谭邹顾龙赖龚晓阳轩泽诺琪奶柠樱喵爷爸贝铭鹏飞鑫硕]/;
  const CN_LOCATION_RE = /(中国|中國|北京|上海|深圳|广州|廣州|杭州|成都|重庆|重慶|南京|武汉|武漢|西安|苏州|蘇州|香港|台湾|台灣|台北|高雄|澳门|澳門|新加坡|\b(?:china|beijing|shanghai|shenzhen|guangzhou|hangzhou|chengdu|taipei|taiwan|hong\s*kong)\b)/i;
  const JP_KR_LOCATION_RE = /(日本|東京|大阪|京都|福岡|名古屋|北海道|横浜|韓国|서울|대한민국|\b(?:japan|tokyo|osaka|kyoto|korea|seoul)\b)/i;

  const rawSleep = ms => new Promise(r => setTimeout(r, ms));
  const isBgMode = () => document.hidden || !document.hasFocus();
  const scrollMode = () => (isBgMode() ? "instant" : "smooth");
  const randInt = (a, b) => Math.floor(a + Math.random() * (Math.max(a, b) - a + 1));

  let keepAlivePort = null;
  let releaseWebLock = null;
  let scanning = false;
  let scanCancel = false;
  let activeOps = 0;

  function startKeepAlive() {
    if (!releaseWebLock && navigator.locks?.request) {
      try {
        navigator.locks.request("xmc-active-lock", () => new Promise(res => {
          releaseWebLock = () => { releaseWebLock = null; res(); };
        })).catch(() => {});
      } catch (e) {}
    }
    if (keepAlivePort) return;
    try {
      keepAlivePort = chrome.runtime.connect({ name: "xmc-keepalive" });
      keepAlivePort.onMessage.addListener(() => {});
      keepAlivePort.onDisconnect.addListener(() => {
        keepAlivePort = null;
        if (scanning || activeOps > 0) {
          bgSleep(1000).then(() => {
            if ((scanning || activeOps > 0) && !keepAlivePort) startKeepAlive();
          });
        }
      });
    } catch (e) {}
  }

  function stopKeepAliveIfIdle() {
    if (scanning || activeOps > 0) return;
    if (releaseWebLock) { try { releaseWebLock(); } catch (e) {} releaseWebLock = null; }
    if (keepAlivePort) { try { keepAlivePort.disconnect(); } catch (e) {} keepAlivePort = null; }
  }

  async function bgSleep(ms) {
    const dur = Math.max(10, Number(ms) || 0);
    if (!isBgMode() && !scanning && activeOps === 0) return rawSleep(dur);
    try {
      const res = await Promise.race([
        chrome.runtime.sendMessage({ type: "mutualBgSleep", ms: dur }),
        rawSleep(dur + 4000)
      ]);
      if (res?.ok) return;
    } catch (e) {}
    return rawSleep(dur);
  }

  const sleep = ms => (isBgMode() || scanning || activeOps > 0 ? bgSleep(ms) : rawSleep(ms));

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return false;
    const st = getComputedStyle(el);
    return st.display !== "none" && st.visibility !== "hidden";
  }

  async function humanClick(el) {
    if (!el || !el.isConnected) return;
    try {
      const r = el.getBoundingClientRect();
      const cx = Math.round(r.left + r.width / 2 + (Math.random() - 0.5) * Math.min(16, r.width * 0.4));
      const cy = Math.round(r.top + r.height / 2 + (Math.random() - 0.5) * Math.min(10, r.height * 0.4));
      const base = { bubbles: true, cancelable: true, view: window, clientX: cx, clientY: cy };
      el.dispatchEvent(new MouseEvent("mouseover", base));
      el.dispatchEvent(new MouseEvent("mousemove", base));
      await sleep(randInt(25, 65));
      el.dispatchEvent(new PointerEvent("pointerdown", Object.assign({}, base, { buttons: 1 })));
      el.dispatchEvent(new MouseEvent("mousedown", Object.assign({}, base, { buttons: 1 })));
      await sleep(randInt(30, 75));
      el.dispatchEvent(new PointerEvent("pointerup", Object.assign({}, base, { buttons: 0 })));
      el.dispatchEvent(new MouseEvent("mouseup", Object.assign({}, base, { buttons: 0 })));
    } catch (e) {}
    try { el.click(); } catch (e) {}
  }

  function detectMyHandle() {
    const clean = v => String(v || "").trim().replace(/^@/, "").toLowerCase();
    const isReserved = h => !h || /^(home|explore|notifications|messages|search|settings|compose|i|intent|tos|privacy|login|signup)$/i.test(h);

    const profLink = document.querySelector('a[data-testid="AppTabBar_Profile_Link"]');
    if (profLink) {
      const m = (profLink.getAttribute("href") || "").match(/^\/([A-Za-z0-9_]{1,15})(?:\/|$)/);
      if (m && !isReserved(m[1])) return clean(m[1]);
    }
    for (const a of document.querySelectorAll('nav a[href^="/"], header a[href^="/"]')) {
      const label = `${a.getAttribute("aria-label") || ""} ${a.innerText || ""}`;
      if (/(个人资料|Profile|プロフィール|프로필)/i.test(label)) {
        const m = (a.getAttribute("href") || "").match(/^\/([A-Za-z0-9_]{1,15})(?:\/|$)/);
        if (m && !isReserved(m[1])) return clean(m[1]);
      }
    }
    const switcher = document.querySelector('[data-testid="SideNav_AccountSwitcher_Button"]');
    if (switcher) {
      const m = (switcher.innerText || "").match(/@([A-Za-z0-9_]{1,15})/);
      if (m && !isReserved(m[1])) return clean(m[1]);
    }
    const pathM = location.pathname.match(/^\/([A-Za-z0-9_]{1,15})\/(?:following|followers|verified_followers|followers_you_follow)/i);
    if (pathM && !isReserved(pathM[1])) return clean(pathM[1]);
    return "";
  }

  function detectAlertRateLimit() {
    for (const el of document.querySelectorAll('[role="alert"], [data-testid="toast"], [role="dialog"]')) {
      if (!isVisible(el)) continue;
      const txt = (el.innerText || "").replace(/\s+/g, " ").trim();
      if (txt && RATE_LIMIT_RE.test(txt)) return txt.slice(0, 120);
    }
    return "";
  }

  function stripDecorKana(s) {
    let t = String(s || "");
    t = t.replace(/[\u30a0\u30fb\u30fc\u30fd\u30fe\u30ff\u309b-\u309e]/g, " ");
    t = t.replace(/[^\u4e00-\u9fffA-Za-z0-9][ツッノソシへっ][^\u4e00-\u9fffA-Za-z0-9]/g, " ");
    t = t.replace(/([\u4e00-\u9fff\u3400-\u4dbf])の([\u4e00-\u9fff\u3400-\u4dbf])/g, "$1$2");
    return t;
  }

  function isChineseAccount(name, bio, loc = "") {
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
    const hasSimplified = SIMPLIFIED_ONLY_RE.test(combined);

    if (hasSimplified) {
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

  function extractDomBio(cell, name, handle) {
    const raw = String(cell?.innerText || "");
    if (!raw) return "";
    if (/(翻译自|翻譯自|Translated from)/i.test(raw)) return "";
    const lines = raw.split(/\n+/)
      .map(s => s.replace(/\s+/g, " ").trim())
      .filter(s => {
        if (!s) return false;
        if (name && s === name) return false;
        if (handle && s.toLowerCase() === `@${handle}`) return false;
        if (/^(关注了你|關注了你|Follows you|フォローされています|나를 팔로우함|正在关注|Following|关注|回关|取消关注|订阅|Subscribe)$/i.test(s)) return false;
        return true;
      });
    return lines.join(" ").slice(0, 180);
  }

  function getPrimaryRoot() {
    return document.querySelector('[data-testid="primaryColumn"]') || document.querySelector("main") || document;
  }

  function getUserRowElements(root) {
    const scope = root || getPrimaryRoot();
    const legacy = [...scope.querySelectorAll('[data-testid="UserCell"]')].filter(
      el => !el.closest('[data-testid="sidebarColumn"], aside')
    );
    if (legacy.length > 0) return legacy;
    return [...scope.querySelectorAll("section ul > li")].filter(li => {
      if (li.closest('[data-testid="sidebarColumn"], aside, header, nav, [role="dialog"]')) return false;
      const hasProfileLink = [...li.querySelectorAll('a[href^="/"]')].some(a => {
        const m = (a.getAttribute("href") || "").match(/^\/([A-Za-z0-9_]{1,15})$/);
        return !!(m && !/^(home|explore|i|search|settings|hashtag|messages|notifications|compose)$/i.test(m[1]));
      });
      if (!hasProfileLink) return false;
      return !!li.querySelector('button, [role="button"], img[src*="profile_images"]');
    });
  }

  function parseUserCell(cell) {
    if (!cell) return null;
    if (cell.closest('[data-testid="sidebarColumn"], aside')) return null;

    let handle = "";
    for (const a of cell.querySelectorAll('a[href^="/"]')) {
      const href = a.getAttribute("href") || "";
      const m = href.match(/^\/([A-Za-z0-9_]{1,15})$/);
      if (m && !/^(home|explore|i|search|settings|hashtag|messages|notifications|compose)$/i.test(m[1])) {
        handle = m[1].toLowerCase();
        break;
      }
    }
    if (!handle) {
      const m = (cell.innerText || "").match(/@([A-Za-z0-9_]{1,15})/);
      if (m) handle = m[1].toLowerCase();
    }
    if (!handle) return null;

    const isCurrentlyFollowing = !!cell.querySelector('[data-testid$="-unfollow"]') ||
      [...cell.querySelectorAll('button, [role="button"]')].some(b => {
        const tid = b.getAttribute("data-testid") || "";
        if (/subscribe|superfollow/i.test(tid)) return false;
        const txt = (b.innerText || b.textContent || "").replace(/\s+/g, " ").trim();
        const aria = (b.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
        if (/(订阅|訂閱|Subscribe|US\$|\$\d|\/月|\/mo)/i.test(`${txt} ${aria}`)) return false;
        if (/^(正在关注|Following|フォロー中|팔로잉)$/i.test(txt)) return true;
        if (/^(?:正在关注|Following|フォロー中|팔로잉)(?:\s+@|\s*$)/i.test(aria)) return true;
        if (/^(?:取消关注|取消追蹤|Unfollow)\s+@/i.test(aria)) return true;
        return false;
      });

    const img = cell.querySelector('img[src*="profile_images"]');
    const avatar = img ? img.src : "";

    let name = handle;
    let nameLink = null;
    for (const a of cell.querySelectorAll(`a[href="/${handle}" i], a[href^="/${handle}" i]`)) {
      const t = (a.innerText || "").split("\n")[0].trim();
      if (t && !t.startsWith("@")) {
        name = t.slice(0, 48);
        nameLink = a;
        break;
      }
    }
    if (!nameLink) nameLink = cell.querySelector(`a[href="/${handle}" i]`) || cell.querySelector(`a[href^="/${handle}" i]`);

    const VERIFIED_SEL = [
      'svg[data-testid="icon-verified"]',
      'svg[aria-label*="认证账号"]',
      'svg[aria-label*="認證帳號"]',
      'svg[aria-label*="已认证"]',
      'svg[aria-label*="已驗證"]',
      'svg[aria-label*="Verified"]',
      'svg[aria-label*="認証"]',
      'svg[aria-label*="인증"]',
      'span[role="button"][aria-label*="认证账号"]',
      'span[role="button"][aria-label*="認證帳號"]',
      'span[role="button"][aria-label*="Verified account"]'
    ].join(", ");
    let badgeScope = nameLink || cell;
    if (nameLink && !nameLink.querySelector(VERIFIED_SEL)) {
      const p1 = nameLink.parentElement;
      const p2 = p1 && p1 !== cell ? p1.parentElement : null;
      const cand = [p1, p2].find(el => el && el !== cell && cell.contains(el) && el.querySelector(VERIFIED_SEL));
      if (cand) badgeScope = cand;
    }
    const verified = !!badgeScope.querySelector(VERIFIED_SEL);

    const FOLLOWS_YOU_EXACT_RE = /^(关注了你|關注了你|Follows you|フォローされています|나를 팔로우함)$/i;
    const followsYou = !!cell.querySelector('[data-testid="userFollowIndicator"]') ||
      [...cell.querySelectorAll("span, div")].some(el => {
        if (el.children.length > 0) return false;
        const t = (el.textContent || "").replace(/\s+/g, " ").trim();
        return FOLLOWS_YOU_EXACT_RE.test(t);
      });

    const bio = extractDomBio(cell, name, handle);
    const isChinese = isChineseAccount(name, bio);

    return {
      handle,
      name,
      bio,
      followersCount: -1,
      defaultAvatar: /default_profile/i.test(avatar),
      isChinese,
      avatar,
      verified,
      followsYou,
      isCurrentlyFollowing,
      _src: "dom"
    };
  }

  const SUB_FORBID_RE = /(订阅|訂閱|Subscribe|superFollow|专属|US\$|\$\d|\/月|\/mo|购买|支付)/i;
  const UNFOLLOW_CONFIRM_RE = /^(取消关注|取消追蹤|Unfollow|フォロー解除|언팔로우)(?:\s+@[A-Za-z0-9_]+|\s*$)/i;

  function isSubscribeOrDialogEl(el) {
    if (!el) return true;
    if (el.closest('[role="dialog"], [aria-modal="true"], a[href*="creator-subscriptions"], [data-testid="superFollowButton"], [data-testid="subscribeButton"]')) return true;
    const tid = el.getAttribute("data-testid") || "";
    if (/subscribe|superfollow/i.test(tid)) return true;
    const label = `${el.innerText || ""} ${el.getAttribute("aria-label") || ""}`.trim();
    if (SUB_FORBID_RE.test(label)) return true;
    return false;
  }

  async function closeSubscribeModalIfOpen() {
    if (/\/creator-subscriptions/i.test(location.pathname)) {
      try { history.back(); } catch (e) {}
      await sleep(500);
    }
    for (const dlg of document.querySelectorAll('[role="dialog"], [aria-modal="true"]')) {
      if (!isVisible(dlg)) continue;
      if (SUB_FORBID_RE.test(dlg.innerText || "")) {
        const closeBtn = dlg.querySelector('[data-testid="app-bar-close"], button[aria-label*="关闭"], button[aria-label*="Close"], [role="button"][aria-label*="关闭"], [role="button"][aria-label*="Close"]');
        if (closeBtn && isVisible(closeBtn)) { try { closeBtn.click(); } catch (e) {} }
        else document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        await sleep(450);
      }
    }
  }

  const FOLLOW_FORBID_RE = /^(关注|追蹤|Follow|フォロー|팔로우)(?:\s+@|\s*$)/i;

  function isFollowBtnStrict(el) {
    if (!el) return false;
    const tid = (el.getAttribute("data-testid") || "").toLowerCase();
    if (tid === "follow" || (tid.endsWith("-follow") && !tid.endsWith("-unfollow"))) return true;
    const aria = (el.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
    const txt = (el.innerText || "").replace(/\s+/g, " ").trim();
    if (FOLLOW_FORBID_RE.test(aria) || FOLLOW_FORBID_RE.test(txt)) return true;
    return false;
  }

  function isProfileLoading(primary) {
    if (!primary) return true;
    const hasSpinner = [...primary.querySelectorAll('[role="progressbar"]')].some(isVisible);
    if (!hasSpinner) return false;
    const hasContent = !!primary.querySelector('article, [data-testid="emptyState"]');
    return !hasContent;
  }

  const VIEW_PROFILE_BTN_RE = /^(是[，,\s]*查看个人资料|是[，,\s]*檢視個人資料|Yes[,\s]*view\s*profile|はい[、,\s]*プロフィールを表示|예[,\s]*프로필\s*보기)$/i;
  const PROFILE_WARN_RE = /(暂时受限|暫時受限|异常活动|異常活動|敏感内容|temporarily restricted|unusual activity|sensitive content|是否仍要查看)/i;

  async function dismissProfileWarningIfPresent(primary) {
    const scope = primary || document.querySelector('[data-testid="primaryColumn"]') || document.querySelector("main") || document;
    if (!scope) return false;
    const btns = scope.querySelectorAll('[data-testid="empty_state_button_text"], button, [role="button"]');
    for (const b of btns) {
      if (!isVisible(b) || b.closest('[data-testid="sidebarColumn"], aside, [role="dialog"], article')) continue;
      const txt = (b.innerText || "").replace(/\s+/g, " ").trim();
      if (VIEW_PROFILE_BTN_RE.test(txt)) {
        try { b.scrollIntoView({ behavior: "instant", block: "center" }); } catch (e) {}
        await sleep(randInt(90, 170));
        try { b.click(); } catch (e) { await humanClick(b); }
        await sleep(randInt(420, 680));
        return true;
      }
    }
    if (PROFILE_WARN_RE.test(scope.innerText || "")) {
      const eb = scope.querySelector('[data-testid="empty_state_button_text"]');
      if (eb && isVisible(eb) && !isFollowBtnStrict(eb)) {
        try { eb.click(); } catch (e) { await humanClick(eb); }
        await sleep(randInt(420, 680));
        return true;
      }
    }
    return false;
  }

  async function waitProfileSettled(primary, cleanHandle, maxWaitMs = 4200) {
    const start = Date.now();
    while (Date.now() - start < maxWaitMs) {
      const dismissed = await dismissProfileWarningIfPresent(primary);
      if (dismissed) continue;
      const txtOk = !cleanHandle || (primary.innerText || "").toLowerCase().includes(`@${cleanHandle}`);
      const hasActionBtn = !!primary.querySelector('[data-testid$="-unfollow"], [data-testid="unfollow"], [data-testid$="-follow"], [data-testid="follow"]');
      const loading = isProfileLoading(primary);
      if (txtOk && hasActionBtn && !loading) break;
      await sleep(180);
    }
    await dismissProfileWarningIfPresent(primary);
    await sleep(randInt(550, 780));
    for (let extra = 0; extra < 6; extra++) {
      if (!isProfileLoading(primary)) break;
      await sleep(200);
    }
  }

  async function execDomUnfollow(container, isRetry = false) {
    await closeSubscribeModalIfOpen();
    const scope = container || document;

    const findUnfollowBtn = () => {
      for (const b of scope.querySelectorAll('[data-testid$="-unfollow"], [data-testid="unfollow"]')) {
        if (!isVisible(b) || b.closest("article") || isSubscribeOrDialogEl(b) || isFollowBtnStrict(b)) continue;
        return b;
      }
      for (const b of scope.querySelectorAll('button[aria-label], [role="button"][aria-label]')) {
        if (!isVisible(b) || b.closest("article") || isSubscribeOrDialogEl(b) || isFollowBtnStrict(b)) continue;
        const aria = (b.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
        if (/^(正在关注|Following|取消关注|Unfollow|フォロー中|팔로잉)(?:\s+@|\s*$)/i.test(aria)) return b;
      }
      for (const b of scope.querySelectorAll('button, [role="button"]')) {
        if (!isVisible(b) || b.closest("article") || isSubscribeOrDialogEl(b) || isFollowBtnStrict(b)) continue;
        const txt = (b.innerText || "").replace(/\s+/g, " ").trim();
        if (/^(正在关注|Following|フォロー中|팔로잉)$/i.test(txt)) return b;
      }
      return null;
    };

    const findFollowBtn = () => {
      for (const b of scope.querySelectorAll('[data-testid$="-follow"], [data-testid="follow"]')) {
        if (!isVisible(b) || b.closest("article") || isSubscribeOrDialogEl(b)) continue;
        return b;
      }
      for (const b of scope.querySelectorAll('button[aria-label], [role="button"][aria-label]')) {
        if (!isVisible(b) || b.closest("article") || isSubscribeOrDialogEl(b)) continue;
        const aria = (b.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
        if (/^(关注|Follow|フォロー)(?:\s+@|\s*$)/i.test(aria)) return b;
      }
      return null;
    };

    const btn = findUnfollowBtn();
    if (!btn) {
      if (findFollowBtn()) return { ok: true, already: true };
      return { ok: false, error: "未找到「正在关注」按钮" };
    }

    try { btn.scrollIntoView({ behavior: "instant", block: "center" }); } catch (e) {}
    await sleep(randInt(100, 180));
    if (!btn.isConnected || isFollowBtnStrict(btn)) {
      return { ok: false, error: "按钮状态刚发生变化，已拦截防止误点关注" };
    }
    try { btn.click(); } catch (e) { await humanClick(btn); }

    const findConfirmOrMenuUnfollow = () => {
      const c = document.querySelector('[data-testid="confirmationSheetConfirm"]');
      if (c && isVisible(c)) {
        const cTxt = (c.innerText || "").replace(/\s+/g, " ").trim();
        if (UNFOLLOW_CONFIRM_RE.test(cTxt) && !SUB_FORBID_RE.test(cTxt)) return { el: c, isMenu: false };
      }
      const menuCandidates = document.querySelectorAll(
        '[role="menuitem"], [data-testid="Dropdown"] [role="button"], [data-testid="Dropdown"] button, [role="menu"] button, [role="menu"] [role="button"], [role="listbox"] [role="option"]'
      );
      for (const el of menuCandidates) {
        if (!isVisible(el)) continue;
        const txt = (el.innerText || "").replace(/\s+/g, " ").trim();
        if (UNFOLLOW_CONFIRM_RE.test(txt) && !SUB_FORBID_RE.test(txt)) {
          return { el, isMenu: true };
        }
      }
      for (const el of document.querySelectorAll('[role="dialog"] button, [aria-modal="true"] button, [role="alertdialog"] button')) {
        if (!isVisible(el)) continue;
        const txt = (el.innerText || "").replace(/\s+/g, " ").trim();
        if (UNFOLLOW_CONFIRM_RE.test(txt) && !SUB_FORBID_RE.test(txt)) {
          return { el, isMenu: false };
        }
      }
      return null;
    };

    let picked = null;
    for (let i = 0; i < 18; i++) {
      await sleep(160);
      if (/\/creator-subscriptions/i.test(location.pathname)) {
        await closeSubscribeModalIfOpen();
        return { ok: false, error: "误触了订阅弹窗，已自动关闭并跳过" };
      }
      const rl = detectAlertRateLimit();
      if (rl) return { ok: false, rateLimited: true, error: `X 限制提示：${rl}` };
      const hit = findConfirmOrMenuUnfollow();
      if (hit) { picked = hit; break; }
    }
    if (!picked) {
      await closeSubscribeModalIfOpen();
      return { ok: false, error: "未弹出取关确认框" };
    }

    await sleep(randInt(90, 200));
    try { picked.el.click(); } catch (e) { await humanClick(picked.el); }

    if (picked.isMenu) {
      for (let j = 0; j < 6; j++) {
        await sleep(140);
        const c2 = document.querySelector('[data-testid="confirmationSheetConfirm"]');
        if (c2 && isVisible(c2)) {
          const c2Txt = (c2.innerText || "").replace(/\s+/g, " ").trim();
          if (UNFOLLOW_CONFIRM_RE.test(c2Txt) && !SUB_FORBID_RE.test(c2Txt)) {
            await sleep(randInt(80, 180));
            try { c2.click(); } catch (e) { await humanClick(c2); }
            break;
          }
        }
      }
    }
    await sleep(randInt(650, 920));

    const rlAfter = detectAlertRateLimit();
    if (rlAfter) return { ok: false, rateLimited: true, error: `X 限制提示：${rlAfter}` };

    let stableGone = 0;
    for (let k = 0; k < 10; k++) {
      if (!findUnfollowBtn()) {
        stableGone++;
        if (stableGone >= 3) return { ok: true };
      } else {
        stableGone = 0;
      }
      await sleep(220);
    }

    if (findUnfollowBtn()) {
      if (!isRetry) {
        await sleep(randInt(900, 1300));
        const retryScope = (scope && scope.isConnected)
          ? scope
          : (document.querySelector('[data-testid="primaryColumn"]') || document.querySelector("main") || document);
        return execDomUnfollow(retryScope, true);
      }
      return { ok: false, reverted: true, error: "X 自动回滚为「正在关注」（可能是缓存竞态或临时限流）" };
    }
    return { ok: true };
  }

  function findVisibleCellByHandle(handle) {
    const h = String(handle || "").toLowerCase().replace(/^@/, "");
    if (!h) return null;
    for (const cell of getUserRowElements(getPrimaryRoot())) {
      if (!isVisible(cell)) continue;
      if (cell.closest('[data-testid="sidebarColumn"], aside')) continue;
      const p = parseUserCell(cell);
      if (p && p.handle === h) return cell;
    }
    return null;
  }

  async function reportScan(patch) {
    try { await chrome.runtime.sendMessage({ type: "mutualScanProgress", patch }); } catch (e) {}
  }

  // ---------- 接收 MAIN 世界 page_hook.js 捕获的 Following API 与限流响应头 ----------
  let apiTemplateReady = false;
  let apiTotalHint = 0;
  let apiLastCursor = "";
  let liveRateLimit = { limit: null, remaining: null, resetAt: 0 };
  const apiPassiveMap = new Map();
  const pendingHookReqs = new Map();
  let hookReqSeq = 0;

  function absorbRateLimit(rl) {
    if (!rl || typeof rl !== "object") return;
    if (rl.limit !== null && rl.limit !== undefined) liveRateLimit.limit = Number(rl.limit);
    if (rl.remaining !== null && rl.remaining !== undefined) liveRateLimit.remaining = Number(rl.remaining);
    if (Number(rl.resetAt) > 0) liveRateLimit.resetAt = Number(rl.resetAt);
  }

  window.addEventListener("message", ev => {
    if (ev.source !== window || !ev.data || ev.data.source !== "xmc-api-hook") return;
    const d = ev.data;
    if (d.type === "templateReady") {
      if (d.reset) {
        apiPassiveMap.clear();
        apiTotalHint = 0;
        apiLastCursor = "";
      }
      apiTemplateReady = true;
      return;
    }
    if (d.type === "profileMeta" && Number(d.followingCount) > 0) {
      apiTotalHint = Math.max(apiTotalHint, Number(d.followingCount));
      return;
    }
    if (d.type === "followingBatch") {
      if (Number(d.totalHint) > 0) apiTotalHint = Math.max(apiTotalHint, Number(d.totalHint));
      if (d.nextCursor) apiLastCursor = String(d.nextCursor);
      if (d.rateLimit) absorbRateLimit(d.rateLimit);
      if (Array.isArray(d.users)) {
        for (const u of d.users) {
          if (!u || !u.handle) continue;
          if (!u.isCurrentlyFollowing) { apiPassiveMap.delete(u.handle); continue; }
          apiPassiveMap.set(u.handle, u);
        }
      }
      return;
    }
    if (d.reqId && pendingHookReqs.has(d.reqId)) {
      const fn = pendingHookReqs.get(d.reqId);
      pendingHookReqs.delete(d.reqId);
      fn(d);
    }
  });

  function askPageHook(type, payload = {}, timeoutMs = 12000) {
    return new Promise(resolve => {
      const reqId = `xmc_${++hookReqSeq}_${Date.now()}`;
      const timer = setTimeout(() => {
        if (pendingHookReqs.has(reqId)) {
          pendingHookReqs.delete(reqId);
          resolve({ ok: false, error: "hook_timeout" });
        }
      }, timeoutMs);
      pendingHookReqs.set(reqId, data => {
        clearTimeout(timer);
        resolve(data);
      });
      try {
        window.postMessage(Object.assign({ source: "xmc-cs", type, reqId }, payload), "*");
      } catch (e) {
        clearTimeout(timer);
        pendingHookReqs.delete(reqId);
        resolve({ ok: false, error: "post_failed" });
      }
    });
  }

  function mergeUserIntoMap(map, u, me) {
    if (!u || !u.handle || u.handle === me) return false;
    if (!u.isCurrentlyFollowing) {
      map.delete(u.handle);
      return false;
    }
    if (!map.has(u.handle)) {
      map.set(u.handle, Object.assign({}, u));
      return true;
    }
    const prev = map.get(u.handle);
    if (!prev.avatar && u.avatar) prev.avatar = u.avatar;
    if ((!prev.name || prev.name === prev.handle) && u.name) prev.name = u.name;
    if (typeof u.followersCount === "number" && u.followersCount >= 0) prev.followersCount = u.followersCount;
    if (typeof u.defaultAvatar === "boolean") prev.defaultAvatar = u.defaultAvatar;
    if (u._src === "api") {
      prev.verified = !!u.verified;
      prev.followsYou = !!u.followsYou;
      prev.isChinese = u.isChinese !== false;
      if (typeof u.bio === "string") prev.bio = u.bio;
      prev._src = "api";
    } else if (prev._src !== "api") {
      if (typeof u.verified === "boolean") prev.verified = u.verified;
      if (typeof u.followsYou === "boolean") prev.followsYou = u.followsYou;
      if (typeof u.isChinese === "boolean") prev.isChinese = u.isChinese;
      if (!prev.bio && u.bio) prev.bio = u.bio;
    }
    return false;
  }

  function makeBitmask(followsYou, verified, isChinese) {
    return (followsYou ? 1 : 0) | (verified ? 2 : 0) | (isChinese !== false ? 4 : 0);
  }

  function toPendingRecord(u) {
    const h = String(u.handle || "").toLowerCase();
    return {
      handle: h,
      name: String(u.name || h).slice(0, 48),
      bio: String(u.bio || "").slice(0, 180),
      loc: String(u.loc || "").slice(0, 60),
      followersCount: typeof u.followersCount === "number" && u.followersCount >= 0 ? Math.floor(u.followersCount) : -1,
      defaultAvatar: !!u.defaultAvatar,
      verified: !!u.verified,
      followsYou: !!u.followsYou,
      isChinese: u.isChinese !== false,
      avatar: String(u.avatar || "")
    };
  }

  function recordUserInSession(seenObj, pendingMap, u, me, doneMap) {
    if (!u || !u.handle) return;
    const h = String(u.handle).toLowerCase();
    if (h === me || doneMap[h]) return;
    if (!u.isCurrentlyFollowing) {
      delete seenObj[h];
      pendingMap.delete(h);
      return;
    }
    const fy = !!u.followsYou;
    const vf = !!u.verified;
    const zh = u.isChinese !== false;
    seenObj[h] = makeBitmask(fy, vf, zh);
    if (!fy || !vf || !zh) {
      const prev = pendingMap.get(h);
      const next = toPendingRecord(u);
      if (prev) {
        if (!next.avatar && prev.avatar) next.avatar = prev.avatar;
        if (!next.bio && prev.bio) next.bio = prev.bio;
        if (!next.loc && prev.loc) next.loc = prev.loc;
        if (next.followersCount < 0 && typeof prev.followersCount === "number" && prev.followersCount >= 0) {
          next.followersCount = prev.followersCount;
        }
      }
      pendingMap.set(h, next);
    } else {
      pendingMap.delete(h);
    }
  }

  function tallySeenObj(seenObj, doneMap) {
    let scanned = 0;
    let mutual = 0;
    let notBack = 0;
    let nonV = 0;
    let nonZh = 0;
    let pending = 0;
    for (const [h, mask] of Object.entries(seenObj)) {
      if (doneMap[h]) continue;
      scanned++;
      const fy = (mask & 1) !== 0;
      const vf = (mask & 2) !== 0;
      const zh = (mask & 4) !== 0;
      if (fy) mutual++;
      else notBack++;
      if (!vf) nonV++;
      if (!zh) nonZh++;
      if (!fy || !vf || !zh) pending++;
    }
    return { scanned, mutual, notBack, nonV, nonZh, pending };
  }

  async function loadApiReqStamps() {
    try {
      const { [API_STAMPS_KEY]: arr = [] } = await chrome.storage.local.get(API_STAMPS_KEY);
      const cutoff = Date.now() - API_WINDOW_MS;
      return (Array.isArray(arr) ? arr : []).filter(t => Number(t) > cutoff).sort((a, b) => a - b);
    } catch (e) {
      return [];
    }
  }

  async function saveApiReqStamps(stamps) {
    try {
      const cutoff = Date.now() - API_WINDOW_MS;
      const valid = stamps.filter(t => Number(t) > cutoff).slice(-80);
      await chrome.storage.local.set({ [API_STAMPS_KEY]: valid });
    } catch (e) {}
  }

  function computeResetAtMs(rateInfo, recentStamps = []) {
    const now = Date.now();
    const candidates = [Number(rateInfo?.resetAt) || 0, Number(liveRateLimit.resetAt) || 0];
    for (const ts of candidates) {
      if (ts > now + 5000 && ts < now + 45 * 60e3) {
        return ts + randInt(4000, 9000);
      }
    }
    if (Array.isArray(recentStamps) && recentStamps.length > 0) {
      const oldest = Number(recentStamps[0]) || 0;
      const est = oldest + API_WINDOW_MS + randInt(10000, 18000);
      if (est > now + 20000 && est < now + 20 * 60e3) {
        return est;
      }
    }
    return now + API_WINDOW_MS + randInt(5000, 15000);
  }

  async function loadScanMeta() {
    try {
      const { [SCAN_META_KEY]: m = {} } = await chrome.storage.local.get(SCAN_META_KEY);
      return m && typeof m === "object" ? m : {};
    } catch (e) {
      return {};
    }
  }

  async function saveScanMeta(patch) {
    try {
      const cur = await loadScanMeta();
      await chrome.storage.local.set({ [SCAN_META_KEY]: Object.assign({}, cur, patch) });
    } catch (e) {}
  }

  async function loadScanSession() {
    try {
      const { [SCAN_SESSION_KEY]: s = null } = await chrome.storage.local.get(SCAN_SESSION_KEY);
      return s && typeof s === "object" ? s : null;
    } catch (e) {
      return null;
    }
  }

  async function saveScanSession(sessionObj) {
    try {
      await chrome.storage.local.set({ [SCAN_SESSION_KEY]: sessionObj });
    } catch (e) {}
  }

  function sortPendingList(list) {
    return list.sort((a, b) => {
      const rank = x => {
        const nb = !x.followsYou;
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

  async function runApiCursorScan(ctx) {
    const { map, seenObj, pendingMap, me, initDone, scanMeta, session, startCursor, isResume } = ctx;
    const usedCursors = new Set();
    let cursor = startCursor || "";
    let lastGoodCursor = cursor;
    let emptyPages = 0;
    let transientFails = 0;
    let pageOps = 0;
    // 优先探测 count=100（若 X 支持单页 >55 人，可直接将请求次数减半，2000~4500 关注一轮扫完不撞 429）
    const countSteps = [100, 50, 20];
    const pref = Number(scanMeta.prefVer) >= 2 && Number(scanMeta.preferredCount)
      ? Number(scanMeta.preferredCount)
      : 100;
    let stepIdx = Math.max(0, countSteps.indexOf(pref));
    let pageCount = countSteps[stepIdx];
    let savedPref = pref;
    let reqStamps = await loadApiReqStamps();

    const pruneStamps = () => {
      const cutoff = Date.now() - API_WINDOW_MS;
      reqStamps = reqStamps.filter(t => t > cutoff);
    };

    const persistCheckpoint = async () => {
      session.cursor = lastGoodCursor;
      session.totalHint = apiTotalHint;
      session.updatedAt = Date.now();
      session.seen = seenObj;
      await Promise.all([saveScanSession(session), saveApiReqStamps(reqStamps)]);
    };

    const initialTally = tallySeenObj(seenObj, initDone);
    if (isResume && initialTally.scanned > 0) {
      await reportScan({
        scanning: true,
        waitingReset: false,
        scanned: initialTally.scanned,
        totalHint: apiTotalHint,
        notBack: initialTally.pending,
        message: `从断点继续扫描（已累计 ${initialTally.scanned} 人）…`,
        kind: "info"
      });
    }

    while (!scanCancel) {
      if (cursor && (usedCursors.has(cursor) || /^0\|/.test(cursor))) break;
      pruneStamps();

      // 1. 服务端响应头主动刹车（剩 <= 1 次额度）
      if (pageOps > 0 && liveRateLimit.remaining !== null && liveRateLimit.remaining <= 1 && liveRateLimit.resetAt > Date.now() + 5000) {
        await persistCheckpoint();
        return {
          mode: "api",
          cooldown: true,
          proactive: true,
          resetAtMs: computeResetAtMs(liveRateLimit, reqStamps),
          resumeCursor: lastGoodCursor,
          preferredCount: savedPref
        };
      }
      // 2. 兜底本地 15 分钟窗口软刹车（当 X 隐藏响应头时，达到 44 次请求提前停下避撞 429）
      if (liveRateLimit.remaining === null && pageOps > 0 && cursor && reqStamps.length >= SAFE_WINDOW_REQ_CAP) {
        await persistCheckpoint();
        return {
          mode: "api",
          cooldown: true,
          proactive: true,
          resetAtMs: computeResetAtMs(null, reqStamps),
          resumeCursor: lastGoodCursor,
          preferredCount: savedPref
        };
      }

      if (cursor) usedCursors.add(cursor);

      reqStamps.push(Date.now());
      const res = await askPageHook("fetchFollowingPage", { cursor, count: pageCount }, 15000);
      if (res?.rateLimit) absorbRateLimit(res.rateLimit);

      if (!res || !res.ok) {
        if (res?.rateLimited || res?.status === 429) {
          await persistCheckpoint();
          return {
            mode: "api",
            cooldown: true,
            proactive: false,
            rateLimited: true,
            resetAtMs: computeResetAtMs(res?.rateLimit, reqStamps),
            resumeCursor: lastGoodCursor,
            preferredCount: savedPref
          };
        }
        if (stepIdx < countSteps.length - 1 && (!res?.status || res.status === 400 || res.status === 422)) {
          stepIdx++;
          pageCount = countSteps[stepIdx];
          if (cursor) usedCursors.delete(cursor);
          continue;
        }
        if (!res || res.error === "no_template" || res.status === 401 || res.status === 403 || res.status === 404) {
          return { mode: "api_rejected", status: res?.status || 0, resumeCursor: lastGoodCursor, preferredCount: savedPref };
        }
        transientFails++;
        if (transientFails >= 3) {
          await persistCheckpoint();
          return { mode: "api_failed", resumeCursor: lastGoodCursor, preferredCount: savedPref };
        }
        await bgSleep(750 * transientFails);
        continue;
      }

      transientFails = 0;
      pageOps++;
      if (Number(res.totalHint) > 0) apiTotalHint = Math.max(apiTotalHint, Number(res.totalHint));

      const batch = Array.isArray(res.users) ? res.users : [];
      if (!cursor && batch.length === 0 && stepIdx < countSteps.length - 1) {
        stepIdx++;
        pageCount = countSteps[stepIdx];
        continue;
      }
      if (batch.length >= 15) {
        const effective = pageCount > 50 && batch.length <= 55 ? 50 : pageCount;
        if (effective !== savedPref || Number(scanMeta.prefVer) < 2) {
          savedPref = effective;
          scanMeta.prefVer = 2;
          saveScanMeta({ preferredCount: savedPref, prefVer: 2 });
        }
      }

      let added = 0;
      for (const u of batch) {
        if (mergeUserIntoMap(map, u, me)) added++;
        recordUserInSession(seenObj, pendingMap, u, me, initDone);
      }

      const t = tallySeenObj(seenObj, initDone);
      const totalTxt = apiTotalHint >= t.scanned && apiTotalHint > 0 ? ` / ${apiTotalHint}` : "";
      await reportScan({
        scanning: true,
        waitingReset: false,
        scanned: t.scanned,
        totalHint: apiTotalHint,
        notBack: t.pending,
        message: `正在扫描 ${t.scanned}${totalTxt} · 未回关 ${t.notBack} · 非蓝V ${t.nonV} · 非中文 ${t.nonZh}`,
        kind: "info"
      });

      if (!cursor && batch.length === 0) {
        return { mode: "api_rejected", status: 200, resumeCursor: lastGoodCursor, preferredCount: savedPref };
      }
      if (batch.length === 0 || (added === 0 && !res.nextCursor)) {
        emptyPages++;
        if (emptyPages >= 2) break;
      } else {
        emptyPages = 0;
      }

      const nextC = String(res.nextCursor || "");
      const hasMoreHint = apiTotalHint > t.scanned + 25;
      if (!nextC || /^0\|/.test(nextC) || usedCursors.has(nextC)) {
        if (apiLastCursor && !/^0\|/.test(apiLastCursor) && !usedCursors.has(apiLastCursor) && apiLastCursor !== cursor) {
          lastGoodCursor = apiLastCursor;
          cursor = apiLastCursor;
          await persistCheckpoint();
          await bgSleep(randInt(650, 950));
          continue;
        }
        if ((batch.length >= 15 && t.scanned <= 120) || hasMoreHint) {
          await persistCheckpoint();
          return { mode: "api_incomplete", status: 200, diag: res.cursorDiag || "", resumeCursor: lastGoodCursor, preferredCount: savedPref };
        }
        break;
      }

      lastGoodCursor = nextC;
      cursor = nextC;
      if (pageOps % 4 === 0) {
        await persistCheckpoint();
      }

      pruneStamps();
      if (liveRateLimit.remaining !== null && liveRateLimit.remaining <= 1) {
        await persistCheckpoint();
        return {
          mode: "api",
          cooldown: true,
          proactive: true,
          resetAtMs: computeResetAtMs(res.rateLimit, reqStamps),
          resumeCursor: lastGoodCursor,
          preferredCount: savedPref
        };
      }
      if (liveRateLimit.remaining === null && reqStamps.length >= SAFE_WINDOW_REQ_CAP) {
        await persistCheckpoint();
        return {
          mode: "api",
          cooldown: true,
          proactive: true,
          resetAtMs: computeResetAtMs(null, reqStamps),
          resumeCursor: lastGoodCursor,
          preferredCount: savedPref
        };
      }

      // 阶梯式平滑防突发节奏（避免短时间高频触发 Cloudflare/X 突发 429）
      const pace = (liveRateLimit.remaining !== null && liveRateLimit.remaining <= 5) || reqStamps.length >= 36
        ? randInt(1200, 1650)
        : reqStamps.length >= 22
          ? randInt(900, 1300)
          : randInt(650, 950);
      await bgSleep(pace);
    }

    await persistCheckpoint();
    return { mode: "api", completed: !scanCancel, resumeCursor: lastGoodCursor, preferredCount: savedPref };
  }

  async function runFollowingScan(handleArg, opts = {}) {
    if (scanning) return;
    const me = String(handleArg || "").trim().replace(/^@/, "").toLowerCase() || detectMyHandle();
    if (!me) {
      await reportScan({ scanning: false, waitingReset: false, message: "未识别到你的账号，请点击顶部账号名手动填写 @用户名", kind: "warn" });
      return;
    }

    const fresh = !!opts.fresh;
    scanning = true;
    scanCancel = false;
    liveRateLimit.remaining = null;
    startKeepAlive();
    await reportScan({
      scanning: true,
      waitingReset: false,
      resetAt: 0,
      scanned: 0,
      notBack: 0,
      message: fresh ? `正在从头扫描 @${me} 的关注列表…` : `正在连接 @${me} 的关注列表…`,
      kind: "info"
    });

    const [{ mutualData: initData = {} }, scanMeta, prevSession] = await Promise.all([
      chrome.storage.local.get("mutualData"),
      loadScanMeta(),
      loadScanSession()
    ]);

    const initNow = Date.now();
    const initDone = {};
    Object.entries(initData?.unfollowedDone || {}).forEach(([k, ts]) => {
      if (initNow - (Number(ts) || 0) <= 20 * 60e3) {
        initDone[String(k).toLowerCase()] = Number(ts) || initNow;
      }
    });

    const canResume = !fresh &&
      prevSession &&
      prevSession.handle === me &&
      prevSession.cursor &&
      !/^0\|/.test(prevSession.cursor) &&
      (initNow - (Number(prevSession.updatedAt) || 0) < RESUME_TTL_MS);

    const seenObj = canResume && prevSession.seen && typeof prevSession.seen === "object"
      ? Object.assign({}, prevSession.seen)
      : {};
    // 清理近期已取关项，避免旧会话残留
    Object.keys(initDone).forEach(h => { delete seenObj[h]; });

    const pendingMap = new Map();
    if (canResume && Array.isArray(initData?.notFollowingBack)) {
      for (const oldU of initData.notFollowingBack) {
        const h = String(oldU?.handle || "").toLowerCase();
        if (!h || initDone[h]) continue;
        pendingMap.set(h, toPendingRecord(oldU));
      }
    }
    if (canResume && Number(prevSession.totalHint) > 0) {
      apiTotalHint = Math.max(apiTotalHint, Number(prevSession.totalHint));
    }

    const session = {
      handle: me,
      startedAt: canResume ? (Number(prevSession.startedAt) || initNow) : initNow,
      updatedAt: initNow,
      cursor: canResume ? String(prevSession.cursor) : "",
      totalHint: apiTotalHint,
      seen: seenObj
    };

    const map = new Map();
    let cooldownInfo = null; // { proactive, rateLimited, resetAtMs }
    let apiDone = false;
    let apiDisabled = false;
    let hookMissing = false;
    let zeroMatchAbort = "";
    let lastResumeCursor = session.cursor;

    try {
      const st = await askPageHook("getTemplateState", {}, 1500);
      let freshPassiveCursor = "";
      if (st?.error === "hook_timeout" || st?.error === "post_failed") {
        hookMissing = true;
      } else {
        if (st?.ready) apiTemplateReady = true;
        if (Number(st?.totalHint) > 0) apiTotalHint = Math.max(apiTotalHint, Number(st.totalHint));
        if (st?.rateLimit) absorbRateLimit(st.rateLimit);
        const isRecentPassive = Number(st?.passiveUpdatedAt) > 0 && (Date.now() - Number(st.passiveUpdatedAt) < 20000);
        if (isRecentPassive && Array.isArray(st?.passiveUsers) && st.passiveUsers.length > 0) {
          for (const u of st.passiveUsers) {
            if (!u || !u.handle) continue;
            if (!u.isCurrentlyFollowing) { apiPassiveMap.delete(u.handle); continue; }
            apiPassiveMap.set(u.handle, u);
          }
          if (st.passiveCursor && !/^0\|/.test(st.passiveCursor) && st.passiveUsers.length >= 15) {
            freshPassiveCursor = String(st.passiveCursor);
          }
        }
      }

      if (!hookMissing) {
        for (let w = 0; w < 12 && !apiTemplateReady && !scanCancel; w++) {
          await bgSleep(150);
        }
      }

      apiPassiveMap.forEach(u => {
        mergeUserIntoMap(map, u, me);
        recordUserInSession(seenObj, pendingMap, u, me, initDone);
      });
      if (!canResume && !session.cursor && freshPassiveCursor) {
        session.cursor = freshPassiveCursor;
        lastResumeCursor = freshPassiveCursor;
      }

      // 1. 第一优先级：API 游标直读（带限流响应头主动刹车与断点续扫）
      if (apiTemplateReady && !scanCancel) {
        const apiRes = await runApiCursorScan({
          map,
          seenObj,
          pendingMap,
          me,
          initDone,
          scanMeta,
          session,
          startCursor: session.cursor,
          isResume: canResume
        });
        if (apiRes.resumeCursor) lastResumeCursor = apiRes.resumeCursor;
        if (apiRes.cooldown) {
          cooldownInfo = {
            proactive: !!apiRes.proactive,
            rateLimited: !!apiRes.rateLimited,
            resetAtMs: apiRes.resetAtMs || computeResetAtMs(null)
          };
          apiDone = true;
        } else if (apiRes.mode === "api" && apiRes.completed) {
          apiDone = true;
        } else if (apiRes.mode === "api_rejected") {
          apiDisabled = true;
        } else if (apiRes.mode === "api_incomplete") {
          apiDisabled = true;
          const t = tallySeenObj(seenObj, initDone);
          await reportScan({
            scanning: true,
            scanned: t.scanned,
            totalHint: apiTotalHint,
            notBack: t.pending,
            message: `已读 ${t.scanned} 人，自动切换翻页继续扫剩余…`,
            kind: "info"
          });
        }
      }

      // 2. 兜底：稳速 DOM 翻页（当接口模板不可用或未给游标时无缝接管）
      if (!apiDone && !scanCancel) {
        let stalled = 0;
        let scrolls = 0;
        let apiRetryTried = apiTemplateReady;

        for (let w = 0; w < 20 && !scanCancel; w++) {
          if (getUserRowElements(getPrimaryRoot()).length > 0) break;
          await bgSleep(250);
        }

        if ((document.scrollingElement || document.documentElement).scrollTop > 400) {
          window.scrollTo({ top: 0, behavior: "instant" });
          await bgSleep(450);
        }

        let lastReportAt = 0;
        let retryClicks = 0;
        let zeroMatchRounds = 0;

        const clickListRetryIfPresent = async () => {
          if (retryClicks >= 5) return false;
          const primary = getPrimaryRoot();
          const pTxt = primary.innerText || "";
          if (!/(出错了|出錯了|Something went wrong|遇到问题|无法加载|再试一次|請再試一次)/i.test(pTxt)) return false;
          const btn = [...primary.querySelectorAll('button, [role="button"]')].find(b => {
            if (!isVisible(b) || b.closest('[data-testid="sidebarColumn"], aside, article')) return false;
            const rawTxt = (b.innerText || b.textContent || "").replace(/[\u21BB\u21BA\u27F3\u27F2\s]+/g, " ").trim();
            const aria = (b.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
            const check = s => /^(重试|重試|Retry|Try again|再試行|다시 시도)$/i.test(s) || (s.length > 0 && s.length <= 12 && /(重试|重試|Retry|Try again)/i.test(s));
            return check(rawTxt) || check(aria);
          });
          if (!btn) return false;
          retryClicks++;
          const t = tallySeenObj(seenObj, initDone);
          await reportScan({
            scanning: true,
            scanned: t.scanned,
            totalHint: apiTotalHint,
            notBack: t.pending,
            message: `页面临时波动，3 秒后自动重试（${retryClicks}/5）…`,
            kind: "warn"
          });
          await bgSleep(randInt(2400, 3400));
          try { btn.click(); } catch (e) { await humanClick(btn); }
          await bgSleep(randInt(1600, 2400));
          return true;
        };

        while (!scanCancel && scrolls < 5000) {
          if (await clickListRetryIfPresent()) {
            stalled = 0;
            continue;
          }
          apiPassiveMap.forEach(u => {
            mergeUserIntoMap(map, u, me);
            recordUserInSession(seenObj, pendingMap, u, me, initDone);
          });

          if (apiTemplateReady && !apiDisabled && !apiRetryTried) {
            apiRetryTried = true;
            const apiRes = await runApiCursorScan({
              map,
              seenObj,
              pendingMap,
              me,
              initDone,
              scanMeta,
              session,
              startCursor: lastResumeCursor,
              isResume: canResume
            });
            if (apiRes.resumeCursor) lastResumeCursor = apiRes.resumeCursor;
            if (apiRes.cooldown) {
              cooldownInfo = {
                proactive: !!apiRes.proactive,
                rateLimited: !!apiRes.rateLimited,
                resetAtMs: apiRes.resetAtMs || computeResetAtMs(null)
              };
              apiDone = true;
              break;
            }
            if (apiRes.mode === "api" && apiRes.completed) { apiDone = true; break; }
            if (apiRes.mode === "api_rejected" || apiRes.mode === "api_incomplete") apiDisabled = true;
          }

          const primary = getPrimaryRoot();
          const cells = getUserRowElements(primary);
          let added = 0;
          let parsedNull = 0;
          let notFollowingCnt = 0;
          for (const c of cells) {
            const u = parseUserCell(c);
            if (!u) { parsedNull++; continue; }
            if (u.handle === me) continue;
            if (!u.isCurrentlyFollowing) {
              notFollowingCnt++;
              map.delete(u.handle);
              delete seenObj[u.handle];
              pendingMap.delete(u.handle);
              continue;
            }
            if (mergeUserIntoMap(map, u, me)) added++;
            recordUserInSession(seenObj, pendingMap, map.get(u.handle) || u, me, initDone);
          }

          if (map.size === 0 && cells.length > 0 && added === 0) {
            zeroMatchRounds++;
            const reason = parsedNull >= cells.length
              ? "卡片结构解析为 0"
              : notFollowingCnt > 0
                ? `${notFollowingCnt} 张卡片未识别到「正在关注」按钮`
                : "未匹配到有效账号";
            await reportScan({
              scanning: true,
              scanned: 0,
              notBack: 0,
              message: `主栏读到 ${cells.length} 张卡片但 0 匹配（${reason}），正在重试…`,
              kind: "warn"
            });
            if (zeroMatchRounds >= 6) {
              zeroMatchAbort = `主栏读到 ${cells.length} 张卡片但 0 匹配（${reason}），请刷新页面后重试`;
              break;
            }
            await bgSleep(800);
            continue;
          }
          zeroMatchRounds = 0;

          if (Date.now() - lastReportAt >= 350 || added > 0) {
            lastReportAt = Date.now();
            const t = tallySeenObj(seenObj, initDone);
            const totalTxt = apiTotalHint >= t.scanned && apiTotalHint > 0 ? ` / ${apiTotalHint}` : "";
            await reportScan({
              scanning: true,
              scanned: t.scanned,
              totalHint: apiTotalHint,
              notBack: t.pending,
              message: `翻页扫描中 ${t.scanned}${totalTxt} · 未回关 ${t.notBack} · 非蓝V ${t.nonV} · 非中文 ${t.nonZh}`,
              kind: "info"
            });
          }

          const sc = document.scrollingElement || document.documentElement;
          const beforeTop = sc.scrollTop;
          const beforeSH = sc.scrollHeight;
          window.scrollBy({ top: Math.round(window.innerHeight * (0.75 + Math.random() * 0.2)), behavior: "instant" });
          window.dispatchEvent(new Event("scroll"));
          await bgSleep(randInt(420, 650));
          const afterTop = sc.scrollTop;
          const afterSH = sc.scrollHeight;
          const loadingSpinner = !!document.querySelector('main [role="progressbar"]');

          if (loadingSpinner) {
            await bgSleep(850);
            continue;
          }

          if (added === 0 && Math.abs(afterTop - beforeTop) < 8 && afterSH <= beforeSH + 8) {
            if (await clickListRetryIfPresent()) {
              stalled = 0;
              continue;
            }
            stalled++;
            if (stalled === 4 || stalled === 8 || stalled === 12) {
              window.scrollBy({ top: -450, behavior: "instant" });
              window.dispatchEvent(new Event("scroll"));
              await bgSleep(300);
              window.scrollTo({ top: sc.scrollHeight, behavior: "instant" });
              window.dispatchEvent(new Event("scroll"));
              await bgSleep(900);
            } else {
              await bgSleep(900);
            }
            if (stalled >= 18) break;
          } else {
            stalled = 0;
          }
          scrolls++;
        }
      }
    } finally {
      scanning = false;
      stopKeepAliveIfIdle();
    }

    const totalSeenKeys = Object.keys(seenObj).length;
    if (totalSeenKeys === 0) {
      if (cooldownInfo) {
        try {
          await chrome.runtime.sendMessage({
            type: "mutualScanCooldown",
            handle: me,
            resetAtMs: cooldownInfo.resetAtMs,
            proactive: cooldownInfo.proactive,
            scanned: Number(initData?.scannedCount || initData?.followingCount) || 0,
            totalHint: apiTotalHint || Number(initData?.followingCount) || 0,
            notBack: Array.isArray(initData?.notFollowingBack) ? initData.notFollowingBack.length : 0
          });
        } catch (e) {}
      } else {
        await reportScan({
          scanning: false,
          waitingReset: false,
          message: zeroMatchAbort || "未读到关注列表，请刷新页面后重试",
          kind: "warn"
        });
      }
      return;
    }

    // 整理近期已取关名单：20 分钟内防 X 缓存回弹；超过 20 分钟且本轮确实仍显示关注，自动放回列表
    const { mutualData = {} } = await chrome.storage.local.get("mutualData");
    const now = Date.now();
    const rawDone = mutualData?.unfollowedDone || {};
    const prevDone = {};
    const UNFOLLOW_GRACE_MS = 20 * 60e3;
    Object.entries(rawDone).forEach(([k, ts]) => {
      const h = String(k).toLowerCase();
      const t = Number(ts) || now;
      if (now - t >= 14 * 86400e3) return;
      if (map.has(h) && now - t > UNFOLLOW_GRACE_MS) {
        const u = map.get(h);
        if (u && u.isCurrentlyFollowing) {
          recordUserInSession(seenObj, pendingMap, u, me, {});
          return;
        }
      }
      prevDone[h] = t;
      delete seenObj[h];
      pendingMap.delete(h);
    });

    // 确保 pendingMap 与 seenObj 100% 一致，杜绝数字打架
    for (const [h, rec] of [...pendingMap.entries()]) {
      if (!seenObj[h] || prevDone[h]) {
        pendingMap.delete(h);
      } else {
        const mask = seenObj[h];
        const fy = (mask & 1) !== 0;
        const vf = (mask & 2) !== 0;
        const zh = (mask & 4) !== 0;
        if (fy && vf && zh) {
          pendingMap.delete(h);
        } else {
          rec.followsYou = fy;
          rec.verified = vf;
          rec.isChinese = zh;
        }
      }
    }

    const finalTally = tallySeenObj(seenObj, prevDone);
    const notFollowingBack = sortPendingList([...pendingMap.values()]);
    const isCompleted = !scanCancel && !cooldownInfo;
    const effectiveTotal = isCompleted
      ? finalTally.scanned
      : Math.max(finalTally.scanned, apiTotalHint || 0);

    const updated = {
      scanVer: 3,
      myHandle: me,
      lastScanAt: now,
      isPartial: !isCompleted,
      scannedCount: finalTally.scanned,
      followingCount: effectiveTotal,
      mutualCount: finalTally.mutual,
      notBackCount: finalTally.notBack,
      nonVerifiedCount: finalTally.nonV,
      nonChineseCount: finalTally.nonZh,
      notFollowingBack,
      unfollowedDone: prevDone
    };
    await chrome.storage.local.set({ mutualData: updated });

    if (isCompleted) {
      await chrome.storage.local.remove(SCAN_SESSION_KEY).catch(() => {});
      await chrome.runtime.sendMessage({
        type: "mutualScanCompleted",
        handle: me,
        scanned: finalTally.scanned,
        notBack: notFollowingBack.length,
        usedMultiRound: canResume
      }).catch(() => {});
      await reportScan({
        scanning: false,
        waitingReset: false,
        resetAt: 0,
        scanned: finalTally.scanned,
        totalHint: finalTally.scanned,
        notBack: notFollowingBack.length,
        message: `扫描完成，共 ${finalTally.scanned} 人 · 待清理 ${notFollowingBack.length} 人`,
        kind: "ok"
      });
      return;
    }

    // 保存未完成断点（用于冷却自动续扫或稍后手动续扫）
    session.cursor = lastResumeCursor;
    session.totalHint = effectiveTotal;
    session.updatedAt = now;
    session.seen = seenObj;
    await saveScanSession(session);

    if (cooldownInfo) {
      await chrome.runtime.sendMessage({
        type: "mutualScanCooldown",
        handle: me,
        resetAtMs: cooldownInfo.resetAtMs,
        proactive: cooldownInfo.proactive,
        scanned: finalTally.scanned,
        totalHint: effectiveTotal,
        notBack: notFollowingBack.length
      }).catch(() => {});
    } else {
      await reportScan({
        scanning: false,
        waitingReset: false,
        resetAt: 0,
        scanned: finalTally.scanned,
        totalHint: effectiveTotal,
        notBack: notFollowingBack.length,
        message: `已暂停并保存断点（已扫 ${finalTally.scanned}${effectiveTotal > finalTally.scanned ? "/" + effectiveTotal : ""} 人）`,
        kind: "warn"
      });
    }
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === "detectMyHandle") {
      sendResponse({ ok: true, handle: detectMyHandle() });
      return false;
    }
    if (msg?.type === "checkHookReady") {
      askPageHook("getTemplateState", {}, 600).then(st => {
        const injected = !(st?.error === "hook_timeout" || st?.error === "post_failed");
        sendResponse({ ok: true, injected, ready: !!st?.ready, totalHint: Number(st?.totalHint) || 0 });
      });
      return true;
    }
    if (msg?.type === "startFollowingScan") {
      runFollowingScan(msg.handle, { fresh: !!msg.fresh, isAutoResume: !!msg.isAutoResume });
      sendResponse({ ok: true });
      return false;
    }
    if (msg?.type === "stopFollowingScan") {
      scanCancel = true;
      sendResponse({ ok: true });
      return false;
    }
    if (msg?.type === "xmcHeartbeat") {
      if ((scanning || activeOps > 0) && !keepAlivePort) startKeepAlive();
      sendResponse({ ok: true, scanning, activeOps });
      return false;
    }
    if (msg?.type === "tryInlineUnfollow") {
      (async () => {
        activeOps++;
        startKeepAlive();
        try {
          const cell = findVisibleCellByHandle(msg.handle);
          if (!cell) { sendResponse({ found: false }); return; }
          cell.scrollIntoView({ behavior: scrollMode(), block: "center" });
          await sleep(randInt(220, 450));
          const res = await execDomUnfollow(cell);
          sendResponse(Object.assign({ found: true }, res));
        } finally {
          activeOps = Math.max(0, activeOps - 1);
          stopKeepAliveIfIdle();
        }
      })();
      return true;
    }
    if (msg?.type === "spaNavigateProfile") {
      (async () => {
        activeOps++;
        startKeepAlive();
        try {
          const clean = String(msg.handle || "").trim().replace(/^@/, "").toLowerCase();
          if (!clean) { sendResponse({ ok: false }); return; }
          if (!document.querySelector('main, [data-testid="primaryColumn"]')) {
            sendResponse({ ok: false, splashStuck: true });
            return;
          }
          const targetPath = `/${clean}`;
          if (location.pathname.toLowerCase() !== targetPath) {
            try {
              window.history.pushState({}, "", targetPath);
              window.dispatchEvent(new PopStateEvent("popstate"));
            } catch (e) {
              sendResponse({ ok: false });
              return;
            }
            for (let i = 0; i < 20; i++) {
              await sleep(160);
              if (location.pathname.toLowerCase() === targetPath) break;
            }
          }
          let ready = false;
          for (let w = 0; w < 26; w++) {
            const primary = document.querySelector('[data-testid="primaryColumn"]');
            const txtOk = primary && (primary.innerText || "").toLowerCase().includes(`@${clean}`);
            if (txtOk && !isProfileLoading(primary)) {
              ready = true;
              break;
            }
            await sleep(180);
          }
          sendResponse({ ok: ready });
        } finally {
          activeOps = Math.max(0, activeOps - 1);
          stopKeepAliveIfIdle();
        }
      })();
      return true;
    }
    if (msg?.type === "execProfileUnfollow") {
      (async () => {
        activeOps++;
        startKeepAlive();
        try {
          let mounted = false;
          for (let m = 0; m < 24; m++) {
            if (document.querySelector('main, [data-testid="primaryColumn"]')) { mounted = true; break; }
            await sleep(250);
          }
          if (!mounted) {
            sendResponse({ ok: false, splashStuck: true, error: "X 页面卡在黑底白 X 启动屏（临时限流或网络拥堵）" });
            return;
          }
          await closeSubscribeModalIfOpen();
          const primary = document.querySelector('[data-testid="primaryColumn"]') || document.querySelector("main") || document.body;
          const cleanHandle = String(msg.handle || "").trim().replace(/^@/, "").toLowerCase();
          if (cleanHandle) {
            let matched = false;
            for (let h = 0; h < 12; h++) {
              if ((primary.innerText || "").toLowerCase().includes(`@${cleanHandle}`)) { matched = true; break; }
              await sleep(200);
            }
            if (!matched && !location.pathname.toLowerCase().includes(`/${cleanHandle}`)) {
              sendResponse({ ok: false, error: `主页未切换到 @${cleanHandle}，已跳过防误取关` });
              return;
            }
          }
          await dismissProfileWarningIfPresent(primary);
          await waitProfileSettled(primary, cleanHandle, 4200);
          let targetBtn = null;
          let sawFollowOnly = false;
          for (let w = 0; w < 18; w++) {
            if (await dismissProfileWarningIfPresent(primary)) {
              await sleep(250);
              continue;
            }
            targetBtn = [...primary.querySelectorAll('[data-testid$="-unfollow"], [data-testid="unfollow"]')].find(b =>
              isVisible(b) && !b.closest("article") && !isSubscribeOrDialogEl(b) && !isFollowBtnStrict(b)
            );
            if (!targetBtn) {
              targetBtn = [...primary.querySelectorAll('button[aria-label], [role="button"][aria-label]')].find(b => {
                if (!isVisible(b) || b.closest("article") || isSubscribeOrDialogEl(b) || isFollowBtnStrict(b)) return false;
                const aria = (b.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
                return /^(正在关注|Following|取消关注|Unfollow|フォロー中|팔로잉)(?:\s+@|\s*$)/i.test(aria);
              });
            }
            if (targetBtn) break;
            const alreadyFollow = [...primary.querySelectorAll('[data-testid$="-follow"], [data-testid="follow"]')].find(b =>
              isVisible(b) && !b.closest("article") && !isSubscribeOrDialogEl(b)
            );
            if (alreadyFollow) { sawFollowOnly = true; break; }
            await sleep(250);
          }
          if (!targetBtn && sawFollowOnly) {
            await sleep(650);
            const lateUnfollow = [...primary.querySelectorAll('[data-testid$="-unfollow"], [data-testid="unfollow"]')].find(b =>
              isVisible(b) && !b.closest("article") && !isSubscribeOrDialogEl(b) && !isFollowBtnStrict(b)
            );
            if (!lateUnfollow) {
              sendResponse({ ok: true, already: true });
              return;
            }
            targetBtn = lateUnfollow;
          }
          const scope = targetBtn ? (targetBtn.parentElement || primary) : primary;
          const res = await execDomUnfollow(scope);
          sendResponse(res);
        } finally {
          activeOps = Math.max(0, activeOps - 1);
          stopKeepAliveIfIdle();
        }
      })();
      return true;
    }
  });
})();
