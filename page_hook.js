// 互关清理 · 陈铭 — MAIN 世界被动 API 监听、限流响应头读取与极速游标分页（零硬编码 Token / queryId）
(() => {
  if (window.__xmcApiHookLoaded) return;
  window.__xmcApiHookLoaded = true;

  let template = null; // { originAndPath, searchParams, headers, variables }
  let totalHint = 0;
  let lastRateLimit = { limit: null, remaining: null, resetAt: 0 };
  // 缓存页面首次加载时被动捕获的数据，避免 content.js 在 document_idle 加载后丢失首屏白白多发一次请求
  const passiveBufferMap = new Map();
  let passiveLastCursor = "";
  let passiveUpdatedAt = 0;

  // 143 个严格非日文 JIS X 0208 的纯简体汉字
  const SIMPLIFIED_ONLY_RE = /[这们为说对让给关评赞币链创业脑软频录联习验资讯视设计开运营赚钱项实战货涨蓝贴鸡爱妈华陆书买产亲亿仅众优伟传伤伦债储兑兰兴养农净减凑凤凯击划刘则刚删剂剑剧劝办务动劳势协卖卢卫历厉压厌厕厢变叠吗吧呐呗呢咱响哑哗哟哪唤啥啦喂喔么谁觉还经欢谢搞帮进过问样时间发现题应该长记每坚卡费转论丝账员师红陈张杨赵郑孙马邓许吕苏贾阎钟谭邹顾龙赖龚晓阳轩泽诺琪奶柠樱喵爷爸贝铭鹏飞鑫硕]/;
  const CN_LOCATION_RE = /(中国|中國|北京|上海|深圳|广州|廣州|杭州|成都|重庆|重慶|南京|武汉|武漢|西安|苏州|蘇州|香港|台湾|台灣|台北|高雄|澳门|澳門|新加坡|\b(?:china|beijing|shanghai|shenzhen|guangzhou|hangzhou|chengdu|taipei|taiwan|hong\s*kong)\b)/i;
  const JP_KR_LOCATION_RE = /(日本|東京|大阪|京都|福岡|名古屋|北海道|横浜|韓国|서울|대한민국|\b(?:japan|tokyo|osaka|kyoto|korea|seoul)\b)/i;

  function stripDecorKana(s) {
    let t = String(s || "");
    // 排除片假名分隔点「・」、长音符「ー」、颜文字重复符「ヽヾ」等非文字假名符号
    t = t.replace(/[\u30a0\u30fb\u30fc\u30fd\u30fe\u30ff\u309b-\u309e]/g, " ");
    // 排除颜文字里常用的孤立片假名/平假名符号（如 ¯\_(ツ)_/¯、(ノへ￣、)）
    t = t.replace(/[^\u4e00-\u9fffA-Za-z0-9][ツッノソシへっ][^\u4e00-\u9fffA-Za-z0-9]/g, " ");
    // 中文网友高频使用的装饰性「の」（如「天気の子」「小柚の日常」）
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

  function pickSafeHeaders(rawHeaders) {
    const out = {};
    const allow = new Set([
      "authorization",
      "x-csrf-token",
      "x-twitter-active-user",
      "x-twitter-auth-type",
      "x-twitter-client-language",
      "x-client-uuid"
    ]);
    try {
      if (!rawHeaders) return out;
      if (rawHeaders instanceof Headers) {
        rawHeaders.forEach((v, k) => {
          const lk = k.toLowerCase();
          if (allow.has(lk)) out[lk] = v;
        });
      } else if (Array.isArray(rawHeaders)) {
        for (const [k, v] of rawHeaders) {
          const lk = String(k || "").toLowerCase();
          if (allow.has(lk)) out[lk] = String(v);
        }
      } else if (typeof rawHeaders === "object") {
        for (const [k, v] of Object.entries(rawHeaders)) {
          const lk = k.toLowerCase();
          if (allow.has(lk)) out[lk] = String(v);
        }
      }
    } catch (e) {}
    if (!out["x-csrf-token"]) {
      const m = document.cookie.match(/(?:^|;\s*)ct0=([^;]+)/);
      if (m) out["x-csrf-token"] = decodeURIComponent(m[1]);
    }
    return out;
  }

  function readRateHeaders(source) {
    const out = { limit: null, remaining: null, resetAt: 0 };
    try {
      const getH = key => {
        if (!source) return null;
        if (typeof source.get === "function") return source.get(key);
        if (typeof source.getResponseHeader === "function") return source.getResponseHeader(key);
        return null;
      };
      const lim = parseInt(getH("x-rate-limit-limit"), 10);
      const rem = parseInt(getH("x-rate-limit-remaining"), 10);
      const rst = parseInt(getH("x-rate-limit-reset"), 10);
      const rta = parseInt(getH("retry-after"), 10);
      if (Number.isFinite(lim) && lim > 0) out.limit = lim;
      if (Number.isFinite(rem) && rem >= 0) out.remaining = rem;
      if (Number.isFinite(rst) && rst > 1e9) {
        out.resetAt = rst * 1000;
      } else if (Number.isFinite(rta) && rta > 0 && rta <= 3600) {
        out.resetAt = Date.now() + rta * 1000;
      }
      if (out.limit !== null || out.remaining !== null || out.resetAt > 0) {
        lastRateLimit = {
          limit: out.limit !== null ? out.limit : lastRateLimit.limit,
          remaining: out.remaining !== null ? out.remaining : lastRateLimit.remaining,
          resetAt: out.resetAt > 0 ? out.resetAt : lastRateLimit.resetAt
        };
      }
    } catch (e) {}
    return out;
  }

  const FOLLOWING_API_RE = /\/(?:i\/api\/)?graphql\/[^/]+\/(?:Following|followingQuery)(?:\?|$)/i;
  const USER_META_API_RE = /\/(?:i\/api\/)?graphql\/[^/]+\/(?:Following|followingQuery|UserByScreenName|userByScreenNameQuery|profileQuery)(?:\?|$)/i;

  function pickCount(...vals) {
    for (const v of vals) {
      if (v === undefined || v === null || v === "") continue;
      const n = Number(v);
      if (Number.isFinite(n) && n >= 0) return Math.floor(n);
    }
    return -1;
  }

  function extractUser(res) {
    try {
      const u = res?.user_results?.result || res?.result || res;
      if (!u || typeof u !== "object" || u.__typename === "UserUnavailable") return null;
      const legacy = u.legacy || {};
      const core = u.core || {};
      const rel = u.relationship_perspectives || u.relationship || {};
      const rc = u.relationship_counts || {};
      const handle = String(core.screen_name || legacy.screen_name || u.screen_name || "").trim().toLowerCase();
      if (!handle || !/^[a-z0-9_]{1,15}$/.test(handle)) return null;
      const name = String(core.name || legacy.name || u.name || handle).slice(0, 48);
      const bio = String(u.profile_bio?.description || legacy.description || u.description || "").replace(/\s+/g, " ").trim().slice(0, 180);
      const locRaw = typeof u.location === "string" ? u.location : (u.location?.location || legacy.location || "");
      const loc = String(locRaw || "").replace(/\s+/g, " ").trim().slice(0, 60);
      const isChinese = isChineseAccount(name, bio, loc);
      const avatar = String(u.avatar?.image_url || legacy.profile_image_url_https || u.profile_image_url_https || "");
      const defaultAvatar = !!(legacy.default_profile_image || /default_profile/i.test(avatar));
      const followersCount = pickCount(rc.followers, rc.followers_count, legacy.followers_count, u.followers_count, u.follower_count);
      const vType = String(u.verification?.verified_type || legacy.verified_type || u.verified_type || "").trim();
      const verified = !!(
        u.is_blue_verified === true ||
        u.verification?.is_blue_verified === true ||
        legacy.verified === true ||
        u.verification?.verified === true ||
        /^(Blue|Business|Government)$/i.test(vType)
      );
      const followsYou = typeof rel.followed_by === "boolean"
        ? rel.followed_by
        : (typeof legacy.followed_by === "boolean"
          ? legacy.followed_by
          : (typeof u.followed_by === "boolean" ? u.followed_by : false));
      const isCurrentlyFollowing = typeof rel.following === "boolean"
        ? rel.following
        : (typeof legacy.following === "boolean"
          ? legacy.following
          : (typeof u.following === "boolean" ? u.following : true));
      return {
        handle,
        name,
        bio,
        loc,
        followersCount,
        defaultAvatar,
        isChinese,
        avatar,
        verified,
        followsYou,
        isCurrentlyFollowing,
        _src: "api"
      };
    } catch (e) {
      return null;
    }
  }

  function isValidCursorStr(v) {
    if (typeof v !== "string") return false;
    const s = v.trim();
    if (!s || s === "0" || /^0\|/.test(s)) return false;
    return s.length >= 6;
  }

  function parseFollowingJson(json) {
    const userMap = new Map();
    const addUser = raw => {
      const u = extractUser(raw);
      if (u && !userMap.has(u.handle)) userMap.set(u.handle, u);
    };
    let explicitCursor = "";
    let edgeCursor = "";
    let patternCursor = "";
    const cursorKeysFound = [];
    const noteKey = k => {
      if (cursorKeysFound.length < 12 && !cursorKeysFound.includes(k)) cursorKeysFound.push(k);
    };
    const pathHandle = (location.pathname.match(/^\/([A-Za-z0-9_]{1,15})\/following/i)?.[1] || "").toLowerCase();
    try {
      const seen = new Set();
      const walk = (node, depth, keyHint) => {
        if (!node || typeof node !== "object" || depth > 20 || seen.has(node)) return;
        seen.add(node);

        if (Array.isArray(node)) {
          for (const item of node) walk(item, depth + 1, keyHint);
          return;
        }

        const isTimelineOwner = !!(
          (node.timeline && typeof node.timeline === "object") ||
          (node.timeline_v2 && typeof node.timeline_v2 === "object") ||
          (node.following_timeline && typeof node.following_timeline === "object") ||
          (node.following && typeof node.following === "object") ||
          (node.followers_timeline && typeof node.followers_timeline === "object") ||
          Array.isArray(node.edges)
        );
        const nodeHandle = String(node.core?.screen_name || node.legacy?.screen_name || node.screen_name || "").toLowerCase();
        if (isTimelineOwner || (depth <= 3 && pathHandle && nodeHandle === pathHandle)) {
          const fCount = Number(node.legacy?.friends_count || node.relationship_counts?.following || node.following_count || node.friends_count || 0);
          if (fCount > 0 && fCount < 500000) {
            totalHint = fCount;
          }
        }

        const id = String(node.entryId || node.entry_id || "");
        const cType = String(node.content?.cursorType || node.cursorType || node.cursor_type || "");
        const isTopCursor = /^cursor-top/i.test(id) || /^top$/i.test(cType) || /^(top|prev|previous|start)/i.test(keyHint || "");
        if (!isTopCursor && (/cursor-bottom/i.test(id) || /^bottom$/i.test(cType))) {
          const cVal = node.content?.value || node.value || node.cursor || "";
          if (isValidCursorStr(cVal)) {
            explicitCursor = cVal.trim();
            noteKey(`bottom:${cVal.slice(0, 10)}`);
          }
        }
        if (id.startsWith("user-") || node.content?.itemContent?.itemType === "TimelineUser") {
          addUser(node.content?.itemContent || node);
          return;
        }

        const pi = node.page_info || node.pageInfo;
        if (pi && typeof pi === "object") {
          const ec = pi.end_cursor || pi.endCursor || pi.next_cursor || pi.nextCursor;
          if (isValidCursorStr(ec)) {
            explicitCursor = ec.trim();
            noteKey(`pageInfo:${ec.slice(0, 10)}`);
          }
        }
        const si = node.slice_info || node.sliceInfo;
        if (si && typeof si === "object") {
          const nc = si.next_cursor || si.nextCursor;
          if (isValidCursorStr(nc)) {
            explicitCursor = nc.trim();
            noteKey(`sliceInfo:${nc.slice(0, 10)}`);
          }
        }
        for (const ck of ["bottom_cursor", "bottomCursor", "cursor_bottom", "cursorBottom", "end_cursor", "endCursor", "next_cursor", "nextCursor", "next_cursor_str", "nextCursorStr"]) {
          if (isValidCursorStr(node[ck])) {
            explicitCursor = node[ck].trim();
            noteKey(`${ck}:${node[ck].slice(0, 10)}`);
          }
        }
        if (!isTopCursor && typeof node.cursor === "string" && isValidCursorStr(node.cursor)) {
          if (node.node && typeof node.node === "object") {
            edgeCursor = node.cursor.trim();
            noteKey(`edge.cursor:${node.cursor.slice(0, 10)}`);
          } else if (/cursor|bottom|next|end/i.test(keyHint || "")) {
            explicitCursor = node.cursor.trim();
            noteKey(`hint.${keyHint}:${node.cursor.slice(0, 10)}`);
          }
        }

        let isUserObj = false;
        if (node.user_results?.result) {
          addUser(node.user_results.result);
        } else if (
          (node.__typename === "User" || node.relationship_perspectives || node.legacy?.followed_by !== undefined) &&
          (node.core?.screen_name || node.legacy?.screen_name || node.screen_name)
        ) {
          if (!isTimelineOwner) addUser(node);
          isUserObj = true;
        }

        for (const k of Object.keys(node)) {
          if (k === "legacy" || k === "core" || k === "avatar" || k === "verification" || k === "relationship_perspectives") continue;
          const v = node[k];
          if (typeof v === "string") {
            if (!isTopCursor && !/(top|prev|previous|start|id_str|rest_id|user_id)/i.test(k) && /^[1-9]\d{6,}\|\d{6,}$/.test(v.trim())) {
              patternCursor = v.trim();
              noteKey(`pat.${k}:${v.slice(0, 10)}`);
            }
            continue;
          }
          if (v && typeof v === "object") {
            if (isUserObj && depth > 3 && !/(timeline|following|list|edge|page|slice|cursor|instruction|entri)/i.test(k)) continue;
            walk(v, depth + 1, k);
          }
        }
      };
      walk(json?.data || json, 0, "root");
    } catch (e) {}
    const nextCursor = explicitCursor || edgeCursor || patternCursor || "";
    const cursorDiag = nextCursor ? "" : cursorKeysFound.join(",");
    return { users: [...userMap.values()], nextCursor, totalHint, cursorDiag };
  }

  function parseUserMetaJson(json) {
    try {
      const r = json?.data?.user?.result || json?.data?.user_result_by_screen_name?.result;
      const cnt = Number(r?.legacy?.friends_count || r?.relationship_counts?.following || 0);
      const sn = String(r?.core?.screen_name || r?.legacy?.screen_name || "").toLowerCase();
      const pathHandle = (location.pathname.match(/^\/([A-Za-z0-9_]{1,15})(?:\/|$)/i)?.[1] || "").toLowerCase();
      if (cnt > 0 && sn && (!pathHandle || pathHandle === sn)) {
        totalHint = cnt;
        window.postMessage({ source: "xmc-api-hook", type: "profileMeta", screenName: sn, followingCount: cnt }, "*");
      }
    } catch (e) {}
  }

  function bufferPassiveBatch(parsed) {
    if (Array.isArray(parsed.users)) {
      for (const u of parsed.users) {
        if (!u || !u.handle) continue;
        if (!u.isCurrentlyFollowing) { passiveBufferMap.delete(u.handle); continue; }
        passiveBufferMap.set(u.handle, u);
      }
    }
    if (parsed.nextCursor && !/^0\|/.test(parsed.nextCursor)) {
      passiveLastCursor = parsed.nextCursor;
    }
    passiveUpdatedAt = Date.now();
  }

  function captureTemplate(urlStr, headers) {
    try {
      if (!FOLLOWING_API_RE.test(urlStr)) return;
      const u = new URL(urlStr, location.origin);
      const vars = JSON.parse(u.searchParams.get("variables") || "{}");
      const prevKey = String(template?.variables?.userId || template?.variables?.screenName || "").toLowerCase();
      const nextKey = String(vars.userId || vars.screenName || "").toLowerCase();
      const changedUser = !!(prevKey && nextKey && prevKey !== nextKey);
      if (changedUser) {
        totalHint = 0;
        passiveBufferMap.clear();
        passiveLastCursor = "";
      }
      template = {
        originAndPath: u.origin + u.pathname,
        searchParams: u.searchParams.toString(),
        headers: pickSafeHeaders(headers),
        variables: vars
      };
      window.postMessage({ source: "xmc-api-hook", type: "templateReady", userId: nextKey, reset: changedUser }, "*");
    } catch (e) {}
  }

  // 1. 监听 fetch
  const origFetch = window.fetch;
  window.fetch = function(input, init) {
    let urlStr = "";
    let hdrs = null;
    try {
      urlStr = typeof input === "string" ? input : (input?.url || "");
      hdrs = init?.headers || (input instanceof Request ? input.headers : null);
      if (FOLLOWING_API_RE.test(urlStr)) {
        captureTemplate(urlStr, hdrs);
      }
    } catch (e) {}
    const promise = origFetch.apply(this, arguments);
    if (USER_META_API_RE.test(urlStr)) {
      promise.then(res => {
        if (!res) return;
        const rateLimit = FOLLOWING_API_RE.test(urlStr) ? readRateHeaders(res.headers) : null;
        if (!res.ok) return;
        const clone = res.clone();
        clone.json().then(json => {
          if (FOLLOWING_API_RE.test(urlStr)) {
            const parsed = parseFollowingJson(json);
            if (parsed.users.length || parsed.nextCursor) {
              bufferPassiveBatch(parsed);
              window.postMessage({
                source: "xmc-api-hook",
                type: "followingBatch",
                users: parsed.users,
                nextCursor: parsed.nextCursor,
                totalHint: parsed.totalHint,
                rateLimit
              }, "*");
            }
          } else {
            parseUserMetaJson(json);
          }
        }).catch(() => {});
      }).catch(() => {});
    }
    return promise;
  };

  // 2. 监听 XMLHttpRequest
  const origOpen = XMLHttpRequest.prototype.open;
  const origSetHeader = XMLHttpRequest.prototype.setRequestHeader;
  const origSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function(method, url) {
    try {
      this.__xmcUrl = String(url || "");
      this.__xmcHeaders = {};
    } catch (e) {}
    return origOpen.apply(this, arguments);
  };

  XMLHttpRequest.prototype.setRequestHeader = function(k, v) {
    try {
      if (this.__xmcHeaders && k) this.__xmcHeaders[k] = v;
    } catch (e) {}
    return origSetHeader.apply(this, arguments);
  };

  XMLHttpRequest.prototype.send = function() {
    try {
      const urlStr = this.__xmcUrl || "";
      if (FOLLOWING_API_RE.test(urlStr)) {
        captureTemplate(urlStr, this.__xmcHeaders);
      }
      if (USER_META_API_RE.test(urlStr)) {
        this.addEventListener("load", () => {
          const rateLimit = FOLLOWING_API_RE.test(urlStr) ? readRateHeaders(this) : null;
          if (this.status !== 200 || !this.responseText) return;
          try {
            const json = JSON.parse(this.responseText);
            if (FOLLOWING_API_RE.test(urlStr)) {
              const parsed = parseFollowingJson(json);
              if (parsed.users.length || parsed.nextCursor) {
                bufferPassiveBatch(parsed);
                window.postMessage({
                  source: "xmc-api-hook",
                  type: "followingBatch",
                  users: parsed.users,
                  nextCursor: parsed.nextCursor,
                  totalHint: parsed.totalHint,
                  rateLimit
                }, "*");
              }
            } else {
              parseUserMetaJson(json);
            }
          } catch (e) {}
        });
      }
    } catch (e) {}
    return origSend.apply(this, arguments);
  };

  // 3. 响应 content.js 的状态查询与极速游标分页请求
  window.addEventListener("message", async ev => {
    if (ev.source !== window || !ev.data || ev.data.source !== "xmc-cs") return;
    if (ev.data.type === "getTemplateState") {
      window.postMessage({
        source: "xmc-api-hook",
        type: "templateState",
        reqId: ev.data.reqId,
        ready: !!template,
        totalHint,
        rateLimit: lastRateLimit,
        passiveUsers: [...passiveBufferMap.values()],
        passiveCursor: passiveLastCursor,
        passiveUpdatedAt
      }, "*");
      return;
    }
    if (ev.data.type === "fetchFollowingPage") {
      const reqId = ev.data.reqId;
      if (!template) {
        window.postMessage({ source: "xmc-api-hook", type: "fetchFollowingPageRes", reqId, ok: false, error: "no_template" }, "*");
        return;
      }
      try {
        const sp = new URLSearchParams(template.searchParams);
        const vars = Object.assign({}, template.variables, {
          count: Math.min(200, Math.max(20, Number(ev.data.count) || 100)),
          includePromotedContent: false
        });
        if (ev.data.cursor) vars.cursor = String(ev.data.cursor);
        else delete vars.cursor;
        sp.set("variables", JSON.stringify(vars));
        const url = `${template.originAndPath}?${sp.toString()}`;
        const hdrs = pickSafeHeaders(template.headers);
        const res = await origFetch.call(window, url, {
          method: "GET",
          credentials: "include",
          headers: hdrs
        });
        const rateLimit = readRateHeaders(res.headers);
        if (res.status === 429) {
          window.postMessage({
            source: "xmc-api-hook",
            type: "fetchFollowingPageRes",
            reqId,
            ok: false,
            rateLimited: true,
            status: 429,
            rateLimit
          }, "*");
          return;
        }
        if (!res.ok) {
          window.postMessage({
            source: "xmc-api-hook",
            type: "fetchFollowingPageRes",
            reqId,
            ok: false,
            status: res.status,
            rateLimit
          }, "*");
          return;
        }
        const json = await res.json();
        const isErr88 = Array.isArray(json?.errors) && json.errors.some(e => Number(e?.code) === 88 || /rate limit/i.test(String(e?.message || "")));
        if (isErr88) {
          window.postMessage({
            source: "xmc-api-hook",
            type: "fetchFollowingPageRes",
            reqId,
            ok: false,
            rateLimited: true,
            status: 429,
            rateLimit
          }, "*");
          return;
        }
        const parsed = parseFollowingJson(json);
        window.postMessage({
          source: "xmc-api-hook",
          type: "fetchFollowingPageRes",
          reqId,
          ok: true,
          status: 200,
          users: parsed.users,
          nextCursor: parsed.nextCursor,
          totalHint: parsed.totalHint,
          cursorDiag: parsed.cursorDiag || "",
          rateLimit
        }, "*");
      } catch (e) {
        window.postMessage({ source: "xmc-api-hook", type: "fetchFollowingPageRes", reqId, ok: false, error: String(e?.message || e) }, "*");
      }
    }
  });
})();
