/* PLUS_ALPHA — 학습 엔진과 화면
 * 기록은 이 기기(IndexedDB)에 저장하고, 로그인하면 계정(Supabase)과 맞춘다.
 * 규칙
 *  - ATTEMPTS        : 정답 또는 오답으로 판정된 제출 수 (미응답 제외)
 *  - SKIPPED         : 미응답(건너뛰기) 수. ATTEMPTS와 따로 센다.
 *  - UNIQUE_WORDS    : 한 번 이상 제출한 서로 다른 단어 수
 *  - MASTERED_WORDS  : 판정 기준 미확정 (P1). 표시하지 않는다.
 *  - SPEED           : 세션 속도 점수 0~100. 정답마다 응답 시간으로 0~100점(1.5초 이하 100, 10초 이상 0),
 *                      합계를 '제출한 문제 수'(미응답 제외)로 나눈다. 오답은 0점이라 찍으면 손해, 미응답은 영향 없음.
 *  - 모든 기록에는 출제 당시 문제·정답·데이터 버전을 함께 저장한다.
 */
(function () {
  "use strict";

  /* ── 다른 사이트 안에 몰래 넣어 쓰지 못하게(클릭재킹 방지) ──
   * GitHub Pages는 응답 헤더(frame-ancestors, X-Frame-Options)를 못 바꾸므로 스크립트로 막는다. */
  if (window.top !== window.self) {
    document.documentElement.style.display = "none";
    try { window.top.location.replace(window.location.href); } catch (e) {}
    return;
  }

  /* ── Storage ─────────────────────────────────────────── */
  var NS = "pa.v1.";
  var RX = {
    id: /^[A-Za-z][A-Za-z0-9_-]{0,63}$/,
    setId: /^[A-Z][A-Z0-9_]{0,59}$/,
    wordId: /^[A-Z]{3}_W_\d{6}$/,
    uid: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  };
  function load(key, fallback) {
    var v = null;
    try { v = localStorage.getItem(NS + key); return v ? JSON.parse(v) : fallback; }
    catch (e) {
      // 깨진 값은 덮어쓰기 전에 따로 보관해 둔다 (복구 가능성 유지)
      try { if (v) localStorage.setItem(NS + key + ".corrupt-" + Date.now(), v); } catch (x) {}
      return fallback;
    }
  }
  var storageOk = true;
  function save(key, value) {
    try { localStorage.setItem(NS + key, JSON.stringify(value)); }
    catch (e) { storageWarn(); }
  }
  function storageWarn() { if (storageOk) { storageOk = false; toast("이 브라우저에서는 기록을 저장할 수 없습니다.\n로그인하면 계정에 저장됩니다."); } }

  var DATA = (window.PA_DATA || []).slice().sort(function (a, b) {
    return a.subject < b.subject ? -1 : a.subject > b.subject ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;   // ID에 과목·난이도·번호가 들어 있으므로 ID순 = 난이도순
  });
  // 키로 찾는 표는 프로토타입 없는 객체로: "constructor" 같은 주소로 들어와도 엉뚱한 값이 나오지 않게
  var SETS = Object.create(null); DATA.forEach(function (s) { SETS[s.id] = s; });
  var WORDS = Object.create(null), WORD_SET = Object.create(null); DATA.forEach(function (s) { s.words.forEach(function (w) { WORDS[w.id] = w; WORD_SET[w.id] = s; }); });

  // 진행 중 세션이 이어 풀 수 있는 모양인지. 자리(index)와 기록 목록은 여기서 바로잡는다
  function okActive(x) {
    if (!x || typeof x !== "object" || !RX.id.test(x.id) || ["RECALL", "TEST"].indexOf(x.mode) < 0 || !Array.isArray(x.queue) || !x.queue.length) return false;
    if (!x.queue.every(function (p) { return p && typeof p.prompt === "string" && typeof p.answer === "string" && RX.wordId.test(p.wordId) && Array.isArray(p.accepted) && (x.mode !== "TEST" || Array.isArray(p.choices)); })) return false;
    x.recordIds = Array.isArray(x.recordIds) ? x.recordIds.filter(function (id) { return RX.id.test(id); }) : [];
    var sp = {}; Object.keys(x.spent && typeof x.spent === "object" ? x.spent : {}).forEach(function (i) { if (/^\d{1,3}$/.test(i) && x.spent[i] >= 0 && x.spent[i] <= 864e5) sp[i] = +x.spent[i]; }); x.spent = sp;   // 문제마다 본 시간
    x.index = Math.max(0, Math.min(Math.floor(+x.index || 0), x.queue.length));
    var sh = x.shown;   // RECALL: 지금 문제의 정답을 이미 봤는지
    if (x.mode === "RECALL" && sh && typeof sh === "object" && sh.i === x.index && sh.ms >= 0 && sh.ms <= 864e5) x.shown = { i: sh.i, typed: typeof sh.typed === "string" ? sh.typed.slice(0, 60) : "", ms: +sh.ms };
    else delete x.shown;
    return true;
  }
  function loadActive() {           // 주인별 진행 중 세션: { guest | userId : { setId: 세션 } }
    var a = load("active2", null), out = { guest: {} };
    var here = /^#\/play/.test(location.hash) ? loadPlaying() : null;   // 이 탭에서 풀던 세트: 1번 문제에서 새로고침해도 이어 가게 남긴다
    if (!a || typeof a !== "object" || Array.isArray(a)) a = { guest: load("active", {}) };   // 예전 형식은 로그인 전 것으로 본다
    actRaw = Object.create(null); actBase = Object.create(null);
    eachActive(a, function (o, k, x) { actRaw[o + "|" + k] = JSON.stringify(x); });
    // 주인 키(guest 또는 계정 id) → { 세트 키 → 세션 }. 형식이 다르면 버린다.
    Object.keys(a).forEach(function (o) {
      if ((o !== "guest" && !RX.uid.test(o)) || !a[o] || typeof a[o] !== "object") return;
      var m = out[o] = {};
      Object.keys(a[o]).forEach(function (k) { var x = a[o][k]; if (RX.setId.test(k) && okActive(x) && (x.index > 0 || x.recordIds.length || k === here)) m[k] = x; });   // 한 문제도 안 푼 세션은 버림
    });
    eachActive(out, function (o, k, x) { actBase[o + "|" + k] = JSON.stringify(x); });
    return out;
  }
  /* 진행 목록(active2)은 여러 탭이 함께 쓴다. 통째로 덮어쓰면 다른 탭에서 풀던 세션이 사라지므로,
   * 저장할 때마다 저장소의 것을 다시 읽어 이 탭이 바꾼 칸만 바꾸고, 바꾸지 않은 칸은 저장소의 것을 따른다.
   *  actBase: 마지막으로 저장소와 맞춘 때의 내 세션 · actRaw: 그때 저장소에 있던 값 */
  function eachActive(a, fn) { Object.keys(a || {}).forEach(function (o) { if (a[o] && typeof a[o] === "object") Object.keys(a[o]).forEach(function (k) { fn(o, k, a[o][k]); }); }); }
  function saveActive() {
    var st = load("active2", null), mineNow = state.activeAll;
    if (!storageOk || !st || typeof st !== "object" || Array.isArray(st)) st = {};
    var cur = Object.create(null), keys = Object.create(null);
    eachActive(mineNow, function (o, k, x) { cur[o + "|" + k] = JSON.stringify(x); keys[o + "|" + k] = 1; });
    Object.keys(actBase).forEach(function (id) { keys[id] = 1; });
    eachActive(st, function (o, k) { keys[o + "|" + k] = 1; });
    Object.keys(keys).forEach(function (id) {
      var i = id.indexOf("|"), o = id.slice(0, i), k = id.slice(i + 1);
      if ((o !== "guest" && !RX.uid.test(o)) || !RX.setId.test(k)) return;
      if (cur[id] !== actBase[id]) {            // 이 탭이 바꾼 칸
        if (cur[id] === undefined) { if (st[o]) delete st[o][k]; }
        else (st[o] || (st[o] = {}))[k] = mineNow[o][k];
      } else {                                  // 바꾸지 않은 칸: 다른 탭이 바꿨으면 그쪽을 따른다
        var x = st[o] && st[o][k], raw = x === undefined ? undefined : JSON.stringify(x);
        if (raw === actRaw[id]) return;
        if (x && okActive(x) && (x.index > 0 || x.recordIds.length)) (mineNow[o] || (mineNow[o] = {}))[k] = x;
        else if (mineNow[o]) delete mineNow[o][k];
      }
    });
    save("active2", st);
    actRaw = Object.create(null); actBase = Object.create(null);
    eachActive(st, function (o, k, x) { actRaw[o + "|" + k] = JSON.stringify(x); });
    eachActive(mineNow, function (o, k, x) { actBase[o + "|" + k] = JSON.stringify(x); });
  }
  // 풀고 있는 세션을 다른 탭이 이어 풀었거나 버렸거나 끝냈는지.
  // 본 시간(spent)만 다르면 다른 탭이 보다가 나간 것뿐이므로 이어 푼 것으로 치지 않고, 더 긴 시간을 합쳐 둔다
  function sansSpent(raw) { if (raw === undefined) return raw; var x = JSON.parse(raw); if (x && typeof x === "object") delete x.spent; return JSON.stringify(x); }
  function movedElsewhere(s) {
    if (!storageOk) return false;
    var st = load("active2", null); if (!st || typeof st !== "object") return false;
    var o = ownerKey(), k = s.review ? reviewKey(s.review.subject, s.review.setId) : s.setId, x = st[o] && st[o][k];
    if (state.active[k] !== s) return true;
    var raw = x === undefined ? undefined : JSON.stringify(x), was = actRaw[o + "|" + k];
    if (raw === was) return false;
    if (sansSpent(raw) !== sansSpent(was)) return true;
    var sp = x.spent && typeof x.spent === "object" ? x.spent : {}; s.spent = s.spent || {};
    Object.keys(sp).forEach(function (i) { if (+sp[i] > (+s.spent[i] || 0) && +sp[i] <= 864e5) s.spent[i] = +sp[i]; });
    return false;
  }
  // 새로고침해도 이어 풀 세션. 탭마다 따로 기억한다
  function savePlaying(k) { try { if (k) sessionStorage.setItem(NS + "playing", k); else sessionStorage.removeItem(NS + "playing"); } catch (e) {} }
  function loadPlaying() { try { return sessionStorage.getItem(NS + "playing"); } catch (e) { return null; } }
  var actRaw, actBase;
  var state = {
    records: [],                        // 풀이 기록 (IndexedDB에서 불러옴)
    sessions: [],                       // 끝난 세션 요약 (IndexedDB)
    activeAll: loadActive(),
    ui: { subjectFilter: {}, play: null }
  };
  // 지금 화면의 주인: 로그인했으면 그 계정, 아니면 이 기기의 로그인 전 기록
  function ownerKey() { return (typeof authUser !== "undefined" && authUser) ? authUser.id : "guest"; }
  Object.defineProperty(state, "active", { get: function () { var o = ownerKey(); return state.activeAll[o] || (state.activeAll[o] = {}); } });
  // 화면에 보여줄 기록: 로그인 중엔 그 계정 것만, 로그아웃 상태에선 로그인 전 기록만
  var mineCache = { key: "", r: [], s: [] }, ownVer = 0;
  function mine() {
    var o = ownerKey(), uid = o === "guest" ? null : o;
    var key = o + "|" + state.records.length + "|" + state.sessions.length + "|" + ownVer;
    if (mineCache.key !== key) {
      mineCache = { key: key,
        r: state.records.filter(function (r) { return (r.uid || null) === uid; }),
        s: state.sessions.filter(function (x) { return (x.uid || null) === uid; }) };
    }
    return mineCache;
  }
  /* ── 저장소 ─────────────────────────────────────────────
   * 풀이 기록·세션은 IndexedDB에 한 건씩 저장한다. localStorage는 5MB 안팎이라
   * 기록이 1만~1만5천 개를 넘으면 더 저장되지 않기 때문 (실측: 3만 개에서 초과).
   * 바뀐 기록만 markDirty → persist() 때 한 번에 쓴다. IndexedDB가 없으면 예전처럼 localStorage. */
  var IDB = null, dirty = { records: [], sessions: [] }, storageReady = false;
  function markDirty(kind, obj) { if (IDB) dirty[kind].push(obj); }
  function idbOpen() {
    return new Promise(function (res) {
      var done = false;
      function end(db) { if (done) { if (db) db.close(); return; } done = true; res(db); }
      setTimeout(function () { end(null); }, 5000);   // 드물게 브라우저가 대답하지 않아도 "불러오는 중"에서 멈추지 않게
      try {
        if (!window.indexedDB) return end(null);
        var rq = indexedDB.open("plus_alpha", 1);
        rq.onupgradeneeded = function () {
          var db = rq.result;
          if (!db.objectStoreNames.contains("records")) db.createObjectStore("records", { keyPath: "id" });
          if (!db.objectStoreNames.contains("sessions")) db.createObjectStore("sessions", { keyPath: "id" });
        };
        rq.onsuccess = function () { end(rq.result); };
        rq.onerror = rq.onblocked = function () { end(null); };
      } catch (e) { end(null); }
    });
  }
  function idbAll(store) {
    return new Promise(function (res, rej) {
      var rq = IDB.transaction(store, "readonly").objectStore(store).getAll();
      rq.onsuccess = function () { res(rq.result || []); }; rq.onerror = function () { rej(rq.error); };
    });
  }
  // 쓰기 한 번. 끝까지 저장됐으면 true
  function idbWrite(kind, work) {
    return new Promise(function (res) {
      try {
        var tx = IDB.transaction(kind, "readwrite"); work(tx.objectStore(kind));
        tx.oncomplete = function () { res(true); }; tx.onabort = function () { res(false); };
      } catch (e) { res(false); }
    });
  }
  // 아이폰 사파리는 앱이 뒤에 있는 동안 저장소 연결을 끊는다. 쓰기에 실패하면 다시 열어 한 번 더 해 본다
  var reopening = null;
  function idbReopen() {
    return reopening || (reopening = idbOpen().then(function (db) { reopening = null; if (db) IDB = db; return !!db; }));
  }
  function flushIdb(retried) {
    if (!IDB) return Promise.resolve();
    var failed = false;
    return Promise.all(["records", "sessions"].map(function (k) {
      if (!dirty[k].length) return null;
      var items = dirty[k]; dirty[k] = [];
      return idbWrite(k, function (st) { items.forEach(function (o) { st.put(o); }); }).then(function (ok) { if (!ok) { failed = true; dirty[k] = items.concat(dirty[k]); } });
    })).then(function () {
      if (!failed) return;
      if (retried === true) { storageWarn(); return; }
      return idbReopen().then(function (ok) { if (ok) return flushIdb(true); storageWarn(); });
    });
  }
  function idbDel(kind, ids, retried) {
    if (!IDB || !ids.length) return Promise.resolve();
    return idbWrite(kind, function (st) { ids.forEach(function (k) { st.delete(k); }); }).then(function (ok) {
      if (!ok && !retried) return idbReopen().then(function (re) { if (re) return idbDel(kind, ids, true); });
    });
  }
  function byAt(a, b) { return a.at < b.at ? -1 : a.at > b.at ? 1 : 0; }
  function byEnd(a, b) { var x = a.endedAt || a.startedAt || "", y = b.endedAt || b.startedAt || ""; return x < y ? -1 : x > y ? 1 : 0; }
  function initStorage() {
    return idbOpen().then(function (db) {
      if (!db) { state.records = cleanAll(load("records", []), cleanRecord); state.sessions = cleanAll(load("sessions", []), cleanSession); return; }
      IDB = db;
      return Promise.all([idbAll("records"), idbAll("sessions")]).then(function (r) {
        var recs = cleanAll(r[0], cleanRecord), sess = cleanAll(r[1], cleanSession);
        // 예전 버전(localStorage)에 있던 기록을 한 번 옮긴다
        var lsR = load("records", null), lsS = load("sessions", null), moved = false;
        if (lsR && lsR.length) { var h = Object.create(null); recs.forEach(function (x) { h[x.id] = 1; }); cleanAll(lsR, cleanRecord).forEach(function (x) { if (!h[x.id]) { recs.push(x); markDirty("records", x); } }); moved = true; }
        if (lsS && lsS.length) { var hs = Object.create(null); sess.forEach(function (x) { hs[x.id] = 1; }); cleanAll(lsS, cleanSession).forEach(function (x) { if (!hs[x.id]) { sess.push(x); markDirty("sessions", x); } }); moved = true; }
        recs.sort(byAt);
        sess.sort(byEnd);
        state.records = recs; state.sessions = sess;
        if (moved) return flushIdb().then(function () {
          if (!dirty.records.length && !dirty.sessions.length) { try { localStorage.removeItem(NS + "records"); localStorage.removeItem(NS + "sessions"); } catch (e) {} }
        });
      });
    }).catch(function () { IDB = null; state.records = cleanAll(load("records", []), cleanRecord); state.sessions = cleanAll(load("sessions", []), cleanSession); });
  }
  function persist() {
    if (IDB) flushIdb().then(bumpRev); else { save("records", state.records); save("sessions", state.sessions); }
    saveActive();
    requestPersist();
  }
  /* 저장이 끝날 때마다 새 표시(rev)를 남긴다. 다른 탭은 표시가 바뀌었을 때만 저장소를 다시 읽는다.
   * 내가 아직 못 본 표시 위에 덮어쓸 때는 stale로 기억해 두고 다음 기회에 읽는다. */
  var seenRev = load("rev", ""), stale = false;
  function bumpRev() { if (load("rev", "") !== seenRev) stale = true; seenRev = uid("V"); save("rev", seenRev); }
  /* 다른 탭에서 푼 기록 반영: 이 탭으로 돌아오거나 다른 탭이 진행 상태를 바꾸면 저장소에서 다시 읽는다.
   * 푸는 중에는 건드리지 않는다. */
  var reloading = false, reloadAt = 0, reloadTimer = null;
  function reloadFromStore(force) {
    if (!IDB || !storageReady || (force !== true && /^#\/play/.test(location.hash))) return;
    var rev = load("rev", "");
    if (rev === seenRev && !stale) return;
    clearTimeout(reloadTimer);
    if (reloading || syncing || Date.now() - reloadAt < 800) { reloadTimer = setTimeout(reloadFromStore, 900); return; }   // 연달아 바뀌면 모아서 한 번에
    reloading = true; reloadAt = Date.now();
    flushIdb().then(function () { return Promise.all([idbAll("records"), idbAll("sessions")]); }).then(function (r) {
      reloading = false;
      // 그 사이 풀기·동기화를 시작했거나 아직 못 쓴 기록이 있으면 덮어쓰지 않고 다음 기회로 미룬다
      if (/^#\/play/.test(location.hash) || syncing || dirty.records.length || dirty.sessions.length) return;
      seenRev = rev; stale = false;
      state.records = cleanAll(r[0], cleanRecord).sort(byAt); state.sessions = cleanAll(r[1], cleanSession).sort(byEnd);
      state.activeAll = loadActive(); ownVer++;
      // 열린 창이 있으면 다음 화면 이동 때 반영. 로그인·가입 화면에는 기록이 없으니 다시 그리지 않는다(구글 버튼이 누르는 순간 사라지지 않게)
      if (!$(".ask-backdrop") && !/^#\/(login|register)\b/.test(location.hash)) route();
    }).catch(function () { reloading = false; idbReopen(); });
  }
  document.addEventListener("visibilitychange", function () { if (document.visibilityState === "visible") reloadFromStore(); });
  window.addEventListener("focus", reloadFromStore);
  window.addEventListener("storage", function (e) { if (e.key === NS + "rev") reloadFromStore(); });
  var persistAsked = false;
  function requestPersist() {             // 브라우저가 저장 공간을 임의로 비우지 않도록 요청
    if (persistAsked || !state.records.length) return; persistAsked = true;
    try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) {}
  }

  /* ── Device ──────────────────────────────────────────── */
  var TOUCH = window.matchMedia && matchMedia("(pointer: coarse)").matches;
  document.documentElement.classList.toggle("touch", !!TOUCH);
  var REDUCED = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* 화면 키보드가 떠도 문제·입력·정답 확인이 보이도록: 보이는 영역 높이를 CSS 변수로 넘기고 kb-open 클래스로 압축 배치 */
  var vv = window.visualViewport, kbInput = null, baseH = vv ? vv.height : window.innerHeight;
  function syncViewport() {
    var root = document.documentElement;
    if (!vv) { root.classList.toggle("kb-open", !!kbInput && document.activeElement === kbInput); return; }
    if (vv.scale <= 1.01) baseH = Math.max(baseH, vv.height);
    // 키보드가 실제로 떠 있을 때만 압축: 입력창에 포커스가 있고, 보이는 높이가 확 줄어든 경우.
    // (안드로이드 뒤로가기로 키보드만 내리면 포커스가 남아 있으므로 포커스만으로 판단하지 않는다)
    var open = !!kbInput && document.activeElement === kbInput && vv.height < baseH - 120;
    root.classList.toggle("kb-open", open);
    if (open) { root.style.setProperty("--vvh", vv.height + "px"); window.scrollTo(0, 0); }
  }
  if (vv) vv.addEventListener("resize", syncViewport);
  window.addEventListener("orientationchange", function () { baseH = 0; setTimeout(function () { baseH = vv ? vv.height : 0; syncViewport(); }, 400); });
  function bindKeyboardView(input) {
    kbInput = input;
    input.addEventListener("focus", function () { syncViewport(); setTimeout(syncViewport, 250); setTimeout(syncViewport, 600); });
    input.addEventListener("blur", function () { syncViewport(); });
  }
  window.addEventListener("hashchange", function () { document.documentElement.classList.remove("kb-open"); });

  /* ⓘ 설명: 낯선 용어 옆의 작은 i를 누르면 짧은 설명이 뜬다. 다시 누르거나 바깥을 누르면 닫힌다. */
  var INFO = {
    STUDY: ["STUDY", "단어와 뜻을 목록으로 훑어봅니다. 기록에 남지 않으니, 처음 보는 세트를 풀기 전에 미리 볼 때 쓰세요."],
    STUDY_H: ["STUDY", "한자와 훈음을 목록으로 훑어봅니다. 기록에 남지 않으니, 처음 보는 세트를 풀기 전에 미리 볼 때 쓰세요."],
    RECALL: ["RECALL", "문제를 보고 답을 머릿속으로 먼저 떠올립니다. 그다음 정답을 보고 맞았는지 스스로 고릅니다. 떠올리는 연습이라 복습 상자는 올라가지 않습니다."],
    TEST: ["TEST", "보기 4개 중에서 고르는 시험입니다. 채점은 다 푼 뒤에 한꺼번에 합니다. TEST에서 맞혀야 복습 상자가 올라갑니다. 세트의 모든 문제에 답하면 DONE입니다."],
    REVIEW: ["REVIEW", "전에 풀었거나 건너뛴 문제 중 다시 볼 때가 된 것만 모아서 풉니다. 잊어버릴 때쯤 다시 나오도록 간격을 조절해서, 적게 풀어도 오래 기억하게 돕습니다."],
    BOXES: ["BOXES", "문제마다 상자가 있습니다. TEST에서 맞히면 오른쪽 상자로 옮겨져 1일, 3일, 7일, 14일, 30일 뒤처럼 점점 늦게 나옵니다. 틀리면 두 칸 왼쪽(가장 아래는 1일)으로 가서 내일 다시 나옵니다."],
    STATUS: ["NEW · IN PROGRESS · DONE", "NEW는 아직 안 푼 세트, IN PROGRESS는 풀기 시작한 세트입니다. TEST를 끝까지 풀어 세트의 모든 문제에 답하면 DONE이 됩니다. 틀려도 되지만, 건너뛴 문제는 세지 않습니다."],
    DIRECTION: ["DIRECTION", "문제를 어느 쪽으로 낼지 고릅니다. 예를 들어 \"영어 → 뜻\"은 영어를 보고 뜻을 맞히고, \"뜻 → 영어\"는 뜻을 보고 영어를 맞힙니다. 혼합은 두 가지를 섞어서 냅니다."],
    DIRECTION_H: ["DIRECTION", "문제를 어느 쪽으로 낼지 고릅니다. \"한자 → 훈음\"은 한자를 보고 훈음을 맞히고, \"훈음 → 한자\"는 훈음을 보고 한자를 맞힙니다. 혼합은 두 가지를 섞어서 냅니다."],
    LEVEL: ["LEVEL", "난이도입니다. 영어는 초급, 중급, 고급, 심화 순서이고, 한자는 한자능력검정시험 급수(8급부터 5급까지)를 따릅니다."],
    ATTEMPTS: ["ATTEMPTS", "이 세트에서 답한 문제 수입니다. 같은 문제를 여러 번 풀면 그만큼 셉니다. 건너뛴 문제는 세지 않습니다."],
    SESSIONS: ["SESSIONS", "이 세트를 끝까지 푼 횟수입니다. 한 번 다 풀 때마다 1씩 늘어납니다. 틀리거나 건너뛴 문제만 다시 푼 것은 세지 않습니다."],
    CORRECT: ["CORRECT", "맞힌 문제 수 / 답한 문제 수입니다. 건너뛴 문제는 빼고 셉니다."],
    SPEED: ["SPEED", "TEST에서 얼마나 빨리 맞혔는지 보는 점수입니다. 1.5초 안에 맞히면 100점, 10초가 넘으면 0점이고, 그 사이는 빠를수록 높습니다. 틀린 문제는 0점이고, 답한 문제 전체의 평균을 냅니다."],
    SKIPPED: ["SKIPPED", "답하지 않고 넘긴 문제 수입니다. 건너뛴 문제는 풀이 수에 들어가지 않고, 다시 풀기로 나중에 풀 수 있습니다."],
    TODAY: ["TODAY", "오늘 답한 문제 수입니다. 자정이 지나면 0부터 다시 셉니다. 아래 막대는 최근 7일 동안 날마다 푼 문제 수입니다."],
    LIFETIME: ["LIFETIME", "지금까지 답한 문제를 모두 더한 수입니다. 틀린 문제도 노력이라 함께 셉니다. 건너뛴 문제는 세지 않습니다."],
    PAPER: ["PAPER · A4", "지금까지 푼 문제를 A4 종이에 실제 글자 크기(7pt)로 빽빽하게 적으면 몇 장이 되는지 보여 줍니다. 문제를 이어 적다가 다음 문제를 적을 자리가 모자라면 다음 장으로 넘어가므로, 한 장에 들어가는 문제 수는 단어 길이에 따라 다릅니다."],
    SYNC: ["SYNC", "이 기기에서 푼 기록을 계정에 올리고, 다른 기기에서 푼 기록을 받아 옵니다. UNSENT는 아직 계정에 올리지 못한 기록 수입니다. 풀고 있는 TEST의 기록은 다 푼 뒤에 올립니다."]
  };
  // i는 다른 버튼·링크 안에 넣지 않는다(버튼 안의 버튼). 카드·시작 바에서는 감싸는 칸 안에 형제로 두고 자리만 겹친다.
  function info(key, cls) {
    var x = INFO[key]; if (!x) return "";
    return '<button type="button" class="info' + (cls ? ' ' + cls : '') + '" data-info="' + key + '" aria-label="' + esc(x[0]) + ' 설명" aria-expanded="false"></button>';
  }
  // 구역 이름은 제목(h2)으로: 화면 읽기 프로그램에서 제목으로 건너뛸 수 있게. i 버튼은 제목 밖에 둔다
  function secTitle(text, key) { return '<div class="eyebrow"><h2>' + text + '</h2>' + (key ? info(key) : '') + '</div>'; }
  // 영어 단어가 들어가는 칸: 한국어 화면 속에서도 영어 소리로 읽게
  function langEn(on) { return on ? ' lang="en"' : ''; }
  var infoPop = null, infoFor = null, infoY = 0;
  function closeInfo() {
    if (infoPop) { infoPop.remove(); infoPop = null; }
    if (infoFor) { infoFor.setAttribute("aria-expanded", "false"); infoFor.removeAttribute("aria-describedby"); infoFor = null; }
  }
  function openInfo(el) {
    var x = INFO[el.dataset.info]; if (!x) return;
    var same = infoFor === el; closeInfo(); if (same) return;   // 같은 i를 다시 누르면 닫기
    infoFor = el; infoY = window.scrollY; el.setAttribute("aria-expanded", "true");
    infoPop = document.createElement("div");
    infoPop.className = "info-pop"; infoPop.id = "info-pop"; infoPop.setAttribute("role", "tooltip"); el.setAttribute("aria-describedby", "info-pop");
    infoPop.innerHTML = '<b>' + esc(x[0]) + '</b><p>' + esc(x[1]) + '</p>';
    document.body.appendChild(infoPop);
    var VW = document.documentElement.clientWidth || window.innerWidth;   // 스크롤바 폭을 뺀 실제 보이는 폭
    var r = el.getBoundingClientRect(), W = Math.min(300, VW - 24), H;
    var mid = r.top + r.height / 2, half = (r.height > 18 ? 15 : r.height) / 2;   // 보이는 동그라미 기준(칸 모서리의 i는 누르는 칸이 35px, 동그라미는 15px)
    infoPop.style.width = W + "px";
    H = infoPop.offsetHeight;
    var left = Math.max(12, Math.min(r.left + r.width / 2 - W / 2, VW - W - 12));
    var up = mid - half - 8 - H, down = mid + half + 8, top = down + H > window.innerHeight - 8 && up > 8 ? up : down;
    infoPop.style.left = left + "px"; infoPop.style.top = top + "px";
  }
  // 캡처 단계에서 처리: i가 버튼·링크 안에 있어도 바깥 버튼(모드 시작, 링크 이동)이 눌리지 않게
  document.addEventListener("click", function (e) {
    var el = e.target.closest && e.target.closest(".info");
    if (el) { e.preventDefault(); e.stopPropagation(); openInfo(el); return; }
    if (infoPop && !infoPop.contains(e.target)) closeInfo();
  }, true);
  document.addEventListener("keydown", function (e) {
    var el = e.target.closest && e.target.closest(".info");
    if (el && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); e.stopPropagation(); openInfo(el); }
    else if (e.key === "Escape" && infoPop) { e.stopPropagation(); closeInfo(); }
  }, true);
  // 누르기 직전의 스크롤이 늦게 전해져 방금 연 설명이 바로 닫히지 않게, 실제로 움직였을 때만 닫는다
  window.addEventListener("scroll", function () { if (infoPop && Math.abs(window.scrollY - infoY) > 12) closeInfo(); }, { passive: true });
  document.addEventListener("focusin", function (e) { if (infoPop && e.target !== infoFor && !infoPop.contains(e.target)) closeInfo(); });   // Tab으로 다른 곳에 가면 닫는다
  window.addEventListener("resize", closeInfo);
  window.addEventListener("hashchange", closeInfo);

  /* ── Utils ───────────────────────────────────────────── */
  function $(sel, root) { return (root || document).querySelector(sel); }
  // 조사: 끝 글자에 받침이 있으면 a(을/이), 없으면 b(를/가). 영어 모드 이름은 읽는 소리로 (RECALL 리콜 → 을, TEST 테스트 → 를)
  function josa(w, a, b) {
    w = String(w); if (/RECALL$/.test(w)) return w + a; if (/TEST$/.test(w)) return w + b;
    var c = w.charCodeAt(w.length - 1);
    return w + (c >= 0xAC00 && c <= 0xD7A3 && (c - 0xAC00) % 28 ? a : b);
  }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function fmt(n) { return Number(n || 0).toLocaleString("en-US"); }

  /* ── 들어오는 기록 검사 ──────────────────────────────────
   * 백업 파일 가져오기, 서버에서 받기, 저장소에서 읽기 — 모든 입구에서 같은 검사를 한다.
   * 정해진 칸만, 정해진 형식만 남긴다. 형식이 틀리면 그 기록은 버린다.
   * (화면에 끼어드는 스크립트, "__proto__" 같은 이름으로 내부 객체를 오염시키는 것, 깨진 값으로 화면이 멈추는 것을 막는다) */
  function okStr(v, max) { return typeof v === "string" && v.length <= max; }
  function okIso(v) { return typeof v === "string" && v.length <= 40 && isFinite(Date.parse(v)); }
  function okInt(v, max) { return typeof v === "number" && isFinite(v) && v >= 0 && v <= max && Math.floor(v) === v; }
  function cleanRecord(r) {
    if (!r || typeof r !== "object" || Array.isArray(r)) return null;
    if (!RX.id.test(r.id) || !RX.id.test(r.sessionId) || !RX.setId.test(r.setId) || !RX.wordId.test(r.wordId)) return null;
    if (["RECALL", "TEST"].indexOf(r.mode) < 0 || ["correct", "wrong", "skipped"].indexOf(r.result) < 0 || ["F", "R"].indexOf(r.dir) < 0) return null;
    if (!okIso(r.at) || !okStr(r.problemId, 100)) return null;
    var o = { id: r.id, sessionId: r.sessionId, setId: r.setId, dataVersion: okInt(r.dataVersion, 1e6) ? r.dataVersion : null, mode: r.mode,
      source: r.source === "REVIEW" ? "REVIEW" : "SET", problemId: r.problemId, wordId: r.wordId, dir: r.dir,
      prompt: okStr(r.prompt, 300) ? r.prompt : "", answer: okStr(r.answer, 300) ? r.answer : "",
      choices: Array.isArray(r.choices) && r.choices.length <= 8 && r.choices.every(function (c) { return okStr(c, 300); }) ? r.choices.slice() : null,
      userAnswer: okStr(r.userAnswer, 300) ? r.userAnswer : null, result: r.result, grading: r.grading === "self" ? "self" : "auto",
      at: new Date(Date.parse(r.at)).toISOString(), durationMs: okInt(r.durationMs, 864e5) ? r.durationMs : null };
    if (RX.uid.test(r.uid || "")) o.uid = r.uid;
    if (r._s === 1) o._s = 1;
    return o;
  }
  function cleanSession(x) {
    if (!x || typeof x !== "object" || Array.isArray(x)) return null;
    if (!RX.id.test(x.id) || !RX.setId.test(x.setId) || ["RECALL", "TEST"].indexOf(x.mode) < 0) return null;
    var o = { id: x.id, setId: x.setId, mode: x.mode,
      retryOf: RX.id.test(x.retryOf || "") ? x.retryOf : null,
      review: x.review && typeof x.review === "object" && ["ENG", "HNJ"].indexOf(x.review.subject) >= 0 && (x.review.setId == null || RX.setId.test(x.review.setId)) ? { subject: x.review.subject, setId: x.review.setId || null } : null,
      label: okStr(x.label, 80) ? x.label : null,
      startedAt: okIso(x.startedAt) ? x.startedAt : null, endedAt: okIso(x.endedAt) ? x.endedAt : null,
      attempts: okInt(x.attempts, 1e5) ? x.attempts : 0, correct: okInt(x.correct, 1e5) ? x.correct : 0,
      skipped: okInt(x.skipped, 1e5) ? x.skipped : 0, total: okInt(x.total, 1e5) ? x.total : 0 };
    if (!o.startedAt && !o.endedAt) return null;
    if (RX.uid.test(x.uid || "")) o.uid = x.uid;
    if (x._s === 1) o._s = 1;
    return o;
  }
  function cleanAll(list, fn) { var out = []; (Array.isArray(list) ? list : []).forEach(function (x) { var c = fn(x); if (c) out.push(c); }); return out; }
  function uid(prefix) { return prefix + "_" + Date.now().toString(36).toUpperCase() + "_" + Math.random().toString(36).slice(2, 7).toUpperCase(); }
  function shuffle(a) { a = a.slice(); for (var i = a.length - 1; i > 0; i--) { var j = Math.floor(Math.random() * (i + 1)); var t = a[i]; a[i] = a[j]; a[j] = t; } return a; }
  // 비교용으로 다듬기. NFKC: 한자 키로 입력하면 음에 따라 코드가 다른 글자(예: 樂 U+F914)가 나오므로 보통 글자로 맞춘다. "Ⅱ"와 "II"도 같게 본다.
  function norm(s) { return String(s || "").normalize("NFKC").toLowerCase().replace(/[\s.,·~!?'"()\-]/g, ""); }
  // 괄호 풀이를 뺀 핵심 뜻: "눈(신체)" → "눈". 입력 답은 이것과 같아도 정답.
  function core(s) { return norm(String(s || "").replace(/\([^)]*\)/g, "")); }
  // TEST 보기에 보일 글: 괄호 풀이가 한 보기에만 붙어 있으면 티가 나므로 뺀다. 핵심 뜻이 같은 단어는 함께 나오지 않아 헷갈리지 않는다
  function plain(s) { return String(s).replace(/\s*\([^)]*\)/g, "") || String(s); }
  // "~의 탓으로 돌리다"는 앞 조사까지 빼고 "탓으로 돌리다"라고 써도 정답
  function bare(s) { var t = String(s || ""); return /^~/.test(t) ? core(t.replace(/^~\s*(의|이|가|을|를|보다|에게|에|인)?\s*/, "")) : ""; }
  function sameAnswer(a, typed) { var n = norm(typed); return !!n && (norm(a) === n || core(a) === n || bare(a) === n); }
  var SUBJECT = { ENG: { name: "ENGLISH", ko: "영단어" }, HNJ: { name: "HANJA", ko: "한자" } };
  var LEVEL = { A: "초급", B: "중급", C: "고급", D: "심화" };
  var LEVEL_HNJ = { A: "8급", B: "7급", C: "6급Ⅱ", D: "6급", E: "5급Ⅱ", F: "5급" };
  function lvName(subject, l) { return (subject === "HNJ" ? LEVEL_HNJ : LEVEL)[l] || l; }

  // 알림 칸은 처음부터 둔다: 화면 읽기 프로그램은 이미 있던 칸의 글이 바뀔 때 읽는다
  var toastTimer, toastEl = document.createElement("div");
  toastEl.className = "toast"; toastEl.setAttribute("role", "status"); document.body.appendChild(toastEl);
  function toast(msg) {
    toastEl.textContent = msg; toastEl.classList.add("show"); clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toastEl.classList.remove("show");
      toastTimer = setTimeout(function () { toastEl.textContent = ""; }, 400);   // 흐려져 사라진 뒤 글도 비운다(화면 읽기 프로그램에 계속 남지 않게)
    }, Math.max(2400, Math.min(7000, String(msg).length * 90)));   // 긴 글은 더 오래
  }

  /* 확인 창: lines = 한 줄에 한 문장. note = 보조 설명(\n으로 줄바꿈). */
  var askClose = null;
  function ask(o) {
    if (askClose) askClose(false);
    var prev = document.activeElement;
    var wrap = document.createElement("div");
    wrap.className = "ask-backdrop";
    wrap.innerHTML =
      '<div class="ask-box" role="dialog" aria-modal="true" aria-labelledby="ask-t"' + (o.note ? ' aria-describedby="ask-n"' : '') + '>' +
        '<p class="ask-t" id="ask-t">' + o.lines.map(esc).join("<br>") + '</p>' +
        (o.note ? '<p class="ask-note" id="ask-n">' + esc(o.note).replace(/\n/g, "<br>") + '</p>' : '') +
        // 되돌릴 수 없는 일(버리기·탈퇴)은 취소를 강조하고 실행 버튼은 점선으로
        '<div class="ask-btns"><button class="btn' + (o.danger ? ' solid' : '') + '" data-a="0">' + esc(o.cancel || "취소") + '</button>' +
        '<button class="btn ' + (o.danger ? 'danger' : 'solid') + '" data-a="1">' + esc(o.confirm || "확인") + '</button></div>' +
      '</div>';
    document.body.appendChild(wrap);
    var done = function (yes) {
      if (!wrap.parentNode) return;
      wrap.remove(); document.removeEventListener("keydown", onKey, true); askClose = null;
      if (prev && prev.focus) try { prev.focus({ preventScroll: true }); } catch (e) {}
      if (yes && o.onConfirm) o.onConfirm();
    };
    var onKey = function (e) {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); done(false); }
      else if (e.key === "Tab") { // 창 안에서만 포커스 이동
        var bs = wrap.querySelectorAll("button"), f = bs[0], l = bs[bs.length - 1];
        if (e.shiftKey && document.activeElement === f) { e.preventDefault(); l.focus(); }
        else if (!e.shiftKey && document.activeElement === l) { e.preventDefault(); f.focus(); }
      } else e.stopPropagation();
    };
    document.addEventListener("keydown", onKey, true);
    wrap.addEventListener("click", function (e) {
      if (e.target === wrap) return done(false);
      var a = e.target.closest("[data-a]"); if (a) done(a.dataset.a === "1");
    });
    askClose = done;
    // 기본 포커스는 "취소": Enter 한 번으로 되돌릴 수 없는 동작(세션 버리기·탈퇴 등)이 실행되지 않게
    wrap.querySelector('[data-a="0"]').focus();
  }
  window.addEventListener("hashchange", function () { if (askClose) askClose(false); });

  /* 화면에 보이는 세트 순서: 과목 → 난이도 → 묶음(제목에서 번호를 뺀 것, 그 묶음의 첫 세트 ID 순) → 번호.
   * 목록·"다음 세트"·필터를 건 목록이 모두 같은 순서를 쓴다. */
  function setBase(t) { return String(t).replace(/\s*\d+(\s*·.*)?$/, ""); }
  function setNum(t) { var m = /(\d+)(\s*·.*)?$/.exec(t); return m ? +m[1] : 0; }
  var DISPLAY = (function () {
    var first = Object.create(null);
    DATA.forEach(function (s) { var k = s.subject + "|" + s.level + "|" + setBase(s.title); if (!first[k] || s.id < first[k]) first[k] = s.id; });
    function key(s) { return first[s.subject + "|" + s.level + "|" + setBase(s.title)]; }
    return DATA.slice().sort(function (a, b) {
      return a.subject < b.subject ? -1 : a.subject > b.subject ? 1 : a.level < b.level ? -1 : a.level > b.level ? 1 :
        key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : (setNum(a.title) - setNum(b.title)) || (a.id < b.id ? -1 : 1);
    });
  })();
  var DISPLAY_AT = Object.create(null); DISPLAY.forEach(function (s, i) { DISPLAY_AT[s.id] = i; });
  function nextSet(id) {
    var i = DISPLAY_AT[id]; if (i == null) return null;
    var cur = DISPLAY[i], nx = DISPLAY[i + 1];
    return nx && nx.subject === cur.subject ? nx : null;
  }

  /* ── Stats ───────────────────────────────────────────── */
  function isAttempt(r) { return r.result === "correct" || r.result === "wrong"; }
  /* 노력 기록(EFFORT): 쌓이기만 하고 줄지 않는 숫자들.
   * attempts 누적 풀이 · unique 서로 다른 단어 · days 공부한 날(총) · best 하루 최다 풀이 */
  function lifetime() {
    var attempts = 0, correct = 0, skipped = 0, uniq = Object.create(null), byDay = Object.create(null);
    mine().r.forEach(function (r) {
      if (isAttempt(r)) {
        attempts++; uniq[r.wordId] = (uniq[r.wordId] || 0) + 1; if (r.result === "correct") correct++;
        var k = dayKey(new Date(r.at)); byDay[k] = (byDay[k] || 0) + 1;
      } else if (r.result === "skipped") skipped++;
    });
    var days = Object.keys(byDay), best = 0; days.forEach(function (k) { if (byDay[k] > best) best = byDay[k]; });
    return { attempts: attempts, correct: correct, skipped: skipped, unique: Object.keys(uniq).length, seen: uniq, days: days.length, best: best, byDay: byDay };
  }
  /* PAPER: 푼 문제를 A4에 7pt로 빽빽하게(글 흐름 · 1단 · 여백 10mm) 이어 적은 종이.
   * 장마다 문제 수를 정해 두지 않는다. 문제를 하나씩 적어 가다가 다음 문제가 남은 자리에 다 들어가지 않으면 다음 장으로 넘긴다.
   * 자리는 화면이 아니라 실제 A4 크기로 잰다: 글자 폭은 Pretendard 400에서 읽은 표(1/1000em)라 어느 기기에서나 장 수가 같다.
   * 채점 표시(○ ✕ ·)는 모두 ○의 폭으로 쳐서, TEST가 채점되어 표시가 바뀌어도 배치가 밀리지 않는다. */
  var MARK_W = 871, A4_W = 76940, A4_LINES = 75;   // 한 줄 190mm = 76.94em, 한 장 277mm에서 머리글을 빼고 7pt × 1.45 줄로 75줄
  var CH_W = [251,257,379,600,607,862,609,201,341,341,471,627,258,433,254,334,596,438,587,617,624,597,613,552,606,613,254,254,627,627,627,479,880,646,619,693,686,567,557,709,706,244,516,621,533,853,718,727,604,727,608,607,611,707,646,915,612,634,595,341,334,341,442,425,469,535,591,529,591,553,337,579,562,218,218,517,218,834,557,567,579,579,350,496,340,553,529,777,513,529,513,341,306,341,627];
  function textW(t) {
    for (var w = 0, i = 0, c; i < t.length; i++) { c = t.charCodeAt(i); w += c >= 0xAC00 && c <= 0xD7A3 ? 864 : c >= 32 && c < 127 ? CH_W[c - 32] : c === 0xB7 ? 254 : 1000; }
    return w;
  }
  function tokensW(t) { return t.split(/\s+/).filter(Boolean).map(textW); }
  // 종이에 적힐 한 문제: "번호 단어 뜻 ○". 번호는 장마다 1부터
  function paperWords(r) { var w = WORDS[r.wordId]; return w ? w.term + " " + w.meaning : (r.prompt || "") + " " + (r.answer || ""); }
  function paperEntry(r, no, pend) { return no + " " + paperWords(r) + (pend && pend[r.id] ? " ·" : r.result === "correct" ? " ○" : " ✕"); }   // 진행 중 TEST는 채점 전이라 ·
  var wordW = Object.create(null), paperOf = { M: null, key: "", P: null };
  /* 홈: 지금 채우는 장을 실제 글자 크기로 크게 보여 주고, 누르면 RECORD에서 펼쳐진 채로 열린다.
   * RECORD: 종이를 누르면 지금 장이 끝까지 펼쳐지고, 그 아래로 앞 장들이 최신 → 1번째 순으로 이어진다. */
  var paperOpen = false;
  function paperData() {   // starts[p] = p번째(0부터) 장의 첫 문제
    // 건너뛴 문제에 "이전"으로 돌아가 답하면 기록 수는 그대로이므로 푼 문제 수와 마지막 문제도 함께 본다
    var M = mine(), rs = M.r.filter(isAttempt), n = rs.length, key = n + "|" + (n ? rs[n - 1].id : "");
    if (paperOf.M === M && paperOf.key === key) { paperOf.P.rs = rs; return paperOf.P; }
    var starts = [0], line = 0, x = 0;   // x = 지금 줄에 적힌 폭
    function put(ws) {   // 단어 단위로 줄을 바꾸며 적는다
      for (var k = 0; k < ws.length; k++) {
        var w = ws[k], nx = x ? x + CH_W[0] + w : w;
        if (nx > A4_W && x) { line++; nx = w; }
        if (nx > A4_W) { line += Math.floor(nx / A4_W); nx = nx % A4_W; }
        x = nx;
      }
    }
    for (var i = 0; i < n; i++) {
      var r = rs[i], body = WORDS[r.wordId] ? wordW[r.wordId] || (wordW[r.wordId] = tokensW(paperWords(r))) : tokensW(paperWords(r));
      var first = starts[starts.length - 1];
      put([textW(String(i - first + 1))]); put(body); put([MARK_W]);
      if (line >= A4_LINES && i > first) { starts.push(i); line = 0; x = 0; put([textW("1")]); put(body); put([MARK_W]); }
    }
    var full = starts.length - 1, part = n ? Math.min(.999, (line + x / A4_W) / A4_LINES) : 0;
    var P = { rs: rs, n: n, starts: starts, full: full, part: part, pages: full + part, inPage: n - starts[full] };
    paperOf = { M: M, key: key, P: P }; return P;
  }
  function pageCount(P, p) { return (p < P.full ? P.starts[p + 1] : P.n) - P.starts[p]; }
  function paperText(P, p) {   // p번째(0부터) 장의 글. 가장 최근 문제는 검은 띠
    var out = [], from = P.starts[p], end = from + pageCount(P, p), pend = pendingTest();
    for (var i = from; i < end; i++) { var t = esc(paperEntry(P.rs[i], i - from + 1, pend)); out.push(i === P.n - 1 ? '<b class="newest">' + t + '</b>' : t); }
    return out.join("  ");
  }
  function paperBlock(where) {
    var P = paperData(), n = P.n, pages = P.pages, part = P.part;
    var big = n === 0 ? "0장" : pages < 0.01 ? fmt(n) + "문제" : pages < 10 ? (Math.floor(pages * 100) / 100).toFixed(2) + "장" : (Math.floor(pages * 10) / 10).toFixed(1) + "장";
    var body = n === 0 ? '<span class="ph">첫 문제를 풀면 여기에 첫 줄이 적힙니다.</span>' : paperText(P, P.full);
    var head = "PLUS_ALPHA · RECORD · PAGE " + (P.full + 1) + (P.full ? '<span>앞 ' + fmt(P.full) + '장 다 채움</span>' : "");
    var foot = n === 0 ? "자리가 모자라면 다음 장으로 넘어갑니다" : "이 장 " + fmt(P.inPage) + "문제" + (part < 0.01 ? "" : " · " + Math.floor(part * 100) + "% 참");
    var paperSub = '푼 문제를 실제 글자 크기로 A4에 빽빽하게 적으면 이만큼입니다.';
    var top = secTitle("PAPER · A4", "PAPER") + '<div class="paper-num">' + big + '</div>' +
      '<p class="sub ko-line">' + paperSub + '</p>';
    // 접힌 종이의 글은 화면 읽기에서 뺀다(수백 문제를 다 지나야 다음으로 갈 수 있으므로). 펼치면 읽을 수 있다
    var sheet = '<div class="a4-head">' + head + '</div><div class="a4-text"' + (n ? ' aria-hidden="true"' : '') + '>' + body + '</div><div class="a4-fade"></div><div class="a4-foot">' + foot + '</div>';
    if (where === "home") return '<section class="home-paper">' + secTitle("PAPER · A4", "PAPER") +
      '<a class="home-paper-link" href="#/record" id="home-paper"><div class="paper-num">' + big + '</div>' +
      '<p class="sub ko-line">' + paperSub + '</p><div class="a4-live">' + sheet + '</div><span class="sr">펼쳐 보기</span></a></section>';
    var can = n > 0;
    return '<section class="rec-paper" id="paper">' + top +
      '<div class="a4-live' + (can ? ' a4-tap' : '') + '" id="a4-cur">' +
        (can ? '<button type="button" class="a4-hint" aria-expanded="false">눌러서 펼치기' + (P.full ? ' · 앞 ' + fmt(P.full) + '장까지' : '') + '</button>' : '') + sheet + '</div>' +
      '<div id="a4-more"></div>' + (can ? '<button type="button" class="a4-fab" data-fold hidden>접기</button>' : '') + '</section>';
  }
  /* 접힌 종이: 글이 보이는 칸보다 길어지면 위로 밀어 올려, 방금 푼 문제(검은 띠)가 늘 보이게 한다.
   * 줄 높이 단위로 밀어 글자가 반만 보이지 않게 한다. 글꼴이 늦게 바뀌거나 화면을 돌려도 다시 맞춘다. */
  function settlePaper(sheet) {
    var t = sheet && sheet.querySelector(".a4-text"), last = t && t.querySelector(".newest"); if (!t) return;
    t.style.marginTop = "";
    var rs = last ? last.getClientRects() : []; if (!rs.length || sheet.classList.contains("open")) return;   // 화면을 떠난 뒤 늦게 불려도 조용히
    var box = t.getBoundingClientRect(), lh = parseFloat(getComputedStyle(t).lineHeight) || 13;
    lh = box.height / Math.max(1, Math.round(box.height / lh)) || lh;   // 브라우저가 실제로 쓴 줄 높이(소수점이 잘려 조금 작다). 긴 글에서 윗줄이 잘리지 않게
    var over = rs[rs.length - 1].bottom - box.top - (sheet.querySelector(".a4-fade").offsetTop + 30 - t.offsetTop);   // 아래쪽 어두워지는 곳보다 위에
    if (over > 0) t.style.marginTop = -Math.ceil(over / lh) * lh + "px";
  }
  var paperRO = window.ResizeObserver ? new ResizeObserver(function (es) { es.forEach(function (e) { settlePaper(e.target.parentNode); }); }) : null;
  function watchPaper(sheet) { settlePaper(sheet); if (paperRO) { paperRO.disconnect(); paperRO.observe(sheet.querySelector(".a4-text")); } }
  /* RECORD에서 종이를 펼치고 접는다. 앞 장은 스크롤이 가까워질 때 한 장씩 붙인다. */
  function bindPaper() {
    var cur = $("#a4-cur"), more = $("#a4-more"), io = null;
    if (!cur || !cur.classList.contains("a4-tap")) return;
    watchPaper(cur);
    // 종이 아무 데나 누르면 펼쳐지고, 키보드와 화면 읽기 프로그램은 안의 단추(hint)를 쓴다
    var hint = cur.querySelector(".a4-hint"), hintText = hint.textContent, words = cur.querySelector(".a4-text");
    var P = paperData(), next = P.full - 1, endIO = null;
    function sheetHtml(p) {
      return '<div class="a4-live open done"><div class="a4-head">PLUS_ALPHA · RECORD · PAGE ' + (p + 1) + '<span>' + fmt(pageCount(P, p)) + '문제 · 다 채움</span></div>' +
        '<div class="a4-text">' + paperText(P, p) + '</div><div class="a4-foot">PAGE ' + (p + 1) + ' 끝</div></div>';
    }
    function endHtml() { return '<div class="a4-end"><span class="sub">' + (P.full ? '첫 장까지 모두 펼쳤습니다. ' : '') + '총 ' + fmt(P.n) + '문제</span><button type="button" class="btn" data-fold>접기</button></div>'; }
    function addOne() {
      var sen = more.querySelector(".a4-sentinel"); if (sen) sen.remove();
      if (next < 0) {
        more.insertAdjacentHTML("beforeend", endHtml()); if (io) io.disconnect();
        if ("IntersectionObserver" in window) {   // 맨 아래 "접기"가 보이는 동안에는 떠 있는 "접기"를 숨긴다(같은 단추가 둘 보이지 않게)
          endIO = new IntersectionObserver(function (es) { if (paperOpen) $(".a4-fab").hidden = es[es.length - 1].isIntersecting; }); endIO.observe(more.querySelector(".a4-end [data-fold]"));
        }
        return;
      }
      more.insertAdjacentHTML("beforeend", sheetHtml(next--) + '<div class="a4-sentinel"></div>');
      if (io) io.observe(more.querySelector(".a4-sentinel"));
    }
    function open(scroll) {
      paperOpen = true; $(".a4-fab").hidden = false; cur.classList.add("open"); hint.setAttribute("aria-expanded", "true"); hint.textContent = "접기"; words.removeAttribute("aria-hidden"); settlePaper(cur);
      more.innerHTML = ""; next = P.full - 1;
      if ("IntersectionObserver" in window) {
        io = new IntersectionObserver(function (es) { es.forEach(function (e) { if (e.isIntersecting) addOne(); }); }, { rootMargin: "1200px 0px" });
        more.innerHTML = '<div class="a4-sentinel"></div>'; io.observe(more.querySelector(".a4-sentinel"));
      } else { while (!more.querySelector(".a4-end")) addOne(); }
      if (scroll) setTimeout(function () { var sec = $("#paper"); if (sec) sec.scrollIntoView({ block: "start" }); }, 0);   // route()의 맨 위 이동 다음에
    }
    function fold() {
      var on = document.activeElement;
      paperOpen = false; $(".a4-fab").hidden = true; if (io) { io.disconnect(); io = null; } if (endIO) { endIO.disconnect(); endIO = null; }
      cur.classList.remove("open"); hint.setAttribute("aria-expanded", "false"); hint.textContent = hintText; words.setAttribute("aria-hidden", "true"); settlePaper(cur);
      if (on && on.hasAttribute("data-fold")) hint.focus({ preventScroll: true });   // 누른 "접기"가 사라지므로 포커스를 종이로 돌려준다
      more.innerHTML = "";
      var sec = $("#paper"); if (sec.getBoundingClientRect().top < 0) sec.scrollIntoView({ block: "start" });
    }
    function toggle() { if (paperOpen) fold(); else open(false); }   // 펼친 종이를 다시 누르면 접힌다
    cur.onclick = function (e) { if (e.target === hint || !String((window.getSelection && getSelection()) || "")) toggle(); };   // 글을 끌어서 고른 것은 누른 것으로 치지 않는다
    hint.onkeydown = function (e) { if (e.repeat && (e.key === "Enter" || e.key === " ")) e.preventDefault(); };   // 누르고 있는 동안 펼쳤다 접었다 하지 않게
    $("#paper").onclick = function (e) { if (e.target.closest("[data-fold]")) fold(); };
    if (paperOpen) open(paperOpen === "scroll");
  }
  var TOTAL_WORDS = { ENG: 0, HNJ: 0 }; DATA.forEach(function (s) { TOTAL_WORDS[s.subject] += s.words.length; });
  // 세트별 집계. 기록이 바뀌지 않았으면(mine()이 같은 것을 돌려주면) 만들어 둔 표를 그대로 쓴다
  var statOf = { M: null, by: null };
  function statTable() {
    var M = mine(); if (statOf.M === M) return statOf.by;
    var by = Object.create(null), tests = Object.create(null);   // tests: 끝까지 마친 TEST(다시 풀기, 복습도)
    function row(id) { return by[id] || (by[id] = { attempts: 0, sessions: 0, words: Object.create(null) }); }
    // 한 문제도 답하지 않고 모두 건너뛴 것은 SESSIONS에 세지 않는다
    M.s.forEach(function (s) { var w = row(s.setId); w.any = 1; if (!s.retryOf && s.attempts) w.sessions++; if (s.mode === "TEST") tests[s.id] = 1; });
    // 답한 단어는 그 단어의 세트에 센다: 복습 TEST에서 답해도 원래 세트의 DONE에 들어간다
    M.r.forEach(function (r) { if (!isAttempt(r)) return; var w = row(r.setId); w.attempts++; if (tests[r.sessionId]) w.words[r.wordId] = 1; });
    statOf = { M: M, by: by }; return by;
  }
  function setStats(setId) {
    // DONE  : 끝까지 마친 TEST(다시 풀기와 복습 포함)에서 세트의 모든 단어에 답했음(건너뛰기는 답이 아님).
    //         예) TEST에서 3개 건너뜀 → 진행 중. 이어서 다시 풀기나 복습 TEST로 그 3개에 답하면 → DONE.
    // IN PROGRESS : 진행 중인 세션이 있거나, 풀어본 기록은 있지만 아직 DONE 조건이 안 됨
    // NEW   : 아무 기록 없음
    var t = statTable()[setId] || { attempts: 0, sessions: 0, words: Object.create(null) }, set = SETS[setId];
    var testN = set ? set.words.filter(function (w) { return t.words[w.id]; }).length : 0;
    var status = set && testN === set.words.length ? "done" : (state.active[setId] || t.any || t.attempts) ? "prog" : "new";
    // testWords/testN: DONE 조건(끝까지 마친 TEST에서 답함)을 채운 단어 — 목록 점과 세트 화면에 그대로 보여 준다
    return { attempts: t.attempts, status: status, sessions: t.sessions, testWords: t.words, testN: testN };
  }
  var STATUS_LABEL = { "new": "NEW", prog: "IN PROGRESS", done: "DONE" };

  /* ── Speed ───────────────────────────────────────────── */
  var SPEED_FULL_MS = 1500, SPEED_ZERO_MS = 10000;
  function speedPoints(ms) {
    if (ms == null) return 0;
    if (ms <= SPEED_FULL_MS) return 100;
    if (ms >= SPEED_ZERO_MS) return 0;
    return 100 * (SPEED_ZERO_MS - ms) / (SPEED_ZERO_MS - SPEED_FULL_MS);
  }
  function speedOf(recs) {
    // TEST만 매긴다: RECALL은 스스로 채점하고 시간도 '정답 확인'까지만 재므로 속도 점수로 쓰지 않는다
    recs = recs.filter(function (r) { return r.mode === "TEST"; });
    var answered = recs.filter(isAttempt), correct = answered.filter(function (r) { return r.result === "correct"; });
    if (!answered.length) return { score: null, avgMs: null };
    var pts = correct.reduce(function (a, r) { return a + speedPoints(r.durationMs); }, 0);
    var avg = correct.length ? correct.reduce(function (a, r) { return a + (r.durationMs || 0); }, 0) / correct.length : null;
    return { score: Math.round(pts / answered.length), avgMs: avg };
  }

  /* ── REVIEW: 간격 반복 (Leitner 상자) ───────────────────
   * 단어마다 상자 0~5. 상자 번호가 곧 다음 복습까지의 간격.
   *   0: 바로 · 1: 1일 · 2: 3일 · 3: 7일 · 4: 14일 · 5: 30일
   * 날짜로 센다: "1일 뒤"는 24시간 뒤가 아니라 다음 날. 밤 9시에 푼 단어도 다음 날 낮에 나온다.
   *   단, 자정 직전에 푼 것이 몇 분 만에 다시 나오지 않도록 최소 8시간은 띄운다.
   * TEST 정답 → 복습할 때가 된 상태에서 맞혔을 때만 한 칸 올라감.
   *        때가 되기 전에 또 맞힌 것(벼락치기)은 올리지 않는다.
   * 오답 → 두 칸 내려감(최소 1). 상자 0에서 틀리면 바로 다시. 건너뛰기 → 상자 그대로.
   * 상태는 저장하지 않고 풀이 기록에서 매번 다시 계산한다 → 백업·가져오기와 항상 일치. */
  var BOX_DAYS = [0, 1, 3, 7, 14, 30], DAY_MS = 86400000;
  function dueAfter(t, days) { var d = new Date(t); return Math.max(new Date(d.getFullYear(), d.getMonth(), d.getDate() + days).getTime(), t + 8 * 3600000); }
  function sameDay(a, b) { var x = new Date(a), y = new Date(b); return x.getFullYear() === y.getFullYear() && x.getMonth() === y.getMonth() && x.getDate() === y.getDate(); }
  /* 진행 중인(아직 끝나지 않은) TEST의 기록. TEST는 다 푼 뒤에 채점하므로, 끝나기 전에는
   * ○✕·복습 상자·단어 이력 어디에도 맞고 틀림이 드러나지 않게 이 기록들을 빼고 계산한다. */
  function pendingTest() {
    var m = Object.create(null), a = state.active;
    Object.keys(a).forEach(function (k) { var x = a[k]; if (x && x.mode === "TEST") (x.recordIds || []).forEach(function (id) { m[id] = 1; }); });
    return m;
  }
  function reviewState() {
    var st = {}, pend = pendingTest();
    mine().r.forEach(function (r) {
      if (pend[r.id]) return;
      if (r.result !== "correct" && r.result !== "wrong" && r.result !== "skipped") return;
      var t = Date.parse(r.at), w = st[r.wordId] || (st[r.wordId] = { box: 0, due: 0, last: 0, n: 0, skip: 0, ans: 0, rc: 0 });
      w.n++; w.last = t;
      if (r.result === "correct" && r.mode !== "TEST") {
        // RECALL 정답은 스스로 채점이라 올리지 않는다. TEST로 확인해야 한 칸 올라간다.
        w.ans = t; w.rc = t;
      } else if (r.result === "correct") {
        w.ans = t;
        if (t >= w.due) { w.box = Math.min(w.box + 1, 5); w.due = dueAfter(t, BOX_DAYS[w.box]); }
      } else if (r.result === "wrong") {
        // 틀림: 두 칸만 내린다(최소 1). 처음 단계(0)에서 틀리면 바로 다시.
        // 내려간 단어는 내일 다시 보고, 맞히면 거기서부터 다시 올라간다.
        w.ans = t;
        if (w.box === 0) w.due = t;
        else if (w.lapse && sameDay(w.lapse, t)) { /* 같은 날 이미 내려간 단어(예: RECALL에서 틀리고 바로 TEST에서 또 틀림)는 한 번만 내린다 */ }
        else { w.box = Math.max(1, w.box - 2); w.due = dueAfter(t, 1); w.lapse = t; }
      } else {
        // 건너뛰기: 단계는 그대로. 오늘 복습 목록에서는 맨 뒤로.
        w.skip = t;
      }
    });
    return st;
  }
  // from 뒤로 가장 먼저 복습할 때가 되는 시각 (없으면 0)
  function nextDue(from) { var st = reviewState(), m = 0; Object.keys(st).forEach(function (id) { var d = st[id].due; if (d > from && (!m || d < m)) m = d; }); return m; }
  // subject: "ENG" | "HNJ", setId: 특정 세트만 (선택)
  var REVIEW_DAILY = 30;   // 과목별 하루 복습 목표. 밀린 것은 다음 날 약한 것부터.
  function reviewInfo(subject, setId) {
    var st = reviewState(), now = Date.now(), due = [], boxes = [0, 0, 0, 0, 0, 0], tomorrow = 0, week = 0, later = 0;
    // 자정 기준. 날짜로 계산해야 서머타임이 있는 곳에서도 하루가 어긋나지 않는다
    var D = new Date(), day = function (n) { return new Date(D.getFullYear(), D.getMonth(), D.getDate() + n).getTime(); };
    var startToday = day(0), startTomorrow = day(1), endTomorrow = day(2), endWeek = day(8);
    // 끝도 본다: 기기 시계가 앞서 있던 때의 기록은 시각이 내일 이후라서, 시작만 보면 그날까지 매일 "오늘 한 것"이 된다
    var today = function (t) { return t >= startToday && t < startTomorrow; };
    Object.keys(st).forEach(function (id) {
      var set = WORD_SET[id]; if (!set || set.subject !== subject || (setId && set.id !== setId)) return;
      var w = st[id]; boxes[w.box]++;
      if (w.due <= now) due.push({ id: id, due: w.due, box: w.box, skipped: today(w.skip) && w.skip > w.ans ? 1 : 0, recalled: today(w.rc) && w.rc >= w.due ? 1 : 0 });
      else if (w.due < startTomorrow) later++;   // 어젯밤 늦게 푼 것: 오늘 안에 나온다
      else if (w.due < endTomorrow) tomorrow++;
      if (w.due > now && w.due < endWeek) week++;
    });
    // 오늘 건너뛴 것은 맨 뒤, 오늘 RECALL로 떠올려 본 것은 맨 앞(바로 TEST로 확인하도록)
    due.sort(function (a, b) { return a.skipped - b.skipped || b.recalled - a.recalled || a.box - b.box || a.due - b.due; });
    // 오늘 목표: 과목 전체 복습은 하루 REVIEW_DAILY개까지. 세트별 복습은 목표 없이 그 세트에서 밀린 만큼.
    // 풀고 있는 TEST의 답은 끝난 뒤에 센다(남은 복습에도 아직 들어 있으므로 여기서 세면 두 번 셈)
    var done = 0, pend = pendingTest();
    if (!setId) mine().r.forEach(function (r) {
      if (r.source === "REVIEW" && r.mode === "TEST" && isAttempt(r) && !pend[r.id] && today(Date.parse(r.at)) && WORD_SET[r.wordId] && WORD_SET[r.wordId].subject === subject) done++;
    });
    var goal = setId ? due.length : Math.min(REVIEW_DAILY, done + due.length);
    var left = setId ? due.length : Math.max(0, goal - done);
    // 오늘 목표를 넘겨 밀린 것은 내일로 넘어가므로 내일·7일 숫자에도 넣는다
    var over = due.length - left; tomorrow += over; week += over;
    return { due: due, boxes: boxes, tomorrow: tomorrow, week: week, later: later, seen: boxes.reduce(function (a, b) { return a + b; }, 0),
      done: done, goal: goal, left: left, extra: over,
      recalled: due.filter(function (x) { return x.recalled; }).length };
  }
  var REVIEW_MAX = REVIEW_DAILY;   // 복습 한 번에 최대 30개 (하루 목표를 한 번에). 일반 세트는 10개 그대로
  function todaySegs(ri) {
    var out = ""; for (var i = 0; i < ri.goal; i++) out += '<i class="' + (i < ri.done ? "done" : "") + '"></i>'; return out;
  }
  function reviewKey(subject, setId) { return "REVIEW_" + subject + (setId ? "_" + setId : ""); }

  /* ── Problem building ───────────────────────────────── */
  function makeProblem(set, w, dir) {
    var isH = set.subject === "HNJ";
    var accepted = [w.meaning].concat(w.alt || []);
    var p = {
      problemId: set.id + "-" + w.id.slice(-6) + "-" + dir,
      wordId: w.id, dir: dir, isHanja: isH
    };
    if (dir === "F") {
      p.prompt = w.term; p.answer = w.meaning; p.accepted = accepted.concat(w.also || []);
      p.ask = isH ? "훈과 음을 떠올리세요" : "뜻을 떠올리세요";
      p.promptKind = isH ? "hanja" : "en"; p.answerKind = "ko";
    } else {
      p.prompt = w.meaning; p.answer = w.term; p.accepted = [w.term];
      p.ask = isH ? "한자를 떠올리세요" : "영단어를 떠올리세요";
      p.promptKind = "ko"; p.answerKind = isH ? "hanja" : "en";
    }
    return p;
  }
  /* ── 오답 보기 ──
   * 영어: 단어마다 뜻이 가장 가까운 단어 12개(PA_CLOSE)에서 고르고, 철자가 닮은 단어를 가끔 섞는다. 한자: 헷갈리는 글자(PA_HANJA_GROUPS)부터 고른다.
   * 두 과목 모두 정답이 둘이 되는 보기는 넣지 않는다:
   *  - 허용 뜻이 겹치는 단어 (예: "해" → year / sun)
   *  - 뜻이 가까워 둘 다 맞다고 볼 수 있는 단어 (PA_NOT, PA_SAME, 예: suggest / recommend)
   * 이 구역은 tools/check-problems.js 가 그대로 떼어 내 모든 단어로 돌려 본다. */
  var POS = Object.create(null), MEANS = Object.create(null);
  DATA.forEach(function (s) { s.words.forEach(function (w) {
    POS[w.id] = w.pos || s.pos || null;
    MEANS[w.id] = [w.meaning].concat(w.alt || [], w.also || []).map(core);
  }); });
  function sharesMeaning(a, b) { var x = MEANS[a.id], y = MEANS[b.id]; return x.some(function (m) { return y.indexOf(m) >= 0; }); }
  var NOT = Object.create(null);
  (window.PA_SAME || []).concat(window.PA_NOT || []).forEach(function (g) {
    var ws = g.split(" ");
    ws.forEach(function (x) { ws.forEach(function (y) { if (x !== y) (NOT[x] || (NOT[x] = Object.create(null)))[y] = 1; }); });
  });
  function isNear(a, b) { return !!(NOT[a.term] && NOT[a.term][b.term]); }
  // 적은 영어 단어에도 같은 뜻이 있으면 그 단어 (뜻 → 영어 RECALL에서 "만들다"에 create를 적은 경우)
  function sameMeaningWord(typed, meaning) {
    var n = norm(typed), m = core(meaning), f = null;
    DATA.some(function (s) { return s.subject === "ENG" && s.words.some(function (w) { if (norm(w.term) !== n) return false; f = MEANS[w.id].indexOf(m) >= 0 ? w : null; return true; }); });
    return f;
  }
  // 보기 표(PA_CLOSE) 읽기: 단어 번호 순서로 28글자씩, 두 글자가 단어 번호 하나. 앞 12개는 뜻이 가까운 순서, 뒤 2개는 철자가 닮은 단어
  var CLOSE_N = 12, CLOSE_LIKE = 2, B64 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_-", BY_NUM = Object.create(null);
  DATA.forEach(function (s) { if (s.subject === "ENG") s.words.forEach(function (w) { BY_NUM[+w.id.slice(6)] = w; }); });
  function closeWords(w) {
    var at = (+w.id.slice(6) - 1) * (CLOSE_N + CLOSE_LIKE) * 2, code = String(window.PA_CLOSE || "").substr(at, (CLOSE_N + CLOSE_LIKE) * 2), out = [];
    for (var i = 0; i < CLOSE_N + CLOSE_LIKE; i++) {
      var o = BY_NUM[B64.indexOf(code.charAt(i * 2)) * 64 + B64.indexOf(code.charAt(i * 2 + 1))];
      if (o && o !== w) out.push({ w: o, rank: i, like: i >= CLOSE_N });
    }
    return out;
  }

  // 한자 묶음: look 모양이 많이 닮음 · part 같은 부분을 가짐 · kind 뜻이 같은 갈래
  function hjIndex(list) { var m = Object.create(null); (list || []).forEach(function (g, gi) { Array.from(g).forEach(function (c) { (m[c] || (m[c] = [])).push(gi); }); }); return m; }
  var HG = window.PA_HANJA_GROUPS || {}, HJ_LOOK = hjIndex(HG.look), HJ_PART = hjIndex(HG.part), HJ_KIND = hjIndex(HG.kind);
  function hjShare(m, a, b) { var x = m[a], y = m[b]; return !!(x && y && x.some(function (g) { return y.indexOf(g) >= 0; })); }
  function hjEums(w) { var out = [w.eum]; (w.alt || []).forEach(function (a) { var t = String(a).split(" "); out.push(t[t.length - 1]); }); return out; }
  var LV = { A: 0, B: 1, C: 2, D: 3, E: 4, F: 5 };
  // 점수가 높은 것부터, 같은 점수끼리는 섞어서 매번 조금씩 다르게
  function hanjaDistractors(set, w, dir, answer) {
    var wE = hjEums(w), seen = Object.create(null), cands = [];
    seen[norm(answer)] = 1;
    DATA.forEach(function (s) {
      if (s.subject !== "HNJ") return;
      s.words.forEach(function (o) {
        if (o.id === w.id || sharesMeaning(o, w)) return;
        var v = dir === "F" ? o.meaning : o.term, k = norm(v);
        if (seen[k]) return; seen[k] = 1;
        var look = hjShare(HJ_LOOK, w.term, o.term), part = !look && hjShare(HJ_PART, w.term, o.term), kind = hjShare(HJ_KIND, w.term, o.term);
        var sameEum = hjEums(o).some(function (e) { return wE.indexOf(e) >= 0; }), sameHun = o.hun === w.hun;
        var d = Math.abs(LV[s.level] - LV[set.level]);
        // 한자 → 훈음: 음이나 훈이 같으면 정확히 알아야 고를 수 있다. 훈음 → 한자: 모양이 비슷한 글자가 가장 헷갈린다.
        var sc = (dir === "F" ? (sameEum ? 4 : 0) + (sameHun ? 4 : 0) + (look ? 3 : part ? 1.5 : 0)
                              : (look ? 5 : part ? 3 : 0) + (sameEum ? 3 : 0) + (sameHun ? 3 : 0)) +
                 (kind ? 2 : 0) + (d === 0 ? 1 : d === 1 ? 0.5 : 0) + Math.random();
        cands.push({ v: v, sc: sc });
      });
    });
    cands.sort(function (a, b) { return b.sc - a.sc; });
    return cands.slice(0, 3).map(function (c) { return c.v; });
  }
  function distractors(set, w, dir, answer) {
    if (set.subject === "HNJ") return hanjaDistractors(set, w, dir, answer);
    // 영어: 가까운 단어일수록 자주 나오되, 무작위 값을 더해 풀 때마다 보기가 조금씩 달라지게 한다
    function usable(o) { return o.id !== w.id && POS[o.id] === POS[w.id] && !sharesMeaning(o, w) && !isNear(o, w); }
    function val(o) { return dir === "F" ? o.meaning : o.term; }
    var out = [], easy = LV[set.level] < 2, cands = closeWords(w).filter(function (c) {
      return usable(c.w) && !(c.like && easy && dir === "F");   // 쉬운 단어의 뜻 고르기에서는 철자만 닮은 보기가 엉뚱해 보인다
    });
    // 모양이나 난이도만 보고 지울 수 없게: 같은 난이도의 단어를 조금 더 고르고, 정답이 긴 뜻("가만히 못 있는")이면 보기도 긴 것을 더 고른다
    var gap = dir === "F" && /\s/.test(answer);
    function fit(o) { return (WORD_SET[o.id].level === set.level ? .8 : 0) + (gap && /\s/.test(o.meaning) ? .8 : 0); }
    cands.forEach(function (c) { c.sc = (c.like ? (easy ? 1 : 1.7) : (CLOSE_N - c.rank) * .2) + fit(c.w) + Math.random() * 2.4; });
    cands.sort(function (a, b) { return b.sc - a.sc; });
    function add(c, loose) {
      if (out.length >= 3 || out.some(function (x) { return x.w === c.w || norm(val(x.w)) === norm(val(c.w)); }) || norm(val(c.w)) === norm(answer)) return;
      // 오답끼리 뜻이 같으면 "둘 다 아니겠지" 하고 지울 수 있으므로 피한다. 철자만 닮은 단어는 하나까지만.
      if (!loose && out.some(function (x) { return sharesMeaning(x.w, c.w) || isNear(x.w, c.w) || (x.like && c.like); })) return;
      out.push(c);
    }
    cands.forEach(function (c) { add(c); });
    cands.forEach(function (c) { add(c, true); });
    // 표에 없는 새 단어: 같은 품사, 비슷한 난이도에서 채운다
    if (out.length < 3) {
      var rest = [];
      DATA.forEach(function (s) { if (s.subject === set.subject && LV[s.level] >> 1 === LV[set.level] >> 1) s.words.forEach(function (o) { if (usable(o)) rest.push({ w: o }); }); });
      shuffle(rest).forEach(function (c) { add(c); });
    }
    return out.map(function (c) { return val(c.w); });
  }
  function buildQueue(set, opts) {
    var base = opts.wordIds ? (set ? set.words.filter(function (w) { return opts.wordIds.indexOf(w.id) >= 0; })
                                   : opts.wordIds.map(function (id) { return WORDS[id]; }).filter(Boolean))
                            : set.words;
    var words = opts.shuffle ? shuffle(base) : base.slice();
    return words.map(function (w) {
      var dir = opts.dirMap && (opts.dirMap[w.id] === "F" || opts.dirMap[w.id] === "R") ? opts.dirMap[w.id]
        : opts.dir === "mix" ? (Math.random() < .5 ? "F" : "R") : opts.dir;
      var ws = set || WORD_SET[w.id];
      var p = makeProblem(ws, w, dir);
      p.setId = ws.id; p.setVersion = ws.version;
      if (opts.mode === "TEST") {
        p.choices = shuffle([p.answer].concat(distractors(ws, w, dir, p.answer)));
      }
      return p;
    });
  }

  /* ── Router ──────────────────────────────────────────── */
  var app = $("#app");
  // 진행 중인 부드러운 스크롤(STUDY 펼치기 등)이 남아 있어도 끊고 그 자리로 옮긴다
  function jump(y) {
    try { window.scrollTo({ top: y, left: 0, behavior: "instant" }); } catch (e) {}
    window.scrollTo(0, y);
  }
  /* 스크롤 자리: 새로 들어온 화면은 맨 위, 뒤로 가기로 돌아온 화면은 보던 자리, 같은 화면을 다시 그릴 때(동기화 등)는 그대로.
   * 방문 기록의 칸마다 이름표(paKey)를 붙여 구별한다. */
  var scrollAt = Object.create(null), visitKey = null, visitN = 0, studyOpen = null, notFound = false, routeN = 0, drawnDay = "", drawnAt = 0;
  try { history.scrollRestoration = "manual"; } catch (e) {}
  /* 로그인은 했지만 만 14세 확인·약관 동의를 하지 않은 계정은, 동의하거나 나가기 전까지 다른 화면을 열지 않는다.
   * 동의 화면이 이미 떠 있으면 다시 그리지 않는다(체크해 둔 것이 풀리지 않게). */
  function holdForConsent() {
    if (!needConsent() || /^#\/(login\/consent|privacy|terms)\b/.test(location.hash)) return false;
    if ($("#c-ok")) { history.replaceState(null, "", "#/login/consent"); toast("먼저 두 가지를 확인해 주세요.\n그만두려면 아래의 나가기를 누르세요."); }
    else go("#/login/consent", true);
    return true;
  }
  function route() {
    if (!storageReady) return;   // 기록을 다 불러온 뒤에 그린다
    if (holdForConsent()) return;
    var keepY = window.scrollY, was = visitKey, key = history.state && history.state.paKey;
    if (was) scrollAt[was] = keepY;
    if (!key) { key = Date.now().toString(36) + "-" + (++visitN); try { history.replaceState({ paKey: key, from: (history.state && history.state.from) || null }, ""); } catch (e) {} }
    visitKey = key;
    if (key !== was) studyOpen = null;
    var h = location.hash.replace(/^#\/?/, "").split("/").map(function (x) { try { return decodeURIComponent(x); } catch (e) { return x; } });   // 잘못 적힌 주소는 그대로 두어 "없는 주소"가 되게
    // 세트 ID는 소문자로 적어도 찾는다
    if (h[0] === "set" && h[1]) h[1] = h[1].toUpperCase();
    if (h[0] === "review" && h[2]) h[2] = h[2].toUpperCase();
    // 과목은 english, hanja라고 적어도 찾는다
    if ((h[0] === "problems" || h[0] === "review") && h[1]) h[1] = h[1].toLowerCase().replace(/^english$/, "eng").replace(/^hanja$/, "hnj");
    notFound = false; app.classList.remove("loading");
    var turn = ++routeN; drawnDay = dayKey(new Date()); drawnAt = Date.now();
    markNav(h[0]);
    if (h[0] !== "record") paperOpen = false;
    document.documentElement.classList.toggle("in-play", h[0] === "play");   // 푸는 중에는 아래 약관 줄을 숨긴다
    if (h[0] !== "play") { if (state.ui.play && leavePlay !== noop) { leavePlay(); if (!movedElsewhere(state.ui.play)) saveActive(); } leavePlay = noop; if (state.ui.play) setTimeout(reloadFromStore, 0);   // 푸는 동안 미뤄 둔 다른 탭의 변경
      dropEmptySession(state.ui.play); state.ui.play = null; setKeys(null); }
    switch (h[0]) {
      case "problems": h[1] ? viewSetList(h[1].toUpperCase()) : viewSubjects(); break;
      case "set": viewSet(RX.setId.test(h[1] || "") ? h[1] : ""); break;
      case "play": viewPlay(); break;
      case "result": viewResult(RX.id.test(h[1] || "") ? h[1] : ""); break;
      case "record": viewRecord(); break;
      case "login": viewLogin(h[1] || null); break;
      case "register": viewRegister(); break;
      case "account": viewAccount(); break;
      case "privacy": location.replace("privacy.html"); return;
      case "terms": location.replace("terms.html"); return;
      case "review": viewReview((h[1] || "eng").toUpperCase(), h[2] ? (RX.setId.test(h[2]) ? h[2] : "_") : null); break;
      case "": viewHome(); break;
      default: viewNotFound("없는 주소입니다.");
    }
    if (turn !== routeN) return;   // 그리는 중에 다른 화면으로 넘어갔으면 그쪽이 마무리한다
    markPressed();
    // 돌아온 화면이 그때보다 짧아졌으면(펼친 목록이 접힌 경우 등) 맨 위부터
    var back = scrollAt[key];
    jump(key === was ? keepY : back && back <= document.documentElement.scrollHeight - window.innerHeight + 2 ? back : 0);
    // 화면이 스스로 포커스를 둔 곳(풀이 화면의 문제, RECALL 입력칸)이 있으면 빼앗지 않는다
    var ae = document.activeElement;
    if (!ae || ae === document.body || !app.contains(ae) || (ae.id !== "q-t" && !/^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(ae.tagName))) app.focus({ preventScroll: true });
    document.title = pageTitle(h);
    tickSoon();
  }
  window.addEventListener("hashchange", route);
  /* 홈 화면 앱이나 켜 둔 탭은 며칠씩 그대로 남아 있다. 다시 볼 때
   *  - 날짜가 바뀌었거나 그 사이 복습할 때가 된 단어가 있으면 화면을 다시 그린다 (TODAY·오늘 복습이 아까 것으로 남지 않게)
   *  - 사이트가 새로 올라와 있으면 새로 연다 (한 시간에 한 번만 확인)
   * 문제를 풀거나 로그인하는 중, 확인 창이 떠 있을 때는 하지 않는다. */
  var MY_VER = (function () { var e = document.querySelector('script[src*="js/app.js"]'), m = e && /\?v=([\w-]+)/.exec(e.src); return m ? m[1] : ""; })(), verAt = Date.now();
  function calm() { return storageReady && document.visibilityState === "visible" && /^(#\/?(problems|set|record|review|result)\b|#\/?$|$)/.test(location.hash) && !$(".ask-backdrop"); }
  function wake() {
    if (!calm()) return;
    var due = nextDue(drawnAt);
    if (drawnDay && (drawnDay !== dayKey(new Date()) || (due && due <= Date.now()))) route();
    if (!MY_VER || !window.fetch || Date.now() - verAt < (window.PA_VER_MS || 3600000)) return;
    verAt = Date.now();
    fetch(location.pathname, { cache: "no-cache" }).then(function (r) { return r.ok ? r.text() : ""; }).then(function (t) {
      var m = /js\/app\.js\?v=([\w-]+)/.exec(t);
      if (m && m[1] !== MY_VER && calm() && !syncing && !dirty.records.length && !dirty.sessions.length) location.reload();
    }).catch(function () {});
  }
  document.addEventListener("visibilitychange", wake);
  window.addEventListener("focus", wake);
  /* 화면을 켜 둔 채 자정을 넘기거나 복습할 때가 되면 그때 한 번 다시 그린다. 글을 입력하거나 설명을 읽는 중이면 1분 뒤에 다시 본다.
   * 가려져 있는 탭은 다시 볼 때 위의 wake가 처리한다.
   * 다음에 볼 시각은 화면을 그릴 때마다 다시 정한다(처음 열 때는 기록을 읽기 전이고, 그 뒤로 기록이 늘어나므로). */
  var tickT = null;
  function tickSoon() { clearTimeout(tickT); tickT = setTimeout(planTick, 500); }
  function tick() {
    if (!infoPop && !/^(INPUT|TEXTAREA)$/.test((document.activeElement || {}).tagName || "")) wake();
    planTick();
  }
  function planTick() {
    var n = new Date(), now = n.getTime(), next = new Date(n.getFullYear(), n.getMonth(), n.getDate() + 1).getTime(), due = nextDue(Math.min(drawnAt || now, now));
    if (due && due < next) next = Math.max(due, now);
    var late = drawnDay && (drawnDay !== dayKey(n) || next <= now);   // 때가 됐는데 아직 못 그렸으면
    clearTimeout(tickT); tickT = setTimeout(tick, late ? (document.visibilityState === "visible" ? 60000 : 600000) : next - now + 500);
  }
  // B28: 화면마다 탭 제목 (방문 기록에서도 구별되도록)
  function pageTitle(h) {
    var T = {
      "": "", problems: h[1] ? (SUBJECT[String(h[1]).toUpperCase()] || {}).name || "PROBLEMS" : "PROBLEMS",
      set: h[1] || "SET", play: state.ui.play ? (state.ui.play.label || state.ui.play.setId) + " · " + state.ui.play.mode : "PLAY",
      result: "RESULT", record: "RECORD", review: "REVIEW" + (h[2] ? " · " + h[2] : h[1] ? " · " + String(h[1]).toUpperCase() : ""),
      login: "LOGIN", register: "REGISTER", account: "ACCOUNT"
    };
    var t = !notFound && Object.prototype.hasOwnProperty.call(T, h[0]) ? T[h[0]] : "NOT FOUND";
    return (t ? t + " · " : "") + "PLUS_ALPHA";
  }
  // 즉시 화면 전환 (hashchange 비동기 지연 동안 입력이 사라지지 않도록)
  function go(hash, replace) { if (location.hash !== hash) history[replace ? "replaceState" : "pushState"](replace ? null : { from: location.hash || "#/" }, "", hash); route(); }
  // 고른 버튼(칩)과 지금 메뉴를 화면 읽기 프로그램에도 알린다
  function markPressed() { app.querySelectorAll(".chip").forEach(function (x) { x.setAttribute("aria-pressed", x.classList.contains("on") ? "true" : "false"); }); }
  function markNav(name) { document.querySelectorAll("[data-nav]").forEach(function (a) { var on = a.getAttribute("data-nav") === name; a.classList.toggle("on", on); if (on) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current"); }); }

  /* ── 찾을 수 없음 ── 없는 주소는 어디로 옮기지 않고 그 자리에서 알려 준다 */
  function viewNotFound(msg) {
    notFound = true;   // 탭 제목도 NOT FOUND로
    app.innerHTML = '<div class="wrap narrow"><p class="eyebrow">404</p><h1 class="h1">NOT FOUND</h1>' +
      '<p class="sub" style="margin-top:12px;white-space:pre-line">' + esc(msg) + '</p>' +
      '<div class="btn-row" style="margin-top:24px"><a class="btn solid" href="#/problems">문제 목록</a><a class="btn" href="#/">처음으로</a></div></div>';
  }

  /* ── HOME ────────────────────────────────────────────── */
  /* 최근 7일 하루하루 푼 문제 수. 누적이 커지면 하루 차이가 안 보이므로 날마다 따로 보여 준다. */
  function weekStrip(byDay) {
    var WDS = ["일", "월", "화", "수", "목", "금", "토"], days = [], max = 1, now = new Date();
    for (var i = 6; i >= 0; i--) {
      var d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i), n = byDay[dayKey(d)] || 0;
      days.push({ n: n, l: i === 0 ? "오늘" : WDS[d.getDay()] }); if (n > max) max = n;
    }
    return '<div class="week" aria-label="최근 7일">' + days.map(function (x, i) {
      return '<div class="wk' + (i === 6 ? ' today' : '') + (x.n ? '' : ' zero') + '"><span class="wk-n">' + (x.n ? fmt(x.n) : "·") + '</span>' +
        '<span class="wk-bar"><i style="height:' + (x.n ? Math.max(6, Math.round(x.n / max * 100)) : 0) + '%"></i></span><span class="wk-l">' + x.l + '</span></div>';
    }).join("") + '</div>';
  }
  function viewHome() {
    var L = lifetime();
    app.innerHTML =
      '<div class="wrap">' +
        '<section class="hero">' +
          '<p class="eyebrow">PLUS_ALPHA</p>' +
          '<h1 class="h1">EFFORT VISIBLE.</h1>' +
          '<p class="slogan">노력을 보이게.</p>' +
          // 처음 온 사람: 0이 가득한 숫자보다 시작할 곳을 먼저
          (L.attempts ? '' : '<div class="first-cta"><a class="btn solid" href="#/set/ENG_A_0001">첫 세트 시작 · ENG_A_0001</a><a class="btn" href="#/problems">세트 고르기</a>' +
            '<p class="sub">영단어 ' + fmt(TOTAL_WORDS.ENG) + '개 · 한자 ' + fmt(TOTAL_WORDS.HNJ) + '자. 푼 문제는 모두 기록되고 A4에 쌓입니다.</p>' + (IOS_APP && !authUser ? '<p class="sub">사파리에서 풀던 기록이 있다면 <a class="linklike" href="#/login">로그인</a>해서 이어 갈 수 있습니다.</p>' : '') + '</div>') +
        '</section>' +
        '<section class="lifetime" aria-label="오늘과 누적 기록">' +
          '<div class="life-two">' +
            '<div>' + secTitle("TODAY", "TODAY") + '<div class="big-num' + (L.attempts >= 1e5 || (L.byDay[dayKey(new Date())] || 0) >= 1e4 ? ' long' : '') + '">+' + fmt(L.byDay[dayKey(new Date())] || 0) + '</div><div class="sub">오늘 푼 문제</div></div>' +
            '<div>' + secTitle("LIFETIME", "LIFETIME") + '<div class="big-num' + (L.attempts >= 1e5 || (L.byDay[dayKey(new Date())] || 0) >= 1e4 ? ' long' : '') + '">' + fmt(L.attempts) + '</div><div class="sub">누적' + (L.attempts ? ' · 공부한 날 ' + fmt(L.days) + '일' : '') + '</div></div>' +
          '</div>' +
          weekStrip(L.byDay) +
        '</section>' +
        paperBlock("home") +
        '<ul class="menu">' +
          '<li><a href="#/problems"><span class="n">01</span><span class="t">PROBLEMS</span><span class="d">영단어 · 한자</span></a></li>' +
          '<li><a href="#/record"><span class="n">02</span><span class="t">RECORD</span><span class="d">기록 · A4</span></a></li>' +
          '<li><a href="' + (authUser ? '#/account' : '#/login') + '"><span class="n">03</span><span class="t">' + (authUser ? 'ACCOUNT' : 'LOGIN / REGISTER') + '</span><span class="d">' + (authUser ? '계정 · 동기화' : '기록 동기화 · 선택') + '</span></a></li>' +
        '</ul>' +
      '</div>';
    watchPaper($("#home-paper .a4-live"));
    $("#home-paper").onclick = function () { paperOpen = "scroll"; };
  }

  /* ── PROBLEMS: subject ───────────────────────────────── */
  function viewSubjects() {
    function card(code) {
      var sets = DATA.filter(function (s) { return s.subject === code; });
      var words = sets.reduce(function (n, s) { return n + s.words.length; }, 0);
      return '<a class="subject" href="#/problems/' + code.toLowerCase() + '">' +
        '<div class="code">' + code + '</div>' +
        '<div class="name">' + SUBJECT[code].name + '</div>' +
        '<div class="sub">' + SUBJECT[code].ko + ' ' + fmt(sets.length) + '세트 · ' + fmt(words) + (code === "HNJ" ? '자' : '개') + '</div>' +
        (function () { var ri = reviewInfo(code); return ri.left ? '<div class="due-line">오늘 복습 ' + ri.left + '개</div>' : ri.done ? '<div class="due-line off">오늘 복습 끝</div>' : ''; })() + '</a>';
    }
    app.innerHTML =
      '<div class="wrap">' +
        '<p class="eyebrow">01 · PROBLEMS</p>' +
        '<h1 class="h1" style="margin-bottom:40px">과목 선택</h1>' +
        '<div class="subjects">' + card("ENG") + card("HNJ") + '</div>' +
      '</div>';
  }

  /* ── PROBLEMS: set list ──────────────────────────────── */
  function viewSetList(code) {
    if (!SUBJECT[code]) { viewNotFound("없는 과목입니다."); return; }
    var f = state.ui.subjectFilter[code] || (state.ui.subjectFilter[code] = { q: "", level: "ALL", status: "ALL" });
    var levels = [];
    DATA.forEach(function (s) { if (s.subject === code && levels.indexOf(s.level) < 0) levels.push(s.level); });
    levels.sort();

    app.innerHTML =
      '<div class="wrap">' +
        '<p class="eyebrow"><a href="#/problems">01 · PROBLEMS</a> / ' + code + '</p>' +
        '<h1 class="h1">' + SUBJECT[code].name + '</h1>' +
        (function () { var ri = reviewInfo(code); return '<a class="review-banner' + (ri.left ? ' on' : '') + '" href="#/review/' + code.toLowerCase() + '">' +
          '<span><span class="k">REVIEW · TODAY</span><b>' + (ri.left ? '오늘 복습 ' + ri.done + ' / ' + ri.goal : ri.done ? '오늘 복습 끝 · ' + ri.done + '개' : '지금 복습할 ' + (code === "HNJ" ? '한자' : '단어') + ' 없음') + '</b>' +
          (ri.goal ? '<span class="segs mini">' + todaySegs(ri) + '</span>' : '') + '</span><span class="arrow" aria-hidden="true">→</span></a>'; })() +
        '<div class="toolbar">' +
          '<input class="search" type="search" placeholder="' + (code === "HNJ" ? '한자, 훈음, 세트 ID로 검색' : '단어, 뜻, 세트 ID로 검색') + '" aria-label="검색" value="' + esc(f.q) + '">' +
          '<div class="opts filters-opts">' +
            '<div class="row' + (levels.length < 5 ? ' fit' : '') + '" role="group" aria-label="난이도"><span class="lbl">LEVEL' + info("LEVEL") + '</span>' +
              ["ALL"].concat(levels).map(function (l) { return '<button class="chip' + (f.level === l ? ' on' : '') + '" data-level="' + l + '">' + (l === "ALL" ? "전체" : l + " · " + lvName(code, l)) + '</button>'; }).join("") + '</div>' +
            '<div class="row" role="group" aria-label="진행 상태"><span class="lbl">STATUS</span>' +
              [["ALL", "전체"], ["new", "NEW"], ["prog", "IN PROGRESS"], ["done", "DONE"]].map(function (s) { return '<button class="chip' + (f.status === s[0] ? ' on' : '') + '" data-status="' + s[0] + '">' + s[1] + '</button>'; }).join("") + '</div>' +
          '</div>' +
        '</div>' +
        '<div class="sets" id="sets"></div>' +
      '</div>';

    function draw() {
      var q = norm(f.q);
      var list = DATA.filter(function (s) {
        if (s.subject !== code) return false;
        if (f.level !== "ALL" && s.level !== f.level) return false;
        if (f.status !== "ALL" && setStats(s.id).status !== f.status) return false;
        if (!q) return true;
        if (norm(s.id).indexOf(q) >= 0 || norm(s.title).indexOf(q) >= 0) return true;
        return s.words.some(function (w) { return [w.term, w.meaning].concat(w.alt || [], w.also || []).some(function (x) { return norm(x).indexOf(q) >= 0; }); });
      });
      // 묶음: 난이도 → 제목 앞부분(번호 뺀 것). 묶음마다 머리글, 세트는 카드로 나눠 보인다. 순서는 DISPLAY.
      var base = setBase, num = function (t) { return String(setNum(t) || ""); };
      list.sort(function (a, b) { return DISPLAY_AT[a.id] - DISPLAY_AT[b.id]; });
      var seenW = {}; mine().r.forEach(function (r) { if (isAttempt(r)) seenW[r.wordId] = 1; });
      var html = "", lastLv = null, lastBase = null;
      list.forEach(function (s) {
        if (s.level !== lastLv) {
          var nLv = list.filter(function (x) { return x.level === s.level; }).length;
          html += '<div class="lv-head"><span class="lv-k">' + s.level + '</span><span class="lv-n">' + lvName(code, s.level) + '</span><span class="lv-c">' + nLv + '세트</span></div>';
          lastLv = s.level; lastBase = null;
        }
        var b = base(s.title);
        var oneBase = list.every(function (x) { return x.level !== s.level || base(x.title) === b; });
        if (b !== lastBase && !oneBase) {
          var nB = list.filter(function (x) { return x.level === s.level && base(x.title) === b; }).length;
          html += '<div class="grp-head">' + esc(b) + ' <span>· ' + nB + '세트</span></div>';
          lastBase = b;
        }
        var st = setStats(s.id);
        var tail = (/\d+\s*·\s*(.+)$/.exec(s.title) || [])[1];   // "7급 4 · 거–동" 처럼 번호 뒤에 붙은 부제만
        var seen = s.words.filter(function (w) { return seenW[w.id]; }).length;
        html += '<a class="set-card ' + st.status + '" href="#/set/' + s.id + '">' +
          '<span class="no">' + String(num(s.title) || (list.filter(function (x) { return x.level === s.level && base(x.title) === b; }).indexOf(s) + 1)).padStart(2, "0") + '</span>' +
          '<span class="body">' +
            '<span class="pv' + (code === "HNJ" ? ' hanja' : '') + '"' + langEn(code !== "HNJ") + '>' + s.words.slice(0, code === "HNJ" ? 6 : 4).map(function (w) { return esc(w.term); }).join(code === "HNJ" ? " " : " · ") + '</span>' +
            '<span class="sub2"><span class="mono-id">' + s.id + '</span>' + (tail ? ' · ' + esc(tail) : '') + ' · TEST ' + st.testN + '/' + s.words.length + '</span>' +
            // 점: 흰색 = 끝까지 마친 TEST에서 답함(DONE 조건) · 회색 = 풀어 봤지만 아직 TEST에서는 안 답함 · 어두움 = 안 봄
            '<span class="dots" aria-label="TEST에서 답한 ' + (code === "HNJ" ? '한자 ' : '단어 ') + st.testN + '/' + s.words.length + ', 풀어 본 ' + (code === "HNJ" ? '한자 ' : '단어 ') + seen + '/' + s.words.length + '">' +
              s.words.map(function (w) { return '<i' + (st.testWords[w.id] ? ' class="t"' : seenW[w.id] ? ' class="on"' : '') + '></i>'; }).join("") + '</span>' +
          '</span>' +
          '<span class="status ' + st.status + '">' + STATUS_LABEL[st.status] + '</span></a>';
      });
      $("#sets").innerHTML = list.length ? html : '<div class="empty">조건에 맞는 세트가 없습니다.</div>';
    }
    draw();
    $(".search").addEventListener("input", function (e) { f.q = e.target.value; draw(); });
    ["level", "status"].forEach(function (k) {
      var chips = app.querySelectorAll("[data-" + k + "]");
      chips.forEach(function (b) { b.onclick = function () {
        f[k] = b.dataset[k]; draw();
        chips.forEach(function (x) { x.classList.toggle("on", x === b); }); markPressed();
      }; });
    });
  }

  /* ── SET detail ──────────────────────────────────────── */
  // 출제 설정: 기본은 기억함. 추후 SETTINGS에서 remember를 끌 수 있게 한다.
  var DEFAULT_OPTS = { dir: "F", shuffle: true };
  state.prefs = load("prefs", { rememberOpts: true, dir: DEFAULT_OPTS.dir, shuffle: DEFAULT_OPTS.shuffle });
  var setOpts = state.prefs.rememberOpts ? { dir: state.prefs.dir || "F", shuffle: state.prefs.shuffle !== false } : { dir: DEFAULT_OPTS.dir, shuffle: DEFAULT_OPTS.shuffle };
  // 출제 방향은 과목마다 따로 기억한다 (예전 공용 값은 두 과목의 시작값으로 쓴다)
  var DIRS = ["F", "R", "mix"];
  setOpts.dirBy = { ENG: setOpts.dir, HNJ: setOpts.dir };
  if (state.prefs.rememberOpts && state.prefs.dirBy && typeof state.prefs.dirBy === "object")
    ["ENG", "HNJ"].forEach(function (k) { if (DIRS.indexOf(state.prefs.dirBy[k]) >= 0) setOpts.dirBy[k] = state.prefs.dirBy[k]; });
  function dirOf(sub) { return setOpts.dirBy[sub] || "F"; }
  function setDir(sub, d) { if (DIRS.indexOf(d) >= 0) { setOpts.dirBy[sub] = d; saveOpts(); } }
  function saveOpts() {
    if (!state.prefs.rememberOpts) return;
    state.prefs.dirBy = setOpts.dirBy; state.prefs.shuffle = setOpts.shuffle; save("prefs", state.prefs);
  }
  function viewSet(id) {
    var set = SETS[id]; if (!set) { viewNotFound("없는 세트입니다." + (id ? "\n" + id : "")); return; }
    var st = setStats(id), isH = set.subject === "HNJ", act = state.active[id];
    var dirs = [["F", isH ? "한자 → 훈음" : "영어 → 뜻"], ["R", isH ? "훈음 → 한자" : "뜻 → 영어"], ["mix", "혼합"]];

    app.innerHTML =
      '<div class="wrap has-startbar">' +
        '<p class="eyebrow"><a href="#/problems/' + set.subject.toLowerCase() + '">' + SUBJECT[set.subject].name + '</a> / ' + lvName(set.subject, set.level) + '</p>' +
        '<h1 class="h1 mono-id">' + set.id + '</h1>' +
        '<p class="sub" style="margin-top:8px">' + esc(set.title) + '</p>' +
        '<div class="kv">' +
          '<div><div class="k">WORDS</div><div class="v">' + set.words.length + '</div></div>' +
          '<div><div class="k">ATTEMPTS' + info("ATTEMPTS") + '</div><div class="v">' + fmt(st.attempts) + '</div></div>' +
          '<div><div class="k">SESSIONS' + info("SESSIONS") + '</div><div class="v">' + fmt(st.sessions) + '</div></div>' +
        '</div>' +
        '<p class="done-rule"><b>' + STATUS_LABEL[st.status] + '</b>' + info("STATUS") + ' · ' + (st.status === "done" ? '모든 ' + (isH ? '한자' : '단어') + '를 TEST에서 답했습니다.' :
          '끝낸 TEST에서 답한 ' + (isH ? '한자' : '단어') + ' ' + st.testN + ' / ' + set.words.length +
          (act && act.mode === "TEST" ? ' · 지금 푸는 TEST ' + progressOf(act).answered + ' / ' + act.queue.length : '') +   // 진행 중인 TEST는 끝나야 셈. 앞의 숫자처럼 답한 것만(건너뛴 것은 뺌)
          '<br><span class="dim">TEST를 끝까지 풀어 모든 ' + (isH ? '한자' : '단어') + '에 답하면 DONE입니다. 틀려도 괜찮지만, 건너뛴 문제는 세지 않습니다.</span>') + '</p>' +
        (act ? '<div class="resume"><div><div class="eyebrow" style="margin:0">IN PROGRESS · ' + esc(act.mode) + '</div><div>' + esc(progressOf(act).text) + '</div></div>' +
          '<div class="btn-row"><button class="btn" id="discard">버리기</button><button class="btn solid" id="resume">이어 풀기</button></div></div>' : '') +
        '<div class="opts">' +
          '<div class="row"><span class="lbl">DIRECTION' + info(isH ? "DIRECTION_H" : "DIRECTION") + '</span>' + dirs.map(function (d) { return '<button class="chip' + (dirOf(set.subject) === d[0] ? ' on' : '') + '" data-dir="' + d[0] + '">' + d[1] + '</button>'; }).join("") + '</div>' +
          '<div class="row"><span class="lbl">ORDER</span><button class="chip' + (setOpts.shuffle ? ' on' : '') + '" data-shuf="1">무작위</button><button class="chip' + (!setOpts.shuffle ? ' on' : '') + '" data-shuf="0">순서대로</button></div>' +
        '</div>' +
        '<div class="modes">' +
          '<div class="mcell"><button class="mode" data-mode="STUDY"><div class="t">STUDY</div><div class="d">' + (isH ? '한자와 훈음을' : '단어와 뜻을') + ' 훑어봅니다.<br>기록에는 남지 않습니다.</div></button>' + info(isH ? "STUDY_H" : "STUDY", "corner") + '</div>' +
          '<div class="mcell mode-start"><button class="mode" data-mode="RECALL"><div class="t">RECALL</div><div class="d">답을 먼저 떠올린 다음,<br>정답을 보고 스스로 채점합니다.</div></button>' + info("RECALL", "corner") + '</div>' +
          '<div class="mcell mode-start"><button class="mode" data-mode="TEST"><div class="t">TEST</div><div class="d">보기 4개 중에서 고릅니다.<br>채점은 다 푼 뒤에 한꺼번에 합니다.</div></button>' + info("TEST", "corner") + '</div>' +
          (function () { var n = reviewInfo(set.subject, set.id).due.length;
            return '<div class="mcell"><a class="mode" href="#/review/' + set.subject.toLowerCase() + '/' + set.id + '"><div class="t">REVIEW' + (n ? ' <span class="due-badge">' + n + '</span>' : '') + '</div><div class="d">' +
              (n ? '이 세트에서 지금 복습할 ' + (isH ? '한자 ' : '단어 ') + n + '개' : '이 세트는 지금 복습할 ' + (isH ? '한자가' : '단어가') + ' 없습니다.') + '</div></a>' + info("REVIEW", "corner") + '</div>'; })() +
        '</div>' +
        '<div id="study"></div>' +
        // 휴대폰: 엄지가 닿는 하단 고정 시작 바 (목록의 RECALL·TEST 칸은 휴대폰에서 숨김)
        '<div class="startbar" role="group" aria-label="시작">' +
          '<div class="sbcell"><button class="sb" data-mode="RECALL"><b>RECALL 시작</b><span>떠올리고 스스로 채점</span></button>' + info("RECALL", "corner") + '</div>' +
          '<div class="sbcell"><button class="sb solid" data-mode="TEST"><b>TEST 시작</b><span>보기 4개 · 다 풀고 채점</span></button>' + info("TEST", "corner on-solid") + '</div>' +
        '</div>' +
        '<p class="sub dim" style="margin-top:32px">출처: ' + esc(set.source) + ' · v' + set.version + '</p>' +
      '</div>';

    if (studyOpen === id) drawStudy(set, true);
    // 방향·순서를 바꿔도 화면을 다시 그리지 않는다 (펼친 STUDY 목록과 스크롤 위치 유지)
    app.querySelectorAll("[data-dir]").forEach(function (b) { b.onclick = function () {
      setDir(set.subject, b.dataset.dir);
      app.querySelectorAll("[data-dir]").forEach(function (x) { x.classList.toggle("on", x === b); }); markPressed();
    }; });
    app.querySelectorAll("[data-shuf]").forEach(function (b) { b.onclick = function () {
      setOpts.shuffle = b.dataset.shuf === "1"; saveOpts();
      app.querySelectorAll("[data-shuf]").forEach(function (x) { x.classList.toggle("on", x === b); }); markPressed();
    }; });
    app.querySelectorAll("[data-mode]").forEach(function (b) {
      b.onclick = function () {
        var mode = b.dataset.mode;
        if (mode === "STUDY") { drawStudy(set); return; }
        var cur = state.active[id];
        if (cur) {
          ask({
            lines: ["풀다 만 " + josa(cur.mode, "이", "가") + " 있습니다.", mode === cur.mode ? "처음부터 새로 시작할까요?" : "그만두고 " + josa(mode, "을", "를") + " 시작할까요?"],
            note: progressOf(cur).note,
            confirm: mode === cur.mode ? "새로 시작" : mode + " 시작",
            onConfirm: function () { delete state.active[id]; persist(); startSession(set, mode); }
          });
          return;
        }
        startSession(set, mode);
      };
    });
    if (act) {
      $("#resume").onclick = function () { resumeSession(id, function () { viewSet(id); }); };
      $("#discard").onclick = function () { askDiscard(act, function () { delete state.active[id]; persist(); viewSet(id); }); };
    }
  }
  function drawStudy(set, still) {   // still: 이미 펼쳐 둔 목록을 다시 그릴 때(스크롤하지 않음)
    var isH = set.subject === "HNJ"; studyOpen = set.id;
    $("#study").innerHTML = '<hr>' + secTitle("STUDY") + '<div class="wordlist">' + set.words.map(function (w) {
      return '<div class="w"><div class="term ' + (isH ? "hanja" : "en") + '"' + langEn(!isH) + '>' + esc(w.term) + '</div><div class="mean">' + esc(w.meaning) + (w.alt || w.also ? ' <span class="dim">· ' + esc((w.alt || []).concat((w.also || []).slice(0, 1)).join(" · ")) + '</span>' : '') + '</div></div>';
    }).join("") + '</div>';
    if (!still) $("#study").scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }

  // 진행 중 세션이 어디까지 왔는지: 답한 수·건너뛴 수를 나눠서
  function progressOf(cur) {
    var ids = Object.create(null); (cur.recordIds || []).forEach(function (x) { ids[x] = 1; });
    var ans = 0, sk = 0; state.records.forEach(function (r) { if (ids[r.id]) { if (isAttempt(r)) ans++; else sk++; } });
    var total = cur.queue ? cur.queue.length : 0, at = +cur.index || 0, got = Math.max(at, (cur.recordIds || []).length);   // 이전으로 돌아가 멈춘 경우 앞서 푼 것까지
    return { answered: ans, skipped: sk, at: at, total: total, left: Math.max(0, total - got),
      got: got, text: got + " / " + total + "에서 멈춤 · 답 " + ans + (sk ? " · 건너뜀 " + sk : ""),
      note: "지금까지 답한 " + ans + "문제" + (sk ? "와 건너뛴 " + sk + "문제" : "") + "는 기록에 남습니다.\n남은 " + Math.max(0, total - got) + "문제는 이어서 풀 수 없게 됩니다." };
  }
  // 진행 중 세션 버리기 (세트 화면·복습 화면 공통 문구)
  function askDiscard(cur, then) {
    ask({ lines: ["풀다 만 " + josa(cur.mode, "을", "를") + " 버릴까요?"],
      note: progressOf(cur).note,
      confirm: "버리기", danger: true, onConfirm: then });
  }
  function confirmActive(key, target, go2) {
    var cur = state.active[key];
    if (!cur) return go2();
    ask({
      lines: ["풀다 만 " + josa(cur.mode, "이", "가") + " 있습니다.", "그만두고 " + josa(target, "을", "를") + " 시작할까요?"],
      note: progressOf(cur).note,
      confirm: "시작",
      onConfirm: function () { delete state.active[key]; persist(); go2(); }
    });
  }

  /* ── Session ─────────────────────────────────────────── */
  function startSession(set, mode, wordIds, retryOf, dirMap) {
    var dir = dirOf(set.subject);
    var s = {
      id: uid("S"), setId: set.id, setVersion: set.version, mode: mode, dir: dirMap ? "retry" : dir, shuffle: setOpts.shuffle,
      queue: buildQueue(set, { mode: mode, dir: dir, dirMap: dirMap, shuffle: setOpts.shuffle, wordIds: wordIds }),
      retryOf: retryOf || null,
      index: 0, recordIds: [], spent: {}, startedAt: new Date().toISOString()
    };
    state.active[set.id] = s; persist();
    state.ui.play = s; go("#/play");
  }

  function startReview(subject, setId, mode, wordIds, retryOf, dirMap) {
    var key = reviewKey(subject, setId), dir = dirOf(subject);
    var s = {
      id: uid("S"), setId: key, setVersion: null, mode: mode, dir: dirMap ? "retry" : dir, shuffle: true,
      review: { subject: subject, setId: setId || null },
      label: "REVIEW · " + (setId || SUBJECT[subject].name),
      queue: buildQueue(null, { mode: mode, dir: dir, dirMap: dirMap, shuffle: true, wordIds: wordIds }),
      retryOf: retryOf || null,
      index: 0, recordIds: [], spent: {}, startedAt: new Date().toISOString()
    };
    if (!s.queue.length) { toast("복습할 단어가 없습니다."); return; }
    state.active[key] = s; persist();
    state.ui.play = s; go("#/play");
  }
  function reviewHref(rv) { return "#/review/" + rv.subject.toLowerCase() + (rv.setId ? "/" + rv.setId : ""); }

  function addRecord(s, p, userAnswer, result, ms) {
    var r = {
      id: uid("R"), sessionId: s.id, setId: p.setId || s.setId, dataVersion: p.setVersion || s.setVersion, mode: s.mode,
      source: s.review ? "REVIEW" : "SET",
      problemId: p.problemId, wordId: p.wordId, dir: p.dir,
      prompt: p.prompt, answer: p.answer,             // 출제 당시 내용 스냅샷
      choices: p.choices || null,
      userAnswer: userAnswer, result: result,          // correct | wrong | skipped
      grading: s.mode === "RECALL" ? "self" : "auto",
      at: new Date().toISOString(), durationMs: ms
    };
    if (authUser) r.uid = authUser.id;            // 계정 기록 표시 (로그인하지 않았으면 이 기기 전용)
    var oldId = s.recordIds[s.index];
    if (oldId) {   // 이전으로 돌아와 새로 답함: 앞 답을 지우고 이 답으로 바꾼다
      var old = recById(oldId);
      if (old && locked(old)) { toast("이미 계정에 저장된 답이라 바꿀 수 없습니다."); s.index++; persist(); return; }
      state.records = state.records.filter(function (x) { return x.id !== oldId; });
      dirty.records = dirty.records.filter(function (x) { return x.id !== oldId; });
      idbDel("records", [oldId]); ownVer++;
    }
    delete s.shown;
    s.recordIds[s.index] = r.id;
    state.records.push(r); markDirty("records", r);
    s.index++; persist();
  }

  var sending = Object.create(null);   // 지금 계정에 올리고 있는 기록
  function locked(r) { return !!(r._s || sending[r.id]); }   // 계정에 올라갔거나 지금 올리는 중인 기록은 바꾸지 않는다
  function recById(id) { var f = null; state.records.some(function (x) { if (x.id === id) { f = x; return true; } return false; }); return f; }
  function finishSession(s) {
    var recs = state.records.filter(function (r) { return r.sessionId === s.id; });
    var summary = {
      id: s.id, setId: s.setId, mode: s.mode, retryOf: s.retryOf || null, review: s.review || null, label: s.label || null, startedAt: s.startedAt, endedAt: new Date().toISOString(),
      attempts: recs.filter(isAttempt).length,
      correct: recs.filter(function (r) { return r.result === "correct"; }).length,
      skipped: recs.filter(function (r) { return r.result === "skipped"; }).length,
      total: s.queue.length
    };
    if (authUser) summary.uid = authUser.id;
    state.sessions.push(summary); markDirty("sessions", summary);
    Object.keys(state.activeAll).forEach(function (o) { var m = state.activeAll[o]; Object.keys(m).forEach(function (k) { if (m[k] === s || (m[k] && m[k].id === s.id)) delete m[k]; }); });
    persist(); savePlaying(null);
    scheduleSync(1500);
    leavePlay = noop; setKeys(null); go("#/result/" + s.id, true);   // 뒤로가기 시 끝난 문제 화면이 아니라 세트 화면으로
  }

  /* ── PLAY ────────────────────────────────────────────── */
  function noop() {}
  var leavePlay = noop;   // 답하지 않고 문제를 떠날 때 본 시간을 적어 둔다
  window.addEventListener("pagehide", function () { if (state.ui.play && leavePlay !== noop) { leavePlay(); if (!movedElsewhere(state.ui.play)) saveActive(); } });
  var keyHandler = null;
  // inKey: 지금 처리 중인 입력이 키보드에서 왔는지 (입력 잠금 시간을 키보드·클릭에 따로 쓰기 위해)
  var inKey = false;
  function setKeys(fn) {
    if (keyHandler) document.removeEventListener("keydown", keyHandler);
    // Ctrl·Alt·Cmd와 함께 누른 키는 브라우저 단축키(탭 이동, 뒤로 가기, 저장)이므로 건드리지 않는다
    keyHandler = fn ? function (e) { if (e.ctrlKey || e.metaKey || e.altKey) return; inKey = true; try { fn(e); } finally { inKey = false; } } : null;
    if (keyHandler) document.addEventListener("keydown", keyHandler);
  }
  window.addEventListener("hashchange", function () { if (!/^#\/play/.test(location.hash)) setKeys(null); });
  // 한 문제도 지나지 않고 풀이 화면을 떠난 세션은 남기지 않는다 (IN PROGRESS · 0 / 10 방지)
  function dropEmptySession(s) {
    if (!s || (+s.index || 0) > 0 || (s.recordIds || []).length) return;
    var k = s.review ? reviewKey(s.review.subject, s.review.setId) : s.setId;
    if (state.active[k] === s) { delete state.active[k]; persist(); }
    savePlaying(null);
  }

  // 이어 풀기: 이 화면을 연 뒤 다른 탭이 바꾼 것(본 시간, 정답을 본 것, 더 푼 것)을 먼저 받아 온다
  function resumeSession(key, redraw) {
    if (storageOk) saveActive();
    var s = state.active[key];
    if (!s) { toast("다른 탭에서 끝냈거나 버린 세션입니다."); redraw(); reloadFromStore(true); return; }
    state.ui.play = s; go("#/play");
  }
  function viewPlay() {
    var s = state.ui.play;
    if (!s) { var k = loadPlaying(); if (k && state.active[k]) s = state.ui.play = state.active[k]; }   // 새로고침해도 이어서
    if (s) savePlaying(s.review ? reviewKey(s.review.subject, s.review.setId) : s.setId);
    if (!s) {   // 이어 풀 것이 없으면(다른 탭에서 끝냈거나 버림) 풀던 세트나 복습 화면으로, 그것도 모르면 과목 선택으로
      var was = loadPlaying() || "", rk = /^REVIEW_(ENG|HNJ)(?:_(.+))?$/.exec(was); savePlaying(null);
      go(SETS[was] ? "#/set/" + was : rk ? reviewHref({ subject: rk[1], setId: rk[2] }) : "#/problems", true); return;
    }
    if (s.index >= s.queue.length) { finishSession(s); return; }
    var p = s.queue[s.index], t0 = performance.now(), revealed = false, busy = false;
    var rid = s.recordIds[s.index], here = rid ? recById(rid) : null;   // 이전으로 돌아온 문제면 앞서 낸 답
    var fixed = !!rid && (!here || locked(here));   // 이미 계정에 올라간 답(로그아웃했다 다시 들어온 경우 등): 볼 수만 있고 바꿀 수 없다
    var qi = s.index, before = Math.max(+(s.spent || (s.spent = {}))[qi] || 0, (here && here.durationMs) || 0);
    leavePlay = function () { leavePlay = noop; if (!revealed && !busy) s.spent[qi] = elapsed(); };
    // 새 문제가 뜬 직후 잠깐은 입력을 받지 않는다: 앞 문제에서 연달아 누른 키·두 번 탭이
    // 아직 보지도 못한 다음 문제에 적용되지 않도록 (등장 애니메이션 시간과 맞춤)
    // 앞 문제에서 이어진 입력(두 번 탭, 연달아 누른 키)이 새 문제에 적용되지 않게 아주 잠깐만 막는다.
    // 너무 길면 빠르게 푸는 사람에게 버튼이 먹통처럼 느껴지므로 짧게: 탭 0.12초, 키 0.35초.
    // 키는 막힌 동안 또 누르면 그때부터 다시 센다(연달아 두드린 키가 중간에 새어 나가지 않게). 키로 건너뛰기는 0.5초.
    var T = window.PA_INPUT_LOCK_MS;   // 자동 테스트에서만 바꿈
    var LOCK_KEY = typeof T === "number" ? T : 350, LOCK_PTR = typeof T === "number" ? T : 120;
    var blockedAt = -1e9, revealedAt = 0;
    function early(more) { var now = performance.now(); return now - t0 < LOCK_KEY + (LOCK_KEY && more || 0) || now - blockedAt < LOCK_KEY; }
    function ready(more) {
      if (!inKey ? performance.now() - t0 < LOCK_PTR : early(more)) { if (inKey) blockedAt = performance.now(); return false; }
      return still();
    }
    // 이 세션을 다른 탭에서 이어 풀었으면 그쪽을 따른다(같은 문제가 두 번 기록되지 않게)
    function still() {
      if (!movedElsewhere(s)) return true;
      leavePlay = noop; setKeys(null); state.ui.play = null; savePlaying(null);
      state.activeAll = loadActive(); ownVer++;
      var x = state.active[s.review ? reviewKey(s.review.subject, s.review.setId) : s.setId];
      toast(x && x.id === s.id ? "다른 탭에서 이어 푼 세션입니다.\n" + (s.review ? "복습" : "세트") + " 화면에서 이어 풀 수 있습니다." :
        // 다른 탭에서 로그인하거나 로그아웃해서 주인이 바뀐 경우: 세션은 원래 주인에게 그대로 있다
        Object.keys(state.activeAll).some(function (o) { return Object.keys(state.activeAll[o]).some(function (k) { return state.activeAll[o][k].id === s.id; }); }) ?
          (authUser ? "다른 탭에서 로그인해 멈췄습니다.\n풀던 문제는 로그인 전 기록에 남아 있습니다." : "다른 탭에서 로그아웃해 멈췄습니다.\n다시 로그인하면 이어 풀 수 있습니다.") : "다른 탭에서 끝냈거나 버린 세션입니다.");
      go(s.review ? reviewHref(s.review) : "#/set/" + s.setId, true); reloadFromStore(true);
      return false;
    }
    // RECALL: 정답이 뜬 직후에 이어진 입력으로 채점되지 않게. 입력한 답이 맞으면 Enter 두 번으로 바로 넘어가도록 아주 짧게만 막는다
    var judgeLock = 150;
    function judging() { return performance.now() - revealedAt >= (typeof T === "number" ? T : inKey ? judgeLock : LOCK_PTR); }
    function canJudge() { return judging() && still(); }

    app.innerHTML =
      '<div class="wrap play">' +
        '<div>' +
          '<div class="play-head"><span class="mono-id">' + esc(s.label || s.setId) + ' · ' + s.mode + '</span>' +
          '<span class="qno" id="q-no"><b>' + String(s.index + 1).padStart(2, "0") + '</b><span> / ' + String(s.queue.length).padStart(2, "0") + '</span></span></div>' +
          '<div class="segs" aria-hidden="true">' + s.queue.map(function (_, i) { return '<i class="' + (i < s.index ? "done" : i === s.index ? "cur" : "") + '"></i>'; }).join("") + '</div>' +
        '</div>' +
        '<div class="stage enter" id="stage"></div>' +
        '<div class="play-foot"><button class="btn" id="quit" aria-label="중단하고 나가기"><span class="wide-only">중단하고 </span>나가기</button>' +
          (s.mode === "TEST" ? '<button class="btn" id="prev"' + (s.index > 0 ? '' : ' disabled') + ' aria-label="이전 문제로 돌아가기">이전 <span class="key">←</span></button>' : '') +
          (rid ? '<button class="btn" id="skip" aria-label="' + (here && here.result === "skipped" ? '건너뛴 채로' : '고른 답 그대로') + ' 다음 문제로">다음 <span class="key">→</span></button>'
                                             : '<button class="btn" id="skip">건너뛰기 <span class="key">Esc</span></button>') + '</div>' +
      '</div>';

    var stage = $("#stage");
    var longest = p.promptKind === "en" ? Math.max.apply(null, String(p.prompt).split(/\s+/).map(function (x) { return x.length; })) : 0;
    var promptFit = longest > 10 ? ' style="--fit:calc((100vw - 40px) / ' + (longest * .6).toFixed(1) + ')"' : '';   // 긴 단어가 두 줄로 갈라지지 않게
    var promptCls = "prompt " + (p.promptKind === "hanja" ? "hanja" : p.promptKind === "ko" ? "ko" : "en");
    // 문제는 제목(h1)이고, 새 문제가 뜨면 포커스를 받는다: 화면 읽기 프로그램이 "02 / 10 paper"를 읽고, Tab을 누르면 바로 보기로 간다
    var promptHtml = '<h1 class="' + promptCls + '" id="q-t" tabindex="-1" aria-labelledby="q-no q-t"' + langEn(p.promptKind === "en") + promptFit + '>' + esc(p.prompt) + '</h1>';
    function focusQ() { $("#q-t").focus({ preventScroll: true }); }
    // 들어온 화면으로 되돌아간다(방문 기록에 문제 화면이 쌓이지 않게). 다른 데서 들어왔으면 세트·복습 화면으로 바꿔 끼운다
    $("#quit").onclick = function () {
      setKeys(null);
      var to = s.review ? reviewHref(s.review) : "#/set/" + s.setId, from = history.state && history.state.from;
      if (from === to) history.back(); else go(to, true);
    };
    function next() {
      // 화면을 이미 떠났거나 다른 세션으로 바뀌었으면 늦게 도착한 전환은 버린다
      if (state.ui.play !== s || !/^#\/play/.test(location.hash)) return;
      setKeys(null); viewPlay();
    }
    // 이 문제를 본 시간. 이전으로 돌아오거나 나갔다 이어 풀어도 앞서 본 시간에 더한다(다시 열어서 SPEED가 높아지지 않게)
    function elapsed() { return Math.min(864e5, Math.round(before + performance.now() - t0)); }
    $("#skip").onclick = function () {
      if (busy || revealed || !ready(150)) return; busy = true;   // 정답을 본 뒤에는 건너뛸 수 없다(맞음·틀림을 골라야 함)
      if (s.recordIds[s.index]) { s.spent[qi] = elapsed(); s.index++; persist(); next(); return; }   // 돌아온 문제: 앞서 낸 답(또는 건너뜀)을 그대로 두고 다음으로
      addRecord(s, p, null, "skipped", elapsed()); next();
    };
    // TEST: 이전 문제로 돌아가기. 답은 그대로 남아 있고(점선 표시), 다른 보기를 고를 때만 바뀐다.
    // 이미 계정에 올라간 답(또는 올리는 중)은 서버와 어긋나므로 바꾸지 않는다. 돌아가서 보는 것은 된다(fixed).
    if ($("#prev")) $("#prev").onclick = function () {
      if (busy || !ready() || s.index <= 0) return;
      busy = true; s.spent[qi] = elapsed(); s.index--; persist(); next();
    };

    if (s.mode === "RECALL") {
      // 터치 기기의 입력 모드: 한 번 켜면 끌 때까지 유지 (정답 확인은 끄지 않음)
      var typing = !TOUCH || !!state.prefs.recallTyping;
      stage.innerHTML =
        promptHtml +
        '<div class="ask">' + esc(p.ask) + '</div>' +
        '<div class="input-wrap" id="iw"' + (typing ? '' : ' hidden') + '>' +
          '<input class="answer-input" id="ans" maxlength="60" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="done" placeholder="' + (TOUCH ? esc(String(p.ask).replace("떠올리세요", "입력")) : '입력하지 않고 떠올리기만 해도 됩니다') + '" aria-label="' + esc((s.index + 1) + " / " + s.queue.length + ", " + p.prompt + ". 답 입력") + '">' +
          (TOUCH ? '<button class="input-off" id="typeoff" aria-label="입력 끄기">입력 끄기</button>' : '') +
        '</div>' +
        (TOUCH ? '<button class="linklike" id="typeit"' + (typing ? ' hidden' : '') + '>직접 입력하기</button>' : '') +
        '<div class="btn-row" style="margin-top:24px" id="act"><button class="btn solid" id="reveal">정답 확인 <span class="key">Enter</span></button><button class="btn kb-only" id="skip2">건너뛰기</button></div>';
      var input = $("#ans");
      var setTyping = function (on) {
        state.prefs.recallTyping = on; save("prefs", state.prefs);
        $("#iw").hidden = !on; $("#typeit").hidden = on;
        if (on) input.focus(); else { input.value = ""; input.blur(); }
      };
      if (TOUCH) {
        $("#typeit").onclick = function () { setTyping(true); };
        $("#typeoff").onclick = function () { setTyping(false); };
        bindKeyboardView(input);
        // 키보드가 열린 채로 누를 때 입력창 포커스가 먼저 풀려 화면이 바뀌고 탭이 빗나가지 않도록
        $("#skip2").onclick = function () { $("#skip").click(); };   // 키보드가 떠서 아래 버튼줄이 숨었을 때 쓰는 건너뛰기
        ["#typeoff", "#reveal", "#skip", "#skip2", "#quit"].forEach(function (sel) {
          var el = $(sel);
          el.addEventListener("pointerdown", function (e) { if (document.activeElement === input) e.preventDefault(); });
          el.addEventListener("mousedown", function (e) { if (document.activeElement === input) e.preventDefault(); });
        });
      }
      // 정답을 본 채로 나갔다가 이어 풀거나 새로고침한 문제: 정답을 다시 펼쳐 둔다(안 본 것처럼 건너뛸 수 없게)
      var seen = s.shown && s.shown.i === s.index ? s.shown : null;
      if (!seen) { if (typing) input.focus(); else focusQ(); }
      var reveal = function () {
        var typed = input.value.trim();
        // 답을 입력했으면 이 문제를 보고 누른 것이 분명하므로 잠금 없이 바로 확인한다
        if (revealed || busy || !input.isConnected || !(typed ? still() : ready())) return;
        s.shown = { i: s.index, typed: typed, ms: elapsed() }; saveActive();
        show(typed, s.shown.ms);
      };
      var show = function (typed, ms) {
        revealed = true; $("#skip").disabled = true;
        var match = typed && p.accepted.some(function (a) { return sameAnswer(a, typed); });
        var twin = typed && !match && p.answerKind === "en" ? sameMeaningWord(typed, p.prompt) : null;
        input.disabled = true; var tb = $("#typeit"); if (tb) tb.hidden = true; var to = $("#typeoff"); if (to) to.hidden = true;
        $("#act").outerHTML =
          '<div class="reveal">' +
            '<div class="k">ANSWER</div><div class="a ' + (p.answerKind === "hanja" ? "hanja" : "") + '"' + langEn(p.answerKind === "en") + '>' + esc(p.answer) + '</div>' +
            (p.accepted.length > 1 ? '<div class="sub">이것도 정답: ' + esc(p.accepted.slice(1).join(", ")) + '</div>' : '') +
            (typed ? '<div class="match" id="match">' + (match ? '입력한 답이 정답과 같습니다.' : twin ? '입력한 <b lang="en">' + esc(twin.term) + '</b>에도 같은 뜻이 있습니다. <br>맞음을 골라도 됩니다.' : '입력한 답이 정답과 다릅니다. <br>' + (TOUCH ? '오타이거나 뜻이 맞으면 맞음을 고르세요.' : '오타이거나 뜻이 맞으면 1, 틀렸으면 2를 누르세요.')) + '</div>' : '') +
            '<div class="btn-row" style="justify-content:center;margin-top:24px">' +
              '<button class="btn" id="right"' + (typed ? ' aria-describedby="match"' : '') + '>맞음 <span class="key">1</span></button>' +   // 왼쪽부터 1, 2
              '<button class="btn" id="wrong">틀림 <span class="key">2</span></button>' +
            '</div>' +
          '</div>';
        $("#right").onclick = function () { if (busy || !canJudge()) return; busy = true; addRecord(s, p, typed || null, "correct", ms); next(); };
        $("#wrong").onclick = function () { if (busy || !canJudge()) return; busy = true; addRecord(s, p, typed || null, "wrong", ms); next(); };
        // 입력한 답이 맞을 때만 "맞음"에 포커스(Enter로 넘어감). 다르거나 입력이 없으면 어느 쪽에도 두지 않는다: 오타 하나에 Enter로 틀림이 기록되지 않게
        judgeLock = match ? 80 : 150;
        if (match) $("#right").focus();
        else { var rv = app.querySelector(".reveal"); if (rv) { rv.tabIndex = -1; rv.focus({ preventScroll: true }); } }
        revealedAt = performance.now();
        try { $("#right").scrollIntoView({ block: "nearest" }); } catch (e) {}   // 낮은 화면(가로로 눕힌 휴대폰)에서 아래로 밀려나 있으면 보이게
      };
      if (seen) {
        if (seen.typed) { input.value = seen.typed; $("#iw").hidden = false; }
        show(seen.typed, seen.ms);
        if (typeof T !== "number") revealedAt += 230;   // "이어 풀기"를 두 번 누른 입력이 채점이 되지 않게 조금 더 막는다
      } else $("#reveal").onclick = reveal;
      var composedEnter = false;
      input.addEventListener("compositionend", function () { if (composedEnter) { composedEnter = false; setTimeout(reveal, 30); } });
      setKeys(function (e) {
        // 한글을 조합하는 중에 누른 Enter: 글자가 확정되면 바로 정답을 확인한다(Enter를 한 번 더 누르지 않게). 한자 변환 중의 Enter는 후보를 고르는 것이라 뺀다
        if (e.isComposing) { composedEnter = !revealed && !e.repeat && p.answerKind !== "hanja" && (e.key === "Enter" || /Enter$/.test(e.code || "")); return; }
        composedEnter = false;
        if (e.repeat) { if (e.key === "Enter") e.preventDefault(); return; }   // 누르고 있는 Enter로 채점까지 되지 않게
        // 새 문제가 뜬 직후의 채점·확인 키는 앞 문제에서 이어진 것: 입력칸에도 들어가지 않게 버린다
        if (!revealed && !input.value.trim() && /^(1|2|Enter|Escape)$/.test(e.key) && early()) { blockedAt = performance.now(); e.preventDefault(); return; }
        // 처리한 키는 preventDefault: 채점 키(1·2)가 다음 문제 입력칸에 글자로 들어가지 않게
        if (!revealed && e.key === "Enter") { e.preventDefault(); reveal(); }
        else if (revealed && e.key === "Enter") {   // 포커스가 맞음·틀림에 있을 때만 채점
          var on = document.activeElement;
          if (on && (on.id === "right" || on.id === "wrong")) { e.preventDefault(); on.click(); }
        }
        else if (revealed && e.key === "1") { e.preventDefault(); $("#right").click(); }
        else if (revealed && e.key === "2") { e.preventDefault(); $("#wrong").click(); }
        // 건너뛰기: Esc. S는 입력칸이 없을 때만(영어 답이 s로 시작할 수 있으므로)
        else if (!revealed && e.key === "Escape") { e.preventDefault(); $("#skip").click(); }
        else if (!revealed && $("#iw").hidden && (e.key === "s" || e.key === "S")) { e.preventDefault(); $("#skip").click(); }
      });
    } else { // TEST
      stage.innerHTML =
        promptHtml +
        '<div class="ask">' + esc(String(p.ask).replace("떠올리세요", "고르세요")) + (here && here.result === "skipped" ? '<br>앞서 건너뛴 문제입니다.' : '') + (fixed ? '<br>이미 계정에 저장되어 바꿀 수 없습니다.' : '') + '</div>' +
        '<div class="choices">' + p.choices.map(function (c, i) {
          var was = here && here.result !== "skipped" && here.userAnswer === c;   // 돌아왔을 때 앞서 고른 답 표시
          return '<button class="choice ' + (p.answerKind === "hanja" ? "hanja" : "") + (was ? ' was' : '') + '" data-i="' + i + '"' + (fixed ? ' disabled' : '') + '><span class="n">' + (i + 1) + '</span><span' + langEn(p.answerKind === "en") + '>' + esc(p.answerKind === "ko" ? plain(c) : c) + '</span>' + (was ? '<span class="was-tag">앞서 고른 답</span>' : '') + '</button>';
        }).join("") + '</div>';
      var pick = function (i) {
        if (fixed) { toast("이미 계정에 저장된 답이라 바꿀 수 없습니다."); return; }
        var c = p.choices[i]; if (c == null || busy || !ready()) return;
        busy = true;
        var ms = elapsed();
        var btns = app.querySelectorAll(".choice");
        btns.forEach(function (b, k) { b.disabled = true; if (k === i) b.classList.add("picked"); });
        if (navigator.vibrate && TOUCH) { try { navigator.vibrate(10); } catch (e) {} }
        addRecord(s, p, c, c === p.answer ? "correct" : "wrong", ms);
        setTimeout(next, REDUCED ? 60 : 160);   // 선택한 칸이 잠깐 반전된 뒤 다음 문제로
      };
      app.querySelectorAll(".choice").forEach(function (b) { b.onclick = function () { pick(+b.dataset.i); }; });
      setKeys(function (e) {
        if (e.repeat || e.isComposing) return;   // 누르고 있는 키의 자동 반복은 무시
        if (/^[1-4]$/.test(e.key)) { e.preventDefault(); pick(+e.key - 1); }
        else if (e.key === "Escape" || e.key === "s" || e.key === "S") { e.preventDefault(); $("#skip").click(); }   // 건너뛰기: 두 모드 모두 Esc (S도 됨)
        else if ((e.key === "ArrowLeft" || e.key === "Backspace") && $("#prev") && !$("#prev").disabled) { e.preventDefault(); $("#prev").click(); }
        else if (e.key === "ArrowRight" && rid) { e.preventDefault(); $("#skip").click(); }
      });
      focusQ();
    }
  }

  /* ── RESULT ──────────────────────────────────────────── */
  // 다시 풀기 결과의 이름: 앞 세션에서 틀린 것만이면 오답, 건너뛴 것만이면 건너뛴 문제, 섞였거나 앞 기록이 없으면 그냥 다시 풀기
  function retryName(sum, recs) {
    var mineW = Object.create(null), n = { wrong: 0, skipped: 0 };
    recs.forEach(function (r) { mineW[r.wordId] = 1; });
    mine().r.forEach(function (r) { if (r.sessionId === sum.retryOf && mineW[r.wordId] && n[r.result] != null) n[r.result]++; });
    return n.wrong && !n.skipped ? "오답 다시 풀기" : n.skipped && !n.wrong ? "건너뛴 문제 다시 풀기" : "다시 풀기";
  }
  function viewResult(id) {
    var sum = mine().s.filter(function (s) { return s.id === id; })[0];
    if (!sum) { viewNotFound("결과를 찾을 수 없습니다.\n다른 기기나 다른 계정의 기록이거나, 이미 지워진 결과입니다."); return; }
    var recs = mine().r.filter(function (r) { return r.sessionId === id; });
    var wrong = recs.filter(function (r) { return r.result !== "correct"; });
    // 그때의 누적: 이 세션을 끝낸 때까지 답한 다른 문제. 나중에 다시 열어도 숫자가 바뀌지 않는다
    var end = sum.endedAt || (recs.length ? recs[recs.length - 1].at : ""), before = 0;
    mine().r.forEach(function (r) { if (r.sessionId !== id && isAttempt(r) && r.at <= end) before++; });
    var rv = sum.review;
    var sp = speedOf(recs), nx = rv ? null : nextSet(sum.setId);
    var isH = rv ? rv.subject === "HNJ" : sum.setId.indexOf("HNJ") === 0;
    var rvi = rv ? reviewInfo(rv.subject, rv.setId) : null, leftDue = rvi ? rvi.left : 0;
    // RECALL 복습 뒤에는 같은 단어를 TEST로 확인해야 상자가 올라간다
    // RECALL 복습 뒤 TEST로 확인할 단어: 이번에 나온 단어 전부 (맞음·틀림·건너뜀 모두).
    // 틀린 단어는 상자가 내려가 내일로 미뤄져도, 오늘 TEST로 한 번 더 확인한다.
    var toTest = [];
    if (rv && sum.mode === "RECALL") {
      recs.forEach(function (r) { if (WORDS[r.wordId] && toTest.indexOf(r.wordId) < 0) toTest.push(r.wordId); });
      toTest = toTest.slice(0, REVIEW_MAX);
    }

    app.innerHTML =
      '<div class="wrap narrow">' +
        '<div class="result-head">' +
          '<p class="eyebrow mono-id">' + esc(sum.label || sum.setId) + ' · ' + sum.mode + '</p>' +
          '<h1 class="h1">SESSION COMPLETE</h1>' + (sum.retryOf ? '<p class="sub" style="margin:8px 0 0">' + retryName(sum, recs) + '</p>' : '') +
          '<div class="plus">+' + fmt(sum.attempts) + '</div>' +
          '<div class="sub">이번에 푼 문제</div>' +
        '</div>' +
        (toTest.length ? '<div class="totest"><p class="sub">RECALL은 연습이라 복습 상자가 올라가지 않습니다.<br>같은 ' + (isH ? '한자' : '단어') + '를 TEST로 확인하세요.</p>' +
          '<button class="btn solid" id="totest">TEST로 확인 · ' + toTest.length + '개</button></div>' : '') +
        '<div class="stats">' +
          '<div><div class="k">CORRECT' + info("CORRECT") + '</div><div class="v">' + sum.correct + ' <small>/ ' + sum.attempts + '</small></div></div>' +
          '<div><div class="k">SPEED' + info("SPEED") + '</div><div class="v">' + (sp.score == null ? '—' : sp.score) + '</div>' +
            (sum.mode !== "TEST" ? '<div class="stat-note">RECALL은 스스로 채점해서 속도 점수가 없습니다.</div>' :
            (sp.avgMs != null ? '<div class="stat-note">정답 평균 ' + (sp.avgMs / 1000).toFixed(1) + '초</div>' : '') +
            '<div class="stat-note nw"><span>1.5초 안에 맞히면 100</span> · <span>10초 넘으면 0</span></div>') + '</div>' +
          '<div><div class="k">SKIPPED' + info("SKIPPED") + '</div><div class="v">' + sum.skipped + '</div></div>' +
        '</div>' +
        '<div class="lifetime-block">' +
          secTitle("LIFETIME RECORD") +
          '<div class="big-num">' + fmt(before + sum.attempts) + '</div>' +
          '<div class="sub">누적 문제 풀이</div>' +
          '<canvas class="grid-canvas" id="grid" aria-label="기존 기록 ' + before + '개와 이번 기록 ' + sum.attempts + '개"></canvas>' +
          '<div class="legend"><span><i style="background:#3a3a3a"></i>기존 ' + fmt(before) + '</span><span><i style="background:#fff"></i>이번 ' + fmt(sum.attempts) + '</span></div>' +
        '</div>' +
        (wrong.length ? '<div class="review">' + secTitle("다시 볼 문제 " + wrong.length) +
          '<div class="r head"><span>QUESTION</span><span>ANSWER</span><span class="c3">YOURS</span></div>' +
          wrong.map(function (r) {
            return '<div class="r"><span class="' + (isH && r.dir === "F" ? "hanja" : "") + '"' + langEn(!isH && r.dir === "F") + '>' + esc(r.prompt) + '</span><span class="' + (isH && r.dir === "R" ? "hanja" : "") + '"' + langEn(!isH && r.dir === "R") + '>' + esc(r.answer) + '</span>' +
              '<span class="c3 ' + (r.result === "wrong" ? "x" : "dim") + '"' + langEn(!isH && r.dir === "R" && r.result === "wrong") + '>' + (r.result === "skipped" ? "건너뜀" : esc(r.userAnswer || "—")) + '</span></div>';
          }).join("") + '</div>' : '') +
        '<div class="btn-row result-actions">' + (function () {
          var retryB = wrong.length ? '<button class="btn' + (toTest.length ? '' : ' solid') + '" id="retry">' + (function () {
            var sk = wrong.filter(function (r) { return r.result === "skipped"; }).length, wr = wrong.length - sk;
            return !sk ? '오답만 다시 풀기 · ' + wr : !wr ? '건너뛴 문제 다시 풀기 · ' + sk : '다시 풀기 · 틀림 ' + wr + ' · 건너뜀 ' + sk;
          })() + '</button>' : '';
          var nextB = nx ? '<a class="btn' + (wrong.length ? '' : ' solid') + '" href="#/set/' + nx.id + '">다음 세트 · ' + nx.id + '</a>' : '';
          var backB = rv ? '<a class="btn' + (wrong.length || toTest.length ? '' : ' solid') + '" href="' + reviewHref(rv) + '">' + (leftDue ? (rv.setId ? '남은 복습 ' : '오늘 남은 복습 ') + leftDue + '개' : '복습 화면으로') + '</a>'
              : '<a class="btn" href="#/set/' + esc(sum.setId) + '">세트로 돌아가기</a>';
          // 세트 RECALL을 끝내면: (오답이 있으면 다시 풀기) → 세트로 돌아가기 → 다음 세트
          return sum.mode === "RECALL" && !rv ? retryB + backB + nextB : retryB + nextB + backB;
        })() +
          '<a class="btn" href="#/record">전체 기록 보기</a></div>' +
        '<p class="closing">EFFORT VISIBLE.</p>' +
      '</div>';
    drawGrid($("#grid"), before, sum.attempts);
    if (toTest.length) $("#totest").onclick = function () {
      var dm = Object.create(null); recs.forEach(function (r) { dm[r.wordId] = r.dir; });
      confirmActive(reviewKey(rv.subject, rv.setId), "TEST 복습", function () { startReview(rv.subject, rv.setId, "TEST", toTest, null, dm); });
    };
    if (wrong.length) $("#retry").onclick = function () {
      // 다시 풀기는 원래 세션에서 나왔던 방향 그대로 (지금 세트 화면의 방향 설정과 무관)
      var ids = [], dirMap = Object.create(null);
      wrong.forEach(function (r) { if (ids.indexOf(r.wordId) < 0) ids.push(r.wordId); dirMap[r.wordId] = r.dir; });
      if (rv) { confirmActive(reviewKey(rv.subject, rv.setId), "다시 풀기", function () { startReview(rv.subject, rv.setId, sum.mode, ids, sum.id, dirMap); }); return; }
      var set = SETS[sum.setId]; if (!set) return;
      var cur = state.active[set.id];
      if (cur) {
        ask({
          lines: ["이 세트에 풀다 만 " + josa(cur.mode, "이", "가") + " 있습니다.", "그만두고 다시 풀기를 시작할까요?"],
          note: progressOf(cur).note,
          confirm: "시작",
          onConfirm: function () { delete state.active[set.id]; persist(); startSession(set, sum.mode, ids, sum.id, dirMap); }
        });
        return;
      }
      startSession(set, sum.mode, ids, sum.id, dirMap);
    };
  }

  function drawGrid(canvas, oldN, newN) {
    var total = oldN + newN; if (!total) { canvas.style.display = "none"; return; }
    var dpr = window.devicePixelRatio || 1, W = canvas.clientWidth || 600;
    var cell = total > 5000 ? 3 : total > 1000 ? 4 : 6, gap = total > 5000 ? 1 : 2, step = cell + gap;
    var cols = Math.max(1, Math.floor((W + gap) / step)), rows = Math.ceil(total / cols);
    canvas.width = W * dpr; canvas.height = rows * step * dpr; canvas.style.height = rows * step + "px";
    var ctx = canvas.getContext("2d"); ctx.scale(dpr, dpr);
    for (var i = 0; i < total; i++) {
      ctx.fillStyle = i < oldN ? "#3a3a3a" : "#ffffff";
      ctx.fillRect((i % cols) * step, Math.floor(i / cols) * step, cell, cell);
    }
  }

  /* ── REVIEW view ─────────────────────────────────────── */
  function viewReview(subject, setId) {
    if (!SUBJECT[subject] || (setId && (!SETS[setId] || SETS[setId].subject !== subject))) { viewNotFound("없는 복습 주소입니다."); return; }
    var ri = reviewInfo(subject, setId), key = reviewKey(subject, setId), act = state.active[key], noun = subject === "HNJ" ? "한자" : "단어";
    // 오늘 목표가 남았으면 그만큼(최대 REVIEW_MAX), 목표를 채웠으면 원할 때만 "더 하기"
    var more = !ri.left && ri.due.length > 0;
    var n = Math.min(ri.left || ri.due.length, REVIEW_MAX), isH = subject === "HNJ";
    var ids = ri.due.slice(0, n).map(function (x) { return x.id; });
    var maxBox = Math.max.apply(null, ri.boxes.concat([1]));
    var BOX_LABEL = ["바로", "1일", "3일", "7일", "14일", "30일"];

    app.innerHTML =
      '<div class="wrap has-startbar">' +
        '<p class="eyebrow"><a href="#/problems/' + subject.toLowerCase() + '">' + SUBJECT[subject].name + '</a>' + (setId ? ' / <a href="#/set/' + setId + '">' + setId + '</a>' : '') + '</p>' +
        '<h1 class="h1">REVIEW' + info("REVIEW") + '</h1>' +
        '<div class="rv-hero">' +
          (setId
            ? '<div class="big-num">' + ri.due.length + '</div><div class="sub">이 세트에서 지금 복습할 ' + noun + '</div>'
            : '<div class="big-num">' + (ri.left ? ri.left : ri.done ? '끝' : 0) + '</div>' +
              '<div class="sub">' + (ri.left ? '오늘 복습 ' + ri.done + ' / ' + ri.goal + ' 완료' : ri.done ? '오늘 복습 ' + ri.done + '개를 모두 끝냈습니다.' : '오늘 복습할 ' + noun) + '</div>' +
              (ri.goal ? '<div class="segs rv-segs">' + todaySegs(ri) + '</div>' : '') +
              (ri.recalled ? '<div class="sub rv-extra rv-rc">RECALL로 떠올려 본 ' + ri.recalled + '개는 TEST로 확인해야 상자가 올라갑니다.</div>' : '') +
              (ri.extra > 0 ? '<div class="sub rv-extra">' + (ri.left ? '나머지 ' + ri.extra + '개는 내일부터 약한 ' + noun + '부터 나옵니다.' : '밀린 ' + ri.extra + '개는 내일 약한 ' + noun + '부터 나옵니다.<br>더 풀고 싶으면 아래에서 계속할 수 있습니다.') + '</div>' : '')) +
        '</div>' +
        '<div class="kv">' +
          '<div><div class="k">TOMORROW</div><div class="v">' + ri.tomorrow + '</div><div class="stat-note">내일 복습할 ' + noun + '</div></div>' +
          '<div><div class="k">7 DAYS</div><div class="v">' + ri.week + '</div><div class="stat-note">7일 안에 복습할 ' + noun + '</div></div>' +
          '<div><div class="k">IN REVIEW</div><div class="v">' + ri.seen + '</div><div class="stat-note">복습 중인 전체 ' + noun + '</div></div>' +
        '</div>' +
        (act ? '<div class="resume"><div><div class="eyebrow" style="margin:0">IN PROGRESS · ' + esc(act.mode) + '</div><div>' + esc(progressOf(act).text) + '</div></div>' +
          '<div class="btn-row"><button class="btn" id="discard">버리기</button><button class="btn solid" id="resume">이어 풀기</button></div></div>' : '') +
        '<section class="rec-sec">' +
          secTitle("BOXES · 다음 복습까지의 간격", "BOXES") +
          '<div class="boxes">' + ri.boxes.map(function (c, i) {
            return '<div class="bx"><div class="bar"><i style="height:' + Math.round(c / maxBox * 100) + '%"></i></div><div class="n">' + c + '</div><div class="l">' + BOX_LABEL[i] + '</div></div>';
          }).join("") + '</div>' +
          '<ul class="rv-rules">' +
            '<li>TEST에서 맞히면 오른쪽으로 한 칸 갑니다.</li>' +
            '<li>틀리면 왼쪽으로 두 칸 가고(1일 칸 아래로는 가지 않음), 내일 다시 나옵니다. 맨 왼쪽 바로 칸에서 틀리면 바로 다시 나옵니다.</li>' +
            '<li>RECALL은 맞혀도 움직이지 않습니다. TEST로 확인하세요.</li>' +
            '<li>건너뛰면 상자는 그대로이고, 오늘 목록 맨 뒤로 갑니다. 건너뛴 ' + noun + '도 복습에 들어갑니다.</li>' +
            '<li>복습일 전에 맞히면 상자는 그대로입니다.</li>' +
            '<li>하루 목표는 과목마다 TEST ' + REVIEW_DAILY + '개입니다.</li>' +
          '</ul>' +
        '</section>' +
        (ri.due.length ? '<section class="rec-sec">' + secTitle((more ? '더 하기 ' : '이번 복습 ') + n + '개') + '<div class="wordlist rv-words">' +
          ids.map(function (id) { var w = WORDS[id]; return '<button type="button" class="w" data-word="' + esc(id) + '"><span class="term ' + (isH ? "hanja" : "en") + '"' + langEn(!isH) + '>' + esc(w.term) + '</span><span class="mean">' + esc(w.meaning) + '</span><span class="sr">, 풀이 이력</span></button>'; }).join("") + '</div></section>'
          : '<div class="empty">' + (ri.seen ? '지금은 복습할 ' + noun + '가 없습니다.<br>' + (ri.later ? '오늘 늦게 ' + ri.later + '개가 더 나옵니다.' : ri.tomorrow ? '내일 ' + ri.tomorrow + '개가 돌아옵니다.' : '') : '아직 푼 ' + noun + '가 없습니다.<br>세트를 먼저 풀면 여기에 복습할 ' + noun + '가 쌓입니다.') + '</div>') +
        '<div class="opts" style="margin-top:24px"><div class="row"><span class="lbl">DIRECTION' + info(subject === "HNJ" ? "DIRECTION_H" : "DIRECTION") + '</span>' +
          [["F", isH ? "한자 → 훈음" : "영어 → 뜻"], ["R", isH ? "훈음 → 한자" : "뜻 → 영어"], ["mix", "혼합"]].map(function (d) { return '<button class="chip' + (dirOf(subject) === d[0] ? ' on' : '') + '" data-dir="' + d[0] + '">' + d[1] + '</button>'; }).join("") + '</div></div>' +
        '<div class="modes rv-modes">' +
          '<div class="mcell mode-start"><button class="mode" data-rmode="RECALL"' + (n ? '' : ' disabled') + '><div class="t">RECALL</div><div class="d">떠올리고 스스로 채점</div></button>' + info("RECALL", "corner") + '</div>' +
          '<div class="mcell mode-start"><button class="mode" data-rmode="TEST"' + (n ? '' : ' disabled') + '><div class="t">TEST</div><div class="d">보기 4개 · 다 풀고 채점</div></button>' + info("TEST", "corner") + '</div>' +
        '</div>' +
        '<div class="startbar" role="group" aria-label="복습 시작">' +
          '<div class="sbcell"><button class="sb" data-rmode="RECALL"' + (n ? '' : ' disabled') + '><b>RECALL ' + (more ? '더 하기' : '복습') + '</b><span>' + (n ? n + '개' : '복습할 ' + noun + ' 없음') + '</span></button>' + info("RECALL", "corner") + '</div>' +
          '<div class="sbcell"><button class="sb solid" data-rmode="TEST"' + (n ? '' : ' disabled') + '><b>TEST ' + (more ? '더 하기' : '복습') + '</b><span>' + (n ? n + '개' : '복습할 ' + noun + ' 없음') + '</span></button>' + info("TEST", "corner on-solid") + '</div>' +
        '</div>' +
      '</div>';

    app.querySelectorAll("[data-dir]").forEach(function (b) { b.onclick = function () {
      setDir(subject, b.dataset.dir);
      app.querySelectorAll("[data-dir]").forEach(function (x) { x.classList.toggle("on", x === b); }); markPressed();
    }; });
    app.querySelectorAll(".rv-words [data-word]").forEach(function (b) { b.onclick = function () { openWordSheet(b.dataset.word); }; });
    app.querySelectorAll("[data-rmode]").forEach(function (b) {
      b.onclick = function () { var m = b.dataset.rmode; confirmActive(key, m + " 복습", function () { startReview(subject, setId, m, ids); }); };
    });
    if (act) {
      $("#resume").onclick = function () { resumeSession(key, function () { viewReview(subject, setId); }); };
      $("#discard").onclick = function () { askDiscard(act, function () { delete state.active[key]; persist(); viewReview(subject, setId); }); };
    }
  }

  /* ── AUTH (Supabase) ─────────────────────────────────────
   * 로그인은 선택. 로그인하지 않아도 모든 기능은 기기 저장으로 그대로 동작한다.
   * 순서: 나이 확인 → (만 14세 이상) 약관 동의 → 구글/카카오 로그인
   *       (만 14세 미만) 보호자 동의 절차 — 준비 중, 그동안 로그인 없이 이용
   * 동의 기록은 사용자 메타데이터(age_14plus, terms_agreed_at)에 남긴다. */
  var CFG = window.PA_CONFIG || {};
  var sb = null, authUser = null, authReady = false;
  var TERMS_VERSION = "2026-12-24";   // 이용약관·개인정보처리방침 시행일. 정책을 고치면 함께 바꾼다
  try {
    if (window.supabase && CFG.supabaseUrl && CFG.supabaseKey) {
      sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseKey, {
        auth: { flowType: "pkce", persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
      });
    }
  } catch (e) { sb = null; }

  function navAuth() {
    var a = $("#nav-auth"), r = $("#nav-reg"); if (!a) return;
    if (authUser) { a.textContent = "ACCOUNT"; a.href = "#/account"; a.dataset.nav = "account"; if (r) r.hidden = true; }
    else { a.textContent = "LOGIN"; a.href = "#/login"; a.dataset.nav = "login"; if (r) r.hidden = false; }
    var h = location.hash.replace(/^#\/?/, "").split("/")[0];
    markNav(h);
  }
  // 테스트 기간: 나이 확인·약관 동의 절차를 끈다 (CFG.requireConsent = true로 다시 켬)
  var REQUIRE_CONSENT = CFG.requireConsent === true;
  function consentOk(u) {
    if (!REQUIRE_CONSENT) return true; var m = (u && u.user_metadata) || {}; return m.age_14plus === true && !!m.terms_agreed_at; }
  function cleanAuthUrl() {   // 로그인 후 주소에 남은 ?code= 등을 지운다
    if (/[?&](code|error)=/.test(location.search)) history.replaceState(null, "", location.pathname + (location.hash || "#/"));
  }
  // 만 14세 확인·약관 동의를 계정(사용자 메타데이터)에 적는다. 돌려주는 값 = 적었는지
  function saveConsent(at) {
    return sb.auth.updateUser({ data: { age_14plus: true, terms_agreed_at: at, terms_version: TERMS_VERSION } }).then(function (r) {
      if (r.data && r.data.user && authUser && authUser.id === r.data.user.id) authUser = r.data.user;
      return !r.error;
    }, function () { return false; });
  }
  // enteredId: 로그인한 뒤 할 일을 이미 한 계정 · consentSaving: 가입 화면에서 받은 동의를 계정에 적는 중(이미 받았으니 다시 묻지 않는다)
  var enteredId = null, consentSaving = false;
  function needConsent() { return !!authUser && !consentOk(authUser) && !consentSaving; }
  function signedOut() { authUser = null; enteredId = null; navAuth(); }
  /* 이 기기에서 로그아웃. 로그인 정보를 지우면 바로 오는 SIGNED_OUT 알림에서 이어 가고, 서버에 알리는 요청은 기다리지 않는다.
   * 다음 화면은 부른 쪽이 정한다(LOGIN 화면이 스치지 않게). leaving: 로그아웃하는 중이면 이어 갈 함수 */
  var leaving = null;
  function signOutHere() {
    return new Promise(function (res) {
      leaving = res; sb.auth.signOut({ scope: "local" }).catch(function () {}).then(res);
    }).then(function () { leaving = null; signedOut(); });
  }
  /* 로그인한 뒤 할 일: 동의 확인 → 동기화 → 화면 이동. 로그인 한 번에 알림이 여러 번 와도 한 번만 한다.
   * 로그인 정보가 만료된 뒤(1시간) 다시 열면 SIGNED_IN 대신 TOKEN_REFRESHED가 오므로, 알림 이름이 아니라 enteredId로 가린다. */
  function onSignedIn(u) {
    if (authUser && authUser.id === u.id && enteredId === u.id) return;
    enteredId = u.id; authUser = u; navAuth(); cleanAuthUrl();
    // 가입 화면에서 방금(10분 안) 나이 확인·약관 동의를 하고 구글로 넘어온 경우에만 그 동의를 계정에 적는다. 한 번 쓰면 지운다.
    var pending = null; try { pending = JSON.parse(sessionStorage.getItem("pa.pendingConsent") || "null"); sessionStorage.removeItem("pa.pendingConsent"); } catch (e) {}
    var fresh = pending && typeof pending.at === "string" && Date.now() - Date.parse(pending.at) < 600000 && Date.now() >= Date.parse(pending.at);
    if (!consentOk(u) && fresh && pending.age14 === true && pending.terms === true) {
      consentSaving = true;
      saveConsent(pending.at).then(function () { consentSaving = false; afterLogin(); });
      return;
    }
    afterLogin();
  }
  function afterLogin() {
    if (consentOk(authUser)) setTimeout(function () { claimThenSync(); }, 300);   // 동의 확인이 끝난 계정만 동기화
    var back = null; try { back = sessionStorage.getItem("pa.afterLogin"); sessionStorage.removeItem("pa.afterLogin"); } catch (e) {}
    if (!consentOk(authUser)) { go("#/login/consent", true); return; }   // 동의 기록 없이 들어온 경우
    var msg = "로그인했습니다."; try { msg = sessionStorage.getItem("pa.authMsg") || msg; sessionStorage.removeItem("pa.authMsg"); } catch (e) {}
    if (back && /^#\/[a-z\/]{0,30}$/.test(back)) { go(back, true); toast(msg); }
    else if (/^#\/(login|register)/.test(location.hash)) go("#/account", true);
    else route();
  }
  var whenReady = initStorage().then(function () { storageReady = true; });
  // 첫 화면은 로그인 상태를 확인한 뒤 그린다 (로그인 전 기록이 잠깐 보였다 바뀌지 않도록)
  var authInitDone, authInit = new Promise(function (res) { authInitDone = res;
    // 로그인해 둔 기기에서 인터넷이 느리면 더 기다린다: 로그인 전 화면을 먼저 그리면 풀던 화면에서 밀려나고 기록이 비어 보인다
    var kept = false; try { kept = Object.keys(localStorage).some(function (k) { return /^sb-.+-auth-token$/.test(k); }); } catch (e) {}
    setTimeout(res, kept ? 8000 : 1500);
  });
  if (sb) {
    sb.auth.onAuthStateChange(function (event, session) { if (event === "SIGNED_OUT" && leaving) { leaving(); return; } whenReady.then(function () {
      var u = session ? session.user : null;
      if (event === "SIGNED_OUT") {   // 세션 만료·다른 탭 로그아웃 등: 서버에 올라간 이 계정 기록은 이 기기에서 지운다
        var was = authUser ? authUser.id : null; signedOut();
        (was ? forgetAccountHere(was) : Promise.resolve()).then(route); return;
      }
      if (!u) return;
      if (enteredId !== u.id) { setTimeout(function () { onSignedIn(u); }, 0); return; }
      authUser = u; navAuth();
      if (/^#\/login\/consent/.test(location.hash) && consentOk(u)) route();   // 다른 탭에서 동의를 마쳤으면 넘어간다
    }); });
    sb.auth.getSession().then(function (r) { return whenReady.then(function () { return r; }); }).then(function (r) {
      authReady = true;
      var u = r.data && r.data.session ? r.data.session.user : null;
      var first = u && enteredId !== u.id;
      if (first) onSignedIn(u); else navAuth();
      authInitDone();
      if (!first && routeN && /^#\/account/.test(location.hash)) route();   // 로그인 상태를 기다리던 계정 화면
    }).catch(function () { authReady = true; authInitDone(); route(); });
  } else { authReady = true; authInitDone(); }

  /* 앱 안의 브라우저(카카오톡, 인스타그램 등)에서는 구글이 로그인을 막는다. 기록도 그 앱 안에 따로 쌓이므로 보통 브라우저로 열도록 알린다. */
  var UA = navigator.userAgent || "";
  var INAPP = /KAKAOTALK/i.test(UA) ? "카카오톡" : /Instagram/i.test(UA) ? "인스타그램" : /FBAN|FBAV|FB_IAB/i.test(UA) ? "페이스북" : /NAVER\(inapp/i.test(UA) ? "네이버 앱" : /DaumApps/i.test(UA) ? "다음 앱" : /\bLine\//i.test(UA) ? "라인" : /Barcelona/.test(UA) ? "스레드" : /musical_ly|BytedanceWebview|TikTok|trill_/i.test(UA) ? "틱톡" :
    /; wv\)/.test(UA) || (/iPhone|iPad|iPod/.test(UA) && !/Safari\//.test(UA) && navigator.standalone !== true) ? "이 앱" : null;
  function inappNote() {
    return !INAPP ? '' : '<div class="notice" id="inapp">' + INAPP + ' 안에서는 구글 로그인이 막힐 수 있습니다.<br>크롬이나 사파리에서 mjtheking.site를 열어 로그인해 주세요.' +
      '<div class="btn-row" style="margin-top:12px"><button class="btn" id="open-out" type="button">' + (INAPP === "카카오톡" ? '다른 브라우저로 열기' : '주소 복사') + '</button></div></div>';
  }
  // 아이폰 홈 화면에서 앱처럼 연 경우: 사파리와 저장 공간이 달라 기록이 비어 보일 수 있다
  var IOS_APP = navigator.standalone === true;
  function iosAppNote() {
    return !IOS_APP || authUser ? '' : '<div class="notice" id="ios-app">홈 화면에서 연 앱의 기록은 사파리와 따로 저장될 수 있습니다.<br>두 곳에서 모두 로그인하면 기록이 이어집니다.</div>';
  }
  function bindInapp() {
    var b = $("#open-out"); if (!b) return;
    b.onclick = function () {
      var url = location.origin + "/#/login";
      if (INAPP === "카카오톡") { location.href = "kakaotalk://web/openExternal?url=" + encodeURIComponent(url); return; }
      var ok = function () { toast("주소를 복사했습니다.\n크롬이나 사파리에 붙여 넣으세요."); }, no = function () { toast("크롬이나 사파리에서 mjtheking.site를 열어 주세요."); };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(ok, no); else no();
    };
  }

  function signIn(provider) {
    if (!sb) { toast("로그인 서비스에 연결할 수 없습니다.\n잠시 뒤 다시 시도해 주세요."); return; }
    try { sessionStorage.setItem("pa.afterLogin", "#/account"); } catch (e) {}
    sb.auth.signInWithOAuth({ provider: provider, options: { redirectTo: location.origin + location.pathname } })
      .then(function (r) { if (r.error) toast("로그인을 시작하지 못했습니다.\n" + r.error.message); });
  }

  /* 구글 로그인: Google 자체 버튼(GIS)으로 ID 토큰을 받아 Supabase에 넘긴다.
   * 이렇게 하면 구글 계정 선택 화면에 supabase.co 주소 대신 우리 사이트(mjtheking.site)가 나온다.
   * GIS를 못 불러오면 기존 리디렉트 방식 버튼으로 대신한다. */
  var gisLoad = null;
  function loadGIS() {
    if (window.google && google.accounts && google.accounts.id) return Promise.resolve(true);
    if (gisLoad) return gisLoad;
    gisLoad = new Promise(function (res) {
      var sc = document.createElement("script"); sc.src = "https://accounts.google.com/gsi/client?hl=ko"; sc.async = true;
      var t = setTimeout(function () { res(false); }, 5000);
      sc.onload = function () { clearTimeout(t); res(!!(window.google && google.accounts && google.accounts.id)); };
      sc.onerror = function () { clearTimeout(t); gisLoad = null; res(false); };
      document.head.appendChild(sc);
    });
    return gisLoad;
  }
  function sha256hex(str) {
    return crypto.subtle.digest("SHA-256", new TextEncoder().encode(str)).then(function (buf) {
      return Array.from(new Uint8Array(buf)).map(function (b) { return b.toString(16).padStart(2, "0"); }).join("");
    });
  }
  function mountGoogle(el, withConsent) {
    if (!el || !sb) return;
    var fallback = function () {
      el.innerHTML = '<button class="btn login-btn" type="button">구글로 계속하기</button>';
      el.firstChild.onclick = function () {
        if (withConsent) try { sessionStorage.setItem("pa.pendingConsent", JSON.stringify({ age14: true, terms: true, at: new Date().toISOString() })); } catch (e) {}
        signIn("google");
      };
    };
    if (!CFG.googleClientId || !(window.crypto && crypto.subtle)) return fallback();
    el.innerHTML = '<div class="gsi-wait sub">구글 로그인 준비 중…</div>';
    // 어떤 경우에도 "준비 중"에서 멈추지 않게: 6초 안에 구글 버튼이 안 뜨면(차단·오류·느린 연결) 대체 버튼을 보여 준다.
    // 대체 버튼은 Supabase를 거치는 구글 로그인(주소창에 supabase.co가 잠깐 보임)이다.
    var settled = false;
    var guard = setTimeout(function () { if (!settled && el.isConnected) { settled = true; fallback(); } }, 6000);
    function useFallback() { if (settled || !el.isConnected) return; settled = true; clearTimeout(guard); fallback(); }
    var raw = Array.from(crypto.getRandomValues(new Uint8Array(32))).map(function (b) { return b.toString(16).padStart(2, "0"); }).join("");
    Promise.all([loadGIS(), sha256hex(raw)]).catch(function () { return [false]; }).then(function (r) {
      if (settled) return;
      if (!r[0] || !el.isConnected) return useFallback();
      google.accounts.id.initialize({
        client_id: CFG.googleClientId, nonce: r[1], ux_mode: "popup", auto_select: false, itp_support: true,
        callback: function (resp) {
          if (withConsent) try { sessionStorage.setItem("pa.pendingConsent", JSON.stringify({ age14: true, terms: true, at: new Date().toISOString() })); } catch (e) {}
          sb.auth.signInWithIdToken({ provider: "google", token: resp.credential, nonce: raw }).then(function (x) {
            if (x.error) { try { sessionStorage.removeItem("pa.pendingConsent"); } catch (e) {} toast("구글 로그인에 실패했습니다.\n" + x.error.message); return; }
            try { sessionStorage.setItem("pa.afterLogin", "#/account"); } catch (e) {}
            onSignedIn(x.data.user);
          });
        }
      });
      settled = true; clearTimeout(guard);
      el.innerHTML = "";
      try {
        google.accounts.id.renderButton(el, { theme: "filled_black", size: "large", shape: "rectangular", text: "continue_with", locale: "ko", logo_alignment: "center", width: Math.min(400, Math.max(200, el.clientWidth || 320)) });
      } catch (e) { settled = false; return useFallback(); }
      // 브라우저가 구글 버튼(iframe)을 막아 빈칸이 되면, 3초 뒤 아래에 대체 버튼을 붙인다 (예: Brave 실드)
      setTimeout(function () {
        if (!el.isConnected) return;
        var fr = el.querySelector("iframe"), ok = fr && fr.getBoundingClientRect().height > 10;
        if (!ok && !el.querySelector(".gsi-alt")) {
          var d = document.createElement("div"); d.className = "gsi-alt";
          d.innerHTML = '<p class="sub">구글 버튼이 보이지 않으면</p><button class="btn login-btn" type="button">구글로 계속하기</button>';
          d.querySelector("button").onclick = function () {
            if (withConsent) try { sessionStorage.setItem("pa.pendingConsent", JSON.stringify({ age14: true, terms: true, at: new Date().toISOString() })); } catch (e) {}
            signIn("google");
          };
          el.appendChild(d);
        }
      }, 3000);
    });
  }

  var loginState = { email: "" };
  var AUTH_ERR = {
    "Invalid login credentials": "이메일 또는 비밀번호가 맞지 않습니다.",
    "User already registered": "이미 가입된 이메일입니다.\n로그인 화면에서 로그인해 주세요.",
    "Email not confirmed": "이메일 인증이 끝나지 않은 계정입니다.",
    "Password should be at least 6 characters.": "비밀번호는 8자 이상이어야 합니다.",
    "Unable to validate email address: invalid format": "이메일 주소 형식이 맞지 않습니다.",
    "Email rate limit exceeded": "잠시 후 다시 시도해 주세요."
  };
  function authErr(e) { var m = (e && e.message) || ""; return AUTH_ERR[m] || ("처리하지 못했습니다.\n" + m); }
  function authHead(title, sub) {
    return '<div class="wrap narrow"><p class="eyebrow">ACCOUNT</p><h1 class="h1">' + title + '</h1>' +
      '<p class="sub" style="margin-top:12px">' + sub + '</p>' +
      inappNote() + iosAppNote() + (sb ? '' : '<div class="notice">로그인 서비스를 불러오지 못했습니다.<br>인터넷 연결을 확인한 뒤 새로고침해 주세요.</div>');
  }
  function consentData() {
    return REQUIRE_CONSENT ? { age_14plus: true, terms_agreed_at: new Date().toISOString(), terms_version: TERMS_VERSION } : {};
  }

  /* LOGIN */
  function viewLogin(step) {
    if (step === "consent") return viewConsent();
    if (authUser && consentOk(authUser)) { go("#/account", true); return; }
    var L = loginState, P = CFG.providers || {};
    app.innerHTML = authHead("LOGIN", "로그인하지 않아도 문제 풀이와 기록은 모두 쓸 수 있습니다.<br>로그인하면 기록이 계정에 저장되고, 다른 기기에서도 이어서 볼 수 있습니다.") +
      '<section class="rec-sec">' + (P.email ? '<form id="f-login" class="auth-form" novalidate>' +
        '<label class="fld"><span>이메일</span><input type="email" id="l-email" autocomplete="email" inputmode="email" maxlength="254" value="' + esc(L.email) + '" required></label>' +
        '<label class="fld"><span>비밀번호</span><input type="password" id="l-pw" autocomplete="current-password" maxlength="72" required></label>' +
        '<p class="form-err" id="l-err" role="alert"></p>' +
        '<button class="btn solid login-btn" type="submit"' + (sb ? '' : ' disabled') + '>로그인</button>' +
      '</form>' : '') +
      (P.google ? (P.email ? '<div class="or">또는</div>' : '') + '<div class="gsi-box" id="gsi-login"></div>' : '') +
      '</section>' +
      '<p class="switch">처음인가요? <a href="#/register">가입하기</a></p>' +
      (P.email ? '<p class="sub">비밀번호를 잊었다면 지금은 운영자에게 문의해 주세요.</p>' : '<p class="sub">계정은 구글 계정으로만 만들고 로그인합니다.' + (REQUIRE_CONSENT ? '<br>처음이라면 로그인한 뒤 만 14세 확인과 약관 동의를 먼저 받습니다.' : '') + '</p>') + '</div>';
    bindInapp(); mountGoogle($("#gsi-login"), false);   // 로그인 화면에서는 동의를 받지 않았으므로 기록하지 않는다. 새 계정이면 동의 화면으로 간다.
    var fl = $("#f-login");
    if (fl) fl.onsubmit = function (e) {
      e.preventDefault();
      var em = $("#l-email").value.trim(), pw = $("#l-pw").value, err = $("#l-err"), btn = fl.querySelector("button[type=submit]");
      L.email = em;
      if (!em || !pw) { err.textContent = "이메일과 비밀번호를 입력해 주세요."; return; }
      // 비밀번호 맞히기 시도 늦추기: 연속 5번 틀리면 30초, 그 뒤로는 틀릴 때마다 2배(최대 10분). 서버에도 횟수 제한이 따로 있다.
      var wait = loginGuard.until - Date.now();
      if (wait > 0) { err.textContent = Math.ceil(wait / 1000) + "초 뒤에 다시 시도해 주세요."; return; }
      btn.disabled = true; err.textContent = "";
      sb.auth.signInWithPassword({ email: em, password: pw }).then(function (r) {
        btn.disabled = false;
        if (r.error) {
          loginGuard.fails++;
          if (loginGuard.fails >= 5) loginGuard.until = Date.now() + Math.min(600000, 30000 * Math.pow(2, loginGuard.fails - 5));
          save("loginGuard", loginGuard);
          err.textContent = authErr(r.error); return;
        }
        loginGuard = { fails: 0, until: 0 }; save("loginGuard", loginGuard);
        try { sessionStorage.setItem("pa.afterLogin", "#/account"); } catch (x) {}
        onSignedIn(r.data.user);
      });
    };
  }

  var loginGuard = (function () { var g = load("loginGuard", null); return g && typeof g.fails === "number" && typeof g.until === "number" ? g : { fails: 0, until: 0 }; })();

  /* REGISTER */
  var regState = { age: null, terms: false };
  function viewRegister() {
    if (authUser && consentOk(authUser)) { go("#/account", true); return; }
    var L = loginState, R = regState, P = CFG.providers || {};
    var html = authHead("REGISTER", P.email ? "이메일로 계정을 만들거나 구글 계정으로 바로 시작할 수 있습니다." : "구글 계정으로 시작합니다.<br>비밀번호를 따로 만들지 않습니다.");
    var ready = true;
    if (REQUIRE_CONSENT) {   // 정식 공개 때 다시 켜는 나이 확인·약관 동의
      html += '<section class="rec-sec">' + secTitle("나이 확인") + '<div class="opts"><div class="row">' +
        '<button class="chip' + (R.age === "14+" ? ' on' : '') + '" data-age="14+">만 14세 이상</button>' +
        '<button class="chip' + (R.age === "u14" ? ' on' : '') + '" data-age="u14">만 14세 미만</button></div></div></section>';
      if (R.age === "u14") { app.innerHTML = html + '<section class="rec-sec"><p>지금은 만 14세 미만의 가입을 받지 않습니다.<br>가입하지 않아도 모든 문제를 풀 수 있고, 기록은 이 기기에 남습니다.</p><a class="btn solid" href="#/problems">로그인 없이 공부하기</a></section></div>'; bindReg(); return; }
      if (R.age !== "14+") { app.innerHTML = html + '</div>'; bindReg(); return; }
      html += '<section class="rec-sec"><label class="check"><input type="checkbox" id="terms"' + (R.terms ? ' checked' : '') + '><span><a href="terms.html" target="_blank" rel="noopener">이용약관</a>과 <a href="privacy.html" target="_blank" rel="noopener">개인정보 수집·이용</a>에 동의합니다. (필수)</span></label></section>';
      ready = R.terms;
    }
    html += '<section class="rec-sec">' + (P.email ? '<form id="f-signup" class="auth-form" novalidate>' +
        '<label class="fld"><span>이메일</span><input type="email" id="s-email" autocomplete="email" inputmode="email" maxlength="254" value="' + esc(L.email) + '" required></label>' +
        '<label class="fld"><span>비밀번호 <small>8자 이상 · 영문자와 숫자</small></span><input type="password" id="s-pw" autocomplete="new-password" minlength="8" maxlength="72" required></label>' +
        '<label class="fld"><span>비밀번호 확인</span><input type="password" id="s-pw2" autocomplete="new-password" maxlength="72" required></label>' +
        '<p class="form-err" id="s-err" role="alert"></p>' +
        '<button class="btn solid login-btn" type="submit"' + (ready && sb ? '' : ' disabled') + '>가입하기</button>' +
      '</form>' : '') +
      (P.google ? (P.email ? '<div class="or">또는</div>' : '') + (ready ? '<div class="gsi-box" id="gsi-signup"></div>' : '<button class="btn login-btn" disabled>구글로 계속하기</button>') : '') +
      '</section>' +
      '<p class="switch">이미 계정이 있나요? <a href="#/login">로그인</a></p>' +
      (REQUIRE_CONSENT ? '' : '<p class="sub">가입하면 <a href="terms.html" target="_blank" rel="noopener">이용약관</a>과 <a href="privacy.html" target="_blank" rel="noopener">개인정보처리방침</a>이 적용됩니다.</p>') +
      '</div>';
    app.innerHTML = html;
    bindReg();
    if (ready) mountGoogle($("#gsi-signup"), REQUIRE_CONSENT);
    var fs = $("#f-signup");
    if (fs) fs.onsubmit = function (e) {
      e.preventDefault();
      var em = $("#s-email").value.trim(), pw = $("#s-pw").value, pw2 = $("#s-pw2").value, err = $("#s-err"), btn = fs.querySelector("button[type=submit]");
      L.email = em;
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) { err.textContent = "이메일 주소 형식이 맞지 않습니다."; return; }
      if (pw.length < 8) { err.textContent = "비밀번호는 8자 이상이어야 합니다."; return; }
      if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) { err.textContent = "비밀번호에 영문자와 숫자를 함께 넣어 주세요."; return; }
      if (pw.toLowerCase().indexOf(em.split("@")[0].toLowerCase()) >= 0 && em.split("@")[0].length >= 4) { err.textContent = "비밀번호에 이메일 아이디를 넣지 마세요."; return; }
      if (pw !== pw2) { err.textContent = "비밀번호 확인이 일치하지 않습니다."; return; }
      btn.disabled = true; err.textContent = "";
      sb.auth.signUp({ email: em, password: pw, options: { data: consentData() } }).then(function (r) {
        btn.disabled = false;
        if (r.error) { err.textContent = authErr(r.error); return; }
        if (!r.data.session) { err.textContent = "가입 요청은 됐지만 이메일 인증 단계가 켜져 있어 로그인되지 않았습니다.\n(운영 설정: Supabase에서 Confirm email을 꺼야 합니다)"; return; }
        try { sessionStorage.setItem("pa.afterLogin", "#/account"); sessionStorage.setItem("pa.authMsg", "가입했습니다."); } catch (x) {}
        onSignedIn(r.data.user);
      });
    };
    function refocus(sel) { var el = $(sel); if (el) el.focus({ preventScroll: true }); }   // 다시 그려도 고른 곳에 머물게
    function bindReg() {
      markPressed(); bindInapp();
      app.querySelectorAll("[data-age]").forEach(function (b) { b.onclick = function () { R.age = b.dataset.age; viewRegister(); refocus('[data-age="' + R.age + '"]'); }; });
      var t = $("#terms"); if (t) t.onchange = function () { var em = $("#s-email"); if (em) L.email = em.value; R.terms = t.checked; viewRegister(); refocus("#terms"); };
    }
  }

  /* 로그인은 했지만 만 14세 확인·약관 동의가 없는 계정(LOGIN으로 처음 들어온 경우). 정하기 전에는 다른 화면으로 갈 수 없으므로(holdForConsent)
   * 동의하지 않는 길도 여기에 둔다: 구글 로그인으로 생긴 계정을 지우고 로그인 전으로 돌아간다. */
  function viewConsent() {
    if (!authUser) { go("#/login", true); return; }
    if (consentOk(authUser)) { go("#/account", true); return; }   // 이미 마친 계정(뒤로 가기 등)
    var old = Date.now() - Date.parse(authUser.created_at) > 3600000;   // 방금 만든 계정이 아니면 서버에 기록이 있을 수 있다
    app.innerHTML = '<div class="wrap narrow"><p class="eyebrow">ACCOUNT</p><h1 class="h1">확인이 필요합니다</h1>' +
      '<p class="sub" style="margin-top:12px">계정을 쓰기 전에 두 가지를 확인해 주세요.</p>' +
      '<section class="rec-sec">' +
        '<label class="check"><input type="checkbox" id="c-age"><span>만 14세 이상입니다.</span></label>' +
        '<label class="check"><input type="checkbox" id="c-terms"><span><a href="terms.html" target="_blank" rel="noopener">이용약관</a>과 <a href="privacy.html" target="_blank" rel="noopener">개인정보 수집·이용</a>에 동의합니다.</span></label>' +
        '<div class="btn-row" style="margin-top:20px"><button class="btn" id="c-no">만 14세 미만입니다</button><button class="btn solid" id="c-ok" disabled>확인</button></div>' +
      '</section>' +
      '<p class="sub" style="margin:20px 0 0">동의하지 않으면 계정을 만들지 않습니다.<br>로그인하지 않아도 모든 문제를 풀 수 있습니다.</p>' +
      '<button class="linklike" id="c-exit" type="button" style="margin-top:4px;padding:0">동의하지 않고 나가기</button></div>';
    var upd = function () { $("#c-ok").disabled = !($("#c-age").checked && $("#c-terms").checked); };
    $("#c-age").onchange = upd; $("#c-terms").onchange = upd;
    $("#c-ok").onclick = function () {
      var b = this; b.disabled = true;
      saveConsent(new Date().toISOString()).then(function (ok) {
        if (!ok) { b.disabled = false; toast("저장하지 못했습니다.\n다시 시도해 주세요."); return; }
        if (/^#\/login\/consent/.test(location.hash)) go("#/account", true);
        toast("로그인했습니다."); setTimeout(claimThenSync, 300);
      });
    };
    function leave(why, after) {
      ask({ lines: [old ? "계정을 지우고 나갈까요?" : "계정을 만들지 않고 나갈까요?"],
        note: why + "구글 로그인으로 생긴 계정은 바로 지웁니다.\n" + (old ? "이 계정에 저장된 기록이 있으면 함께 지워집니다.\n" : "") + "로그인하지 않아도 모든 문제를 풀 수 있습니다.",
        confirm: "나가기", danger: old,
        onConfirm: function () {
          if (!authUser) return;
          app.querySelectorAll("button, input").forEach(function (x) { x.disabled = true; });
          keepUnsent(authUser.id); deleteMyAccount(false).then(after);
        } });
    }
    $("#c-no").onclick = function () { leave("만 14세 미만은 아직 가입할 수 없습니다.\n", function () { regState.age = "u14"; go("#/register", true); }); };
    $("#c-exit").onclick = function () { leave("", function (ok) { if (ok) toast("계정을 남기지 않고 나왔습니다."); go("#/", true); }); };
  }
  // 동의하기 전에 이 계정으로 푼 기록은 서버에 올라간 적이 없다. 계정을 지워도 푼 것은 이 기기의 로그인 전 기록으로 남긴다
  function keepUnsent(id) {
    [["records", state.records], ["sessions", state.sessions]].forEach(function (k) {
      k[1].forEach(function (x) { if (x.uid === id && !x._s) { delete x.uid; markDirty(k[0], x); } });
    });
    var a = state.activeAll[id] || {}, g = state.activeAll.guest || (state.activeAll.guest = {});
    Object.keys(a).forEach(function (k) { if (!g[k]) g[k] = a[k]; delete a[k]; });
    ownVer++; persist();
  }

  function viewAccount() {
    if (!authReady || consentSaving) { app.innerHTML = '<div class="wrap narrow"><p class="sub">불러오는 중…</p></div>'; return; }
    if (!authUser) { go("#/login", true); return; }
    if (!consentOk(authUser)) { go("#/login/consent", true); return; }
    var u = authUser, m = u.user_metadata || {}, prov = (u.app_metadata && u.app_metadata.provider) || "";
    app.innerHTML = '<div class="wrap narrow"><p class="eyebrow">ACCOUNT</p><h1 class="h1">계정</h1>' +
      '<div class="kv acc-kv">' +
        '<div><div class="k">LOGIN</div><div class="v sm">' + esc(prov === "google" ? "구글" : prov === "kakao" ? "카카오" : prov === "email" ? "이메일" : prov || "—") + '</div></div>' +
        '<div><div class="k">SINCE</div><div class="v sm">' + esc(new Date(u.created_at).toLocaleDateString("ko-KR")) + '</div></div>' +
      '</div>' +
      '<p style="margin:0">' + esc(m.full_name || m.name || "") + '</p>' +
      '<p class="sub" style="margin:4px 0 0">' + esc(u.email || "이메일 없음") + '</p>' +
      '<section class="rec-sec">' + secTitle("SYNC · 기록 동기화", "SYNC") + '<div id="sync-box"></div></section>' +
      '<section class="rec-sec"><div class="btn-row"><button class="btn" id="logout">로그아웃</button></div>' +
        '<p class="sub" style="margin:12px 0 0">로그아웃하면 이 기기에서는 이 계정의 기록이 지워집니다. 기록은 서버에 있어서 다시 로그인하면 돌아옵니다.</p></section>' +
      '<section class="rec-sec">' + secTitle("회원 탈퇴") + '<p class="sub" style="margin:0 0 12px">계정과 서버에 저장된 학습 기록을 모두 지웁니다. 되돌릴 수 없습니다.</p>' +
        '<div class="btn-row"><button class="btn danger" id="delete-account">회원 탈퇴</button></div></section>' +
      '<p class="sub"><a href="privacy.html">개인정보처리방침</a> · <a href="terms.html">이용약관</a></p>' +
      '</div>';
    drawSyncBox();
    $("#delete-account").onclick = function () {
      ask({ lines: ["회원 탈퇴할까요?"], note: "계정과 서버에 저장된 학습 기록이 모두 지워집니다.\n이 기기에 있는 이 계정 기록도 지웁니다.\n되돌릴 수 없습니다.", confirm: "탈퇴", danger: true,
        onConfirm: function () {
          setTimeout(function () {
            ask({ lines: ["정말 탈퇴할까요?"], note: "탈퇴하면 기록을 되살릴 수 없습니다.", confirm: "탈퇴하기", danger: true,
              onConfirm: function () {
                var b = $("#delete-account"); if (b) { b.disabled = true; b.textContent = "탈퇴하는 중…"; }
                deleteMyAccount(true).then(function (ok) { if (!ok && b) { b.disabled = false; b.textContent = "회원 탈퇴"; } });
              } });
          }, 0);
        } });
    };
    $("#logout").onclick = function () {
      ask({ lines: ["로그아웃할까요?"], note: "함께 쓰는 기기에서 다른 사람이 보지 못하도록\n이 기기에서는 이 계정의 기록을 지웁니다.\n기록은 서버에 있어서 다시 로그인하면 돌아옵니다.", confirm: "로그아웃",
        onConfirm: function () {
          var id = authUser.id, b = $("#logout");
          if (b) { b.disabled = true; b.textContent = "로그아웃하는 중…"; }   // 인터넷이 느리거나 끊겨 있으면 몇 초 걸린다
          // 돌고 있는 동기화가 있으면 끝난 뒤에, 풀고 있던 TEST의 답까지 모두 올리고 지운다
          (syncRun || Promise.resolve()).then(function () { return syncNow(true); }).then(function () { return sync.gone === id ? null : forgetAccountHere(id); }).then(function (left) {
            if (left === null) return accountGone(id);
            // local: 이 기기만 로그아웃한다(다른 기기의 로그인은 그대로). 인터넷이 끊겨 있어도 이 기기의 로그인 정보는 지워진다
            return signOutHere().then(function () {
              toast(left ? "로그아웃했습니다.\n아직 서버에 못 보낸 기록 " + fmt(left) + "개는 이 기기에 남겨 두었습니다.\n다시 로그인하면 올라갑니다." : "로그아웃했습니다.");
              go("#/", true);
            });
          });
        } });
    };
  }

  /* 로그아웃할 때: 서버에 올라간 이 계정 기록만 이 기기에서 지운다. 못 보낸 기록과 진행 중 세션은 남긴다.
   * 다음 로그인 때 처음부터 다시 받도록 이 계정의 동기화 표시도 지운다. 돌려주는 값 = 남긴(못 보낸) 기록 수 */
  function forgetAccountHere(id) {
    function gone(x) { return x.uid === id && x._s === 1; }
    var goneR = state.records.filter(gone).map(function (x) { return x.id; });
    var goneS = state.sessions.filter(gone).map(function (x) { return x.id; });
    state.records = state.records.filter(function (x) { return !gone(x); });
    state.sessions = state.sessions.filter(function (x) { return !gone(x); });
    dirty.records = dirty.records.filter(function (x) { return !gone(x); });
    dirty.sessions = dirty.sessions.filter(function (x) { return !gone(x); });
    var all = load("sync", {}); delete all[id]; save("sync", all);
    ownVer++;
    var left = state.records.filter(function (x) { return x.uid === id; }).length;
    return flushIdb().then(function () { return Promise.all([idbDel("records", goneR), idbDel("sessions", goneS)]); })
      .then(function () { if (IDB) bumpRev(); else persist(); return left; });
  }

  // 다른 기기에서 탈퇴한 계정: 로그아웃하고 알린다. 아직 올리지 않은 기록은 이 기기의 로그인 전 기록으로 남긴다
  function accountGone(id) {
    var left = state.records.some(function (x) { return x.uid === id && !x._s; });
    sync.gone = null; keepUnsent(id);
    return forgetAccountHere(id).then(signOutHere).then(function () {
      toast("탈퇴한 계정이라 로그아웃했습니다." + (left ? "\n아직 올리지 않은 기록은 이 기기에 남겨 두었습니다." : "")); go("#/", true);
    });
  }

  // 서버에 닿지 못한 오류인지 (크롬 "Failed to fetch", 파이어폭스 "NetworkError…", 사파리 "Load failed")
  function offline(e) { return navigator.onLine === false || /Failed to fetch|NetworkError|Load failed|network/i.test(String((e && e.message) || e || "")); }
  /* 회원 탈퇴: 서버 함수 delete_my_account (supabase/schema.sql 8번)로 본인 계정을 지운다.
   * 서버에서 계정이 지워지면 기록·세션도 함께 지워진다. 이 기기에 있는 이 계정 기록과 진행 중 세션도 지운다. 돌려주는 값 = 지웠는지
   * 서버에서 지우지 못했으면: 계정 화면(loud)에서는 로그인한 채로 두고 다시 해 보게 한다. 동의 화면에서는 로그아웃하고, 보통 로그아웃처럼 이 계정 기록을 이 기기에서 지운다 */
  function deleteMyAccount(loud) {
    var id = authUser && authUser.id; if (!id || !sb) return Promise.resolve();
    return (syncRun || Promise.resolve()).then(function () { return sb.rpc("delete_my_account"); }).then(function (r) {   // 돌고 있는 동기화가 끝난 뒤에
      if (r.error) throw r.error;
    }).then(function () {
      var goneR = state.records.filter(function (x) { return x.uid === id; }).map(function (x) { return x.id; });
      var goneS = state.sessions.filter(function (x) { return x.uid === id; }).map(function (x) { return x.id; });
      state.records = state.records.filter(function (x) { return x.uid !== id; });
      state.sessions = state.sessions.filter(function (x) { return x.uid !== id; });
      dirty.records = dirty.records.filter(function (x) { return x.uid !== id; });
      dirty.sessions = dirty.sessions.filter(function (x) { return x.uid !== id; });
      delete state.activeAll[id]; ownVer++;
      var all = load("sync", {}); delete all[id]; save("sync", all);
      return flushIdb().then(function () { return Promise.all([idbDel("records", goneR), idbDel("sessions", goneS)]); })
        .catch(function () {})   // 계정은 이미 지워졌다. 기기 쪽 정리가 어긋나도 탈퇴 실패로 알리지 않는다
        .then(function () { persist(); return signOutHere(); })
        .then(function () { if (loud) { toast("탈퇴했습니다.\n계정과 기록을 모두 지웠습니다."); go("#/", true); } return true; });
    }, function (e) {
      var net = offline(e), mail = CFG.operatorEmail || "운영자";
      if (loud) {
        toast("탈퇴하지 못했습니다.\n" + (net ? "인터넷 연결을 확인한 뒤 다시 시도해 주세요." : "잠시 뒤 다시 시도해 주세요.\n안 되면 " + mail + "로 요청해 주세요."));
        return false;
      }
      return forgetAccountHere(id).then(signOutHere).then(function () {
        toast("로그아웃했지만 계정은 지우지 못했습니다.\n" + (net ? "인터넷 연결을 확인하고 다시 로그인해서 지우거나,\n" : "") + mail + "로 삭제를 요청해 주세요.");
        return false;
      });
    });
  }

  /* ── SYNC: 계정 기록 동기화 ─────────────────────────────
   * 서버 표: pa_records(user_id, id, at, data), pa_sessions(user_id, id, at, data). 행 수준 보안으로 본인 것만.
   * 기록은 바뀌지 않으므로 "없는 것만 올리기 + 새로 생긴 것만 받기"로 충분하다.
   *  - 올리기: uid가 내 계정이고 아직 안 올린(_s 없음) 기록 → upsert(중복 무시)
   *  - 받기: 마지막으로 받은 시각 이후 서버에 생긴 기록 → 로컬에 없는 것만 추가
   * 로그인하지 않고 쌓은 기록(uid 없음)은 로그인할 때 계정에 넣을지 먼저 묻는다. */
  var SYNC_BATCH = 500, syncing = false, syncRun = null, syncAgain = false, syncTimer = null, syncFails = 0;   // syncRun: 돌고 있는 동기화(Promise) · syncAgain: 끝나면 한 번 더
  var sync = { status: "idle", msg: "", at: null };
  function syncMeta(id) { var all = load("sync", {}); return all[id] || {}; }
  function saveSyncMeta(id, m) { var all = load("sync", {}); all[id] = m; save("sync", all); }
  /* 풀고 있는 TEST의 답: 끝낸 뒤에 올린다. 그 전에는 이전으로 돌아가 답을 바꿀 수 있고, 채점 결과가 다른 기기에 먼저 보이면 안 된다.
   * 하루 넘게 멈춰 있는 TEST는 기다리지 않고 올린다. */
  function heldRecords() {
    var m = Object.create(null), a = state.active;
    Object.keys(a).forEach(function (k) { var x = a[k]; if (x && x.mode === "TEST" && Date.now() - Date.parse(x.startedAt) < DAY_MS) x.recordIds.forEach(function (id) { m[id] = 1; }); });
    return m;
  }
  function scheduleSync(ms) { if (!sb || !authUser || !consentOk(authUser)) return; clearTimeout(syncTimer); syncTimer = setTimeout(syncNow, ms || 2000); }
  // 로그인하지 않고 푼 기록을 이 기기에서 지운다 (약관: 이용자는 언제든지 기록을 삭제할 수 있다)
  function wipeGuest() {
    saveActive();   // 다른 탭에서 풀던 것까지 함께 지우도록 먼저 맞춘다
    function gone(x) { return !x.uid; }
    function kept(x) { return !!x.uid; }
    var goneR = state.records.filter(gone).map(function (x) { return x.id; }), goneS = state.sessions.filter(gone).map(function (x) { return x.id; });
    state.records = state.records.filter(kept); state.sessions = state.sessions.filter(kept);
    dirty.records = dirty.records.filter(kept); dirty.sessions = dirty.sessions.filter(kept);
    Object.keys(state.activeAll.guest || {}).forEach(function (k) { delete state.activeAll.guest[k]; });   // state.active가 같은 객체를 가리키므로 비우기만 한다
    savePlaying(null); ownVer++;
    return flushIdb().then(function () { return Promise.all([idbDel("records", goneR), idbDel("sessions", goneS)]); }).then(persist);
  }
  function guestRecords() { return state.records.filter(function (r) { return !r.uid; }); }
  // 화면에 보이는 숫자는 RECORD와 같은 기준(정답·오답 제출 수). 건너뛴 기록은 따로 센다.
  function solvedOf(list) { return list.filter(isAttempt).length; }
  function mineCount() { var id = authUser && authUser.id; return solvedOf(state.records.filter(function (r) { return r.uid === id; })); }
  function guestLine(g) {
    var n = solvedOf(g), k = g.length - n;   // 답한 것 없이 건너뛰기만 했으면 "푼 문제 0개"가 아니라 건너뛴 수로 말한다
    return { what: n ? "푼 문제" : "건너뛴 문제", count: fmt(n || k), btn: n ? "로그인 전 풀이 " + fmt(n) + "개" : "로그인 전 기록 " + fmt(k) + "개",
      note: n && k ? "건너뛴 문제 " + fmt(k) + "개의 기록도 함께 저장됩니다." : "" };
  }

  function claimThenSync() {
    if (!sb || !authUser || !consentOk(authUser)) return;
    var id = authUser.id, g = guestRecords(), meta = syncMeta(id);
    // 로그인 전 기록이 새로 생겼을 때만 다시 묻는다
    if (!g.length || (meta.guestAskedN || 0) >= g.length || /^#\/play/.test(location.hash)) return syncNow();   // 푸는 중인 탭은 가로막지 않는다(로그인한 탭과 계정 화면에서 묻는다)
    var gl = guestLine(g);
    ask({
      lines: ["이 기기에 로그인 전에 " + gl.what + "가 " + gl.count + "개 있습니다.", "이 계정에 저장할까요?"],
      note: (gl.note ? gl.note + "\n" : "") + "저장하면 다른 기기에서도 이 기록을 볼 수 있습니다.\n저장하지 않아도 이 기기에서는 그대로 보입니다.",
      cancel: "저장 안 함", confirm: "계정에 저장",
      onConfirm: function () { claimGuest(); }
    });
    meta.guestAskedN = g.length; saveSyncMeta(id, meta);
    setTimeout(syncNow, 0);
  }
  function claimGuest() {
    var id = authUser.id;
    // 옮기기: 로그인 전 기록이 이 계정 것이 되고, 로그인 전 화면에서는 사라진다
    state.records.forEach(function (r) { if (!r.uid) { r.uid = id; markDirty("records", r); } });
    state.sessions.forEach(function (x) { if (!x.uid) { x.uid = id; markDirty("sessions", x); } });
    var ga = state.activeAll.guest || {}, ma = state.activeAll[id] || (state.activeAll[id] = {});
    Object.keys(ga).forEach(function (k) { if (!ma[k]) ma[k] = ga[k]; }); state.activeAll.guest = {};
    ownVer++;
    var mt = syncMeta(id); mt.guestAskedN = 0; saveSyncMeta(id, mt);   // 옮겼으니 다음에 새로 생긴 로그인 전 기록은 다시 묻는다
    persist(); syncNow();
  }

  function syncErr(e) {
    var m = (e && (e.message || e.msg)) || String(e || "");
    if (/does not exist|Could not find the table|PGRST205|42P01/i.test(m)) return "서버가 아직 준비되지 않았습니다. 운영자에게 알려 주세요.";
    if (offline(e)) return "인터넷 연결을 확인해 주세요.";
    if (/PA_LIMIT_RATE/.test(m)) return "한 시간에 올릴 수 있는 양을 넘었습니다. 잠시 뒤 자동으로 이어서 올립니다.";
    if (/PA_LIMIT_TOTAL/.test(m)) return "계정에 저장할 수 있는 기록 수를 넘었습니다. 운영자에게 문의해 주세요.";
    if (/check constraint|violates/i.test(m)) return "형식이 맞지 않는 기록이 있어 올리지 못했습니다.";
    return "동기화하지 못했습니다. " + m.slice(0, 120);
  }
  // 서버는 한 행을 2KB 미만만 받는다. 혹시 넘으면 긴 글자를 줄여서 보낸다(한 건 때문에 동기화 전체가 막히지 않게).
  var enc = window.TextEncoder ? new TextEncoder() : null;
  function bytes(o) { var t = JSON.stringify(o); return enc ? enc.encode(t).length : t.length * 3; }
  function fitRow(d) {
    if (bytes(d) < 1900) return d;
    ["userAnswer", "prompt", "answer", "label"].forEach(function (k) { if (typeof d[k] === "string") d[k] = d[k].slice(0, 60); });
    if (bytes(d) >= 1900) d.choices = null;
    return d;
  }
  // 서버는 2024~2099년의 시각만 받는다. 기기 시계가 틀렸을 때 푼 기록 하나 때문에 한 묶음이 통째로 거절되지 않게, 벗어난 것은 올리는 시각으로 적는다(data 안의 시각은 그대로)
  function rowAt(x) {
    function ok(t) { return t >= Date.UTC(2024, 0, 1) && t < Date.UTC(2100, 0, 1); }
    var t = Date.parse(x.at || x.endedAt || x.startedAt || ""), now = Date.now();
    return new Date(ok(t) ? t : ok(now) ? now : Date.UTC(2024, 0, 1)).toISOString();
  }
  function push(uid, table, rows) {
    var i = 0;
    function next() {
      if (i >= rows.length) return Promise.resolve();
      if (!authUser || authUser.id !== uid) throw new Error("로그아웃했습니다.");
      var part = rows.slice(i, i + SYNC_BATCH); i += SYNC_BATCH;
      return sb.from(table).upsert(part.map(function (x) {
        var d = fitRow(Object.assign({}, x)); delete d._s;
        return { user_id: uid, id: x.id, at: rowAt(x), data: d };
      }), { onConflict: "user_id,id", ignoreDuplicates: true }).then(function (r) {
        if (r.error) throw r.error;
        var kind = table === "pa_records" ? "records" : "sessions";
        part.forEach(function (x) { x._s = 1; markDirty(kind, x); }); persist();
        return next();
      });
    }
    return next();
  }
  function pull(table, since) {
    var out = [], from = 0, PAGE = 1000;
    function page() {
      var q = sb.from(table).select("id,data,created_at").order("created_at", { ascending: true }).order("id", { ascending: true }).range(from, from + PAGE - 1);
      if (since) q = q.gte("created_at", since);
      return q.then(function (r) {
        if (r.error) throw r.error;
        out = out.concat(r.data || []);
        if ((r.data || []).length === PAGE) { from += PAGE; return page(); }
        return out;
      });
    }
    return page();
  }
  function syncNow(all) {   // all === true: 풀고 있는 TEST의 답까지 (로그아웃할 때)
    if (!sb || !authUser || !consentOk(authUser)) return Promise.resolve();
    if (syncing) { syncAgain = true; return syncRun; }   // 그 사이 생긴 기록이 빠지지 않게, 끝나면 한 번 더 돈다
    syncing = true; syncAgain = false; sync.status = "busy"; sync.msg = ""; drawSyncBox();
    var uid = authUser.id, meta = syncMeta(uid), held = all === true ? {} : heldRecords();
    var upR = state.records.filter(function (r) { return r.uid === uid && !r._s && !held[r.id]; });
    var upS = state.sessions.filter(function (x) { return x.uid === uid && !x._s; });
    upR.forEach(function (r) { sending[r.id] = 1; });
    // 서버 시계 기준 최근 받은 시각에서 1분 여유를 두고 다시 받는다 (중복은 id로 거른다)
    var since = meta.pulledAt ? new Date(Date.parse(meta.pulledAt) - 60000).toISOString() : null;
    var added = 0, news = false, retry = 0;
    return (syncRun = push(uid, "pa_records", upR).then(function () { return push(uid, "pa_sessions", upS); })
      .then(function () { return Promise.all([pull("pa_records", since), pull("pa_sessions", since)]); })
      .then(function (res) {
        if (!authUser || authUser.id !== uid) return;   // 받는 사이 로그아웃했으면 이 기기에 넣지 않는다
        var have = Object.create(null); state.records.forEach(function (r) { have[r.id] = 1; });
        var haveS = Object.create(null); state.sessions.forEach(function (x) { haveS[x.id] = 1; });
        var maxAt = meta.pulledAt || null;
        res[0].forEach(function (row) {
          if (!maxAt || row.created_at > maxAt) maxAt = row.created_at;
          if (have[row.id]) return;
          var r = cleanRecord(Object.assign({}, row.data, { id: row.id })); if (!r) return;
          r.uid = uid; r._s = 1; state.records.push(r); markDirty("records", r); have[row.id] = 1; added++;
        });
        res[1].forEach(function (row) {
          if (!maxAt || row.created_at > maxAt) maxAt = row.created_at;
          if (haveS[row.id]) return;
          var x = cleanSession(Object.assign({}, row.data, { id: row.id })); if (!x) return;
          x.uid = uid; x._s = 1; state.sessions.push(x); markDirty("sessions", x); haveS[row.id] = 1; news = true;
        });
        if (added) state.records.sort(byAt);
        if (news) state.sessions.sort(byEnd);
        if (added || news) ownVer++;
        persist();
        meta = syncMeta(uid); meta.pulledAt = maxAt; meta.lastSync = new Date().toISOString(); saveSyncMeta(uid, meta);
        sync.status = "ok"; sync.at = meta.lastSync;
        sync.msg = (upR.length ? "올림 " + fmt(upR.length) + "개" : "") + (upR.length && added ? " · " : "") + (added ? "받음 " + fmt(added) + "개" : "");
        if ((added || news) && !/^#\/play/.test(location.hash) && !$(".ask-backdrop")) route();
      })
      .then(function () { syncFails = 0; }, function (e) {
        sync.status = "err"; sync.msg = syncErr(e);
        // 스스로 다시 해 본다: 한 시간 한도에 걸렸으면 10분마다, 그 밖의 오류는 1분, 2분, 4분… (30분까지). 계정 총량을 넘은 것은 기다려도 풀리지 않으므로 뺀다
        var m = String((e && e.message) || e); syncFails++;
        if ((e && e.code === "23503") || /foreign key/i.test(m)) { sync.gone = uid; return; }   // 서버에 이 계정이 없다(다른 기기에서 탈퇴)
        retry = /PA_LIMIT_TOTAL/.test(m) ? 0 : /PA_LIMIT_RATE/.test(m) ? 600000 : Math.min(1800000, 60000 * Math.pow(2, syncFails - 1));
      })
      .then(function () { syncing = false; syncRun = null; sending = Object.create(null); drawSyncBox(); if (syncAgain && sync.status === "ok") scheduleSync(300); else if (retry) scheduleSync(retry); if (sync.gone === uid && all !== true) return accountGone(uid); }));
  }
  function drawSyncBox() {
    var box = $("#sync-box"); if (!box || !authUser) return;
    var meta = syncMeta(authUser.id), gRec = guestRecords(), mine = mineCount(), held = heldRecords(), wait = 0;
    var notSent = state.records.filter(function (r) { if (r.uid !== authUser.id || r._s) return false; if (held[r.id]) { wait++; return false; } return true; }).length;
    box.innerHTML =
      '<div class="kv acc-kv">' +
        '<div><div class="k">ACCOUNT · 풀이</div><div class="v sm">' + fmt(mine) + '</div></div>' +
        '<div><div class="k">UNSENT · 기록</div><div class="v sm">' + fmt(notSent) + '</div></div>' +
      '</div>' +
      '<p class="sub" style="margin:0">' +
        (sync.status === "busy" ? "동기화 중…" :
         sync.status === "err" ? esc(sync.msg) :
         meta.lastSync ? "마지막 동기화: " + new Date(meta.lastSync).toLocaleString("ko-KR") + (sync.msg ? " · " + esc(sync.msg) : "") : "아직 동기화하지 않았습니다.") + (wait ? '<br>지금 풀고 있는 TEST의 기록 ' + fmt(wait) + '개는 다 풀면 올립니다.' : '') + '</p>' +
      '<div class="btn-row" style="margin-top:16px"><button class="btn solid" id="sync-now"' + (syncing ? ' disabled' : '') + '>지금 동기화</button>' +
        (gRec.length ? '<button class="btn" id="sync-claim">' + guestLine(gRec).btn + ' 계정에 저장</button>' : '') + '</div>' +
      '<p class="sub" style="margin:12px 0 0">세트를 끝낼 때마다 자동으로 동기화됩니다.<br>다른 기기에서 같은 계정으로 로그인하면 기록이 합쳐집니다.</p>';
    $("#sync-now").onclick = function () { syncNow(); };
    var c = $("#sync-claim"); if (c) c.onclick = function () {
      var gl = guestLine(gRec);
      ask({ lines: ["로그인 전에 " + gl.what + " " + gl.count + "개를", "이 계정에 저장할까요?"], note: gl.note, confirm: "계정에 저장", onConfirm: claimGuest });
    };
  }
  window.addEventListener("online", function () { scheduleSync(1000); });
  document.addEventListener("visibilitychange", function () { if (document.visibilityState === "visible") scheduleSync(1500); });



  /* ── RECORD ──────────────────────────────────────────── */
  function dayKey(d) { return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); }

  function openSheet(html) {
    var prev = document.activeElement, wrap = document.createElement("div");
    wrap.className = "ask-backdrop";
    wrap.innerHTML = '<div class="ask-box sheet" role="dialog" aria-modal="true" aria-label="풀이 이력">' + html +
      '<div class="ask-btns"><button class="btn" data-close>닫기</button></div></div>';
    document.body.appendChild(wrap);
    var close = function () { if (!wrap.parentNode) return; wrap.remove(); document.removeEventListener("keydown", onKey, true); window.removeEventListener("hashchange", close); if (prev && prev.focus) try { prev.focus({ preventScroll: true }); } catch (e) {} };
    var onKey = function (e) {
      if (e.key === "Escape") { e.preventDefault(); close(); return; }
      e.stopPropagation();
      if (e.key === "Tab") {   // 창 안에서만 포커스 이동
        var bs = wrap.querySelectorAll("button, a[href]"), f = bs[0], l = bs[bs.length - 1], a = document.activeElement;
        if (!wrap.contains(a) || (e.shiftKey ? a === f : a === l)) { e.preventDefault(); (e.shiftKey ? l : f).focus(); }
      }
    };
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("hashchange", close);
    wrap.addEventListener("click", function (e) { if (e.target === wrap || e.target.closest("[data-close]")) close(); });
    wrap.querySelector("[data-close]").focus();
  }

  function viewRecord() {
    var L = lifetime(), subj = { ENG: 0, HNJ: 0 }, todayK = dayKey(new Date()), today = 0;
    mine().r.forEach(function (r) {
      if (!isAttempt(r)) return;
      if (dayKey(new Date(r.at)) === todayK) today++;
      subj[r.setId.slice(0, 3)] = (subj[r.setId.slice(0, 3)] || 0) + 1;
    });

    // 세트 지도
    function setMap(code) {
      var sets = DATA.filter(function (s) { return s.subject === code; });
      var done = 0;
      function tile(s) {
        var st = setStats(s.id); if (st.status === "done") done++;
        return '<a class="tile ' + st.status + '" href="#/set/' + s.id + '" aria-label="' + s.id + ' ' + STATUS_LABEL[st.status] + '"><span>' + s.id.slice(4) + '</span></a>';
      }
      // 한 줄에 7칸(넓은 화면 14칸). 난이도마다 세트 수가 7의 배수인 과목(영어 42·42·56·56)은 난이도별로 줄이 딱 떨어지므로 나눠서 보여 준다
      var by = [], at = Object.create(null);
      sets.forEach(function (s) { if (at[s.level] == null) { at[s.level] = by.length; by.push([]); } by[at[s.level]].push(s); });
      if (!by.every(function (g) { return g.length % 7 === 0; })) by = [sets];
      var tiles = by.map(function (g) { return '<div class="tiles">' + g.map(tile).join("") + '</div>'; }).join("");
      return '<div class="map-row"><div class="map-h"><h3 class="en">' + SUBJECT[code].name + '</h3><span class="sub">DONE ' + done + ' / ' + sets.length + ' · 풀이 ' + fmt(subj[code] || 0) + '</span></div>' + tiles + '</div>';
    }

    app.innerHTML =
      '<div class="wrap">' +
        '<div class="eyebrow">02 · <h1>RECORD</h1></div>' +
        '<div class="rec-hero">' +
          '<div class="big-num">' + fmt(L.attempts) + '</div>' +
          '<div class="sub">누적 문제 풀이</div>' +
          '<div class="rec-sub">' +
            '<div><div class="k">TODAY</div><div class="v">+' + fmt(today) + '</div><div class="ko">오늘 푼 문제</div></div>' +
            '<div><div class="k">DAYS</div><div class="v">' + fmt(L.days) + '<small>일</small></div><div class="ko">총 공부한 날</div></div>' +
            '<div><div class="k">BEST_DAY</div><div class="v">' + fmt(L.best) + '</div><div class="ko">하루 최다 풀이</div></div>' +
          '</div>' +
        '</div>' +
        '<section class="rec-sec">' +
          secTitle("SETS", "STATUS") + setMap("ENG") + setMap("HNJ") +
          '<div class="legend"><span><i class="tile-l new"></i>NEW</span><span><i class="tile-l prog"></i>IN PROGRESS</span><span><i class="tile-l done"></i>DONE</span></div>' +
        '</section>' +
        paperBlock("record") +
        (!authUser && guestRecords().length ? '<div class="rec-wipe"><button class="linklike" id="wipe" type="button">이 기기의 기록 지우기</button></div>' : '') +
      '</div>';
    bindPaper();
    if ($("#wipe")) $("#wipe").onclick = function () {
      ask({
        lines: ["이 기기에 저장된 기록을 모두 지울까요?"],
        note: (solvedOf(guestRecords()) ? "지금까지 푼 문제 " + fmt(solvedOf(guestRecords())) + "개와 A4, 복습 일정, 풀다 만 문제" : "건너뛴 기록과 풀다 만 문제") + "가 사라집니다.\n되돌릴 수 없습니다.", confirm: "지우기", danger: true,
        onConfirm: function () { wipeGuest().then(function () { toast("이 기기의 기록을 지웠습니다."); if (/^#\/record/.test(location.hash)) route(); }); }
      });
    };
  }

  /* 단어 하나의 풀이 이력 (기록 화면·복습 화면에서 단어를 누르면) */
  function openWordSheet(id) {
    var pend = pendingTest(), rs = mine().r.filter(function (r) { return r.wordId === id && isAttempt(r) && !pend[r.id]; }), w = WORDS[id];   // 진행 중 TEST는 채점 전이라 뺌
    function termOf(id) {
      if (WORDS[id]) return WORDS[id].term;
      var r = rs[0];   // 데이터에서 사라진 단어도 스냅샷으로 복원
      return r ? (r.dir === "F" ? r.prompt : r.answer) : id;
    }
    var ok = rs.filter(function (r) { return r.result === "correct"; }).length;
    var last = rs[rs.length - 1], recent = rs.slice(-20);
    var correctMs = rs.filter(function (r) { return r.result === "correct" && r.durationMs; }).map(function (r) { return r.durationMs; });
    var avg = correctMs.length ? correctMs.reduce(function (a, x) { return a + x; }, 0) / correctMs.length : null;
    var isH = /^HNJ/.test(id);
    openSheet(
      '<p class="eyebrow" style="margin:0 0 8px">' + esc(WORD_SET[id] ? WORD_SET[id].id : (isH ? "HANJA" : "WORD")) + '</p>' +
      '<div class="wd-term ' + (isH ? "hanja" : "en") + '"' + langEn(!isH) + '>' + esc(termOf(id)) + '</div>' +
      (w ? '<div class="sub">' + esc([w.meaning].concat(w.alt || [], w.also || []).join(" · ")) + '</div>' : '') +
      '<div class="wd-stats">' +
        '<div><div class="k">풀이</div><div class="v">' + rs.length + '</div></div>' +
        '<div><div class="k">정답</div><div class="v">' + ok + '</div></div>' +
        '<div><div class="k">정답 평균</div><div class="v">' + (avg == null ? '—' : (avg / 1000).toFixed(1) + '<small>초</small>') + '</div></div>' +
      '</div>' +
      '<div class="k" style="margin-top:16px">최근 ' + recent.length + '회 (왼쪽이 오래된 것)</div>' +
      '<div class="wd-dots" aria-label="정답 ' + recent.filter(function (r) { return r.result === "correct"; }).length + ', 오답 ' + recent.filter(function (r) { return r.result === "wrong"; }).length + '">' +
        recent.map(function (r) { return '<i class="' + (r.result === "correct" ? "o" : "x") + '" title="' + esc(r.mode) + ' · ' + new Date(r.at).toLocaleDateString("ko-KR") + '"></i>'; }).join("") + '</div>' +
      '<div class="legend" style="margin-top:8px"><span><i style="background:#fff"></i>정답</span><span><i style="background:transparent;border:1px solid #8a8a8a"></i>오답</span></div>' +
      (last ? '<p class="sub" style="margin:12px 0 0">마지막 풀이: ' + new Date(last.at).toLocaleDateString("ko-KR", { month: "long", day: "numeric" }) + '</p>' : '')
    );
  }

  app.innerHTML = '<div class="wrap"><p class="sub">불러오는 중…</p></div>';
  whenReady.then(function () { return authInit; }).then(route);
  // 한자 글꼴 목록은 크기가 커서(90KB) 첫 화면을 그린 뒤에 받는다. 한자 말고는 쓰는 곳이 없다
  whenReady.then(function () { return authInit; }).then(function () {
    var l = document.createElement("link"); l.rel = "stylesheet"; l.href = "https://fonts.googleapis.com/css2?family=Noto+Sans+KR:wght@400;500&display=swap"; document.head.appendChild(l);
  });
  window.addEventListener("pagehide", function () { flushIdb(); });
})();
