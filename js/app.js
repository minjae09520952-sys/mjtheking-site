/* PLUS_ALPHA — P0 prototype
 * 로컬 저장(localStorage) 기반 개인용 버전.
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
  function storageWarn() { if (storageOk) { storageOk = false; toast("이 브라우저에서는 기록을 저장할 수 없습니다.\n백업을 이용하세요."); } }

  var DATA = (window.PA_DATA || []).slice().sort(function (a, b) {
    return a.subject < b.subject ? -1 : a.subject > b.subject ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;   // ID에 과목·난이도·번호가 들어 있으므로 ID순 = 난이도순
  });
  // 키로 찾는 표는 프로토타입 없는 객체로: "constructor" 같은 주소로 들어와도 엉뚱한 값이 나오지 않게
  var SETS = Object.create(null); DATA.forEach(function (s) { SETS[s.id] = s; });
  var WORDS = Object.create(null), WORD_SET = Object.create(null); DATA.forEach(function (s) { s.words.forEach(function (w) { WORDS[w.id] = w; WORD_SET[w.id] = s; }); });

  var state = {
    records: [],                        // 풀이 기록 (IndexedDB에서 불러옴)
    sessions: [],                       // 끝난 세션 요약 (IndexedDB)
    activeAll: (function () {           // 주인별 진행 중 세션: { guest | userId : { setId: 세션 } }
      var a = load("active2", null);
      if (a && typeof a === "object" && !Array.isArray(a)) {
        // 진행 중 세션: 주인 키(guest 또는 계정 id) → { 세트 키 → 세션 }. 형식이 다르면 버린다.
        var out = { guest: {} };
        Object.keys(a).forEach(function (o) {
          if ((o !== "guest" && !RX.uid.test(o)) || !a[o] || typeof a[o] !== "object") return;
          var m = out[o] = {};
          Object.keys(a[o]).forEach(function (k) { var x = a[o][k]; if (RX.setId.test(k) && x && typeof x === "object" && Array.isArray(x.queue) && RX.id.test(x.id) &&
              ((+x.index || 0) > 0 || (Array.isArray(x.recordIds) && x.recordIds.length))) m[k] = x;   // 한 문제도 안 푼 세션은 버림
          });
        });
        return out;
      }
      var old = load("active", {}); return { guest: old || {} };   // 예전 형식은 로그인 전 것으로 본다
    })(),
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
      try {
        if (!window.indexedDB) return res(null);
        var rq = indexedDB.open("plus_alpha", 1);
        rq.onupgradeneeded = function () {
          var db = rq.result;
          if (!db.objectStoreNames.contains("records")) db.createObjectStore("records", { keyPath: "id" });
          if (!db.objectStoreNames.contains("sessions")) db.createObjectStore("sessions", { keyPath: "id" });
        };
        rq.onsuccess = function () { res(rq.result); };
        rq.onerror = rq.onblocked = function () { res(null); };
      } catch (e) { res(null); }
    });
  }
  function idbAll(store) {
    return new Promise(function (res, rej) {
      var rq = IDB.transaction(store, "readonly").objectStore(store).getAll();
      rq.onsuccess = function () { res(rq.result || []); }; rq.onerror = function () { rej(rq.error); };
    });
  }
  function flushIdb() {
    if (!IDB) return Promise.resolve();
    var jobs = ["records", "sessions"].map(function (k) {
      if (!dirty[k].length) return Promise.resolve();
      var items = dirty[k]; dirty[k] = [];
      return new Promise(function (res) {
        try {
          var tx = IDB.transaction(k, "readwrite"), st = tx.objectStore(k);
          items.forEach(function (o) { st.put(o); });
          tx.oncomplete = function () { res(); };
          tx.onerror = tx.onabort = function () { dirty[k] = items.concat(dirty[k]); storageWarn(); res(); };
        } catch (e) { dirty[k] = items.concat(dirty[k]); storageWarn(); res(); }
      });
    });
    return Promise.all(jobs);
  }
  function byAt(a, b) { return a.at < b.at ? -1 : a.at > b.at ? 1 : 0; }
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
        sess.sort(function (a, b) { var x = a.endedAt || a.startedAt || "", y = b.endedAt || b.startedAt || ""; return x < y ? -1 : x > y ? 1 : 0; });
        state.records = recs; state.sessions = sess;
        if (moved) return flushIdb().then(function () {
          if (!dirty.records.length && !dirty.sessions.length) { try { localStorage.removeItem(NS + "records"); localStorage.removeItem(NS + "sessions"); } catch (e) {} }
        });
      });
    }).catch(function () { IDB = null; state.records = cleanAll(load("records", []), cleanRecord); state.sessions = cleanAll(load("sessions", []), cleanSession); });
  }
  function persist() {
    if (IDB) flushIdb(); else { save("records", state.records); save("sessions", state.sessions); }
    save("active2", state.activeAll);
    requestPersist();
  }
  state.backup = load("backup", null);   // { at, count } — 마지막 내보내기 시점
  var persistAsked = false;
  function requestPersist() {             // 브라우저가 저장 공간을 임의로 비우지 않도록 요청
    if (persistAsked || !state.records.length) return; persistAsked = true;
    try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) {}
  }
  var BACKUP_NUDGE = 50;                  // 백업 이후 이만큼 쌓이면 알림
  function sinceBackup() { return lifetime().attempts - (state.backup ? state.backup.count : 0); }
  function backupNote() {
    var n = sinceBackup();
    if (n < BACKUP_NUDGE && !(n > 0 && !state.backup && n >= 20)) return "";
    return '<a class="backup-note" href="#/record">' + (state.backup ? '마지막 백업 이후 +' + fmt(n) + '개' : '아직 백업하지 않은 기록 ' + fmt(n) + '개') + ' · 백업하기</a>';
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

  /* ── Utils ───────────────────────────────────────────── */
  function $(sel, root) { return (root || document).querySelector(sel); }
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
  function norm(s) { return String(s || "").toLowerCase().replace(/[\s.,·~!?'"()\-]/g, ""); }
  // 괄호 풀이를 뺀 핵심 뜻: "눈(신체)" → "눈". 입력 답은 이것과 같아도 정답.
  function core(s) { return norm(String(s || "").replace(/\([^)]*\)/g, "")); }
  var SUBJECT = { ENG: { name: "ENGLISH", ko: "영단어" }, HNJ: { name: "HANJA", ko: "한자" } };
  var LEVEL = { A: "초급", B: "중급", C: "고급", D: "확장", E: "확장" };
  var LEVEL_HNJ = { A: "8급", B: "7급", C: "6급Ⅱ", D: "6급", E: "확장" };
  function lvName(subject, l) { return (subject === "HNJ" ? LEVEL_HNJ : LEVEL)[l] || l; }

  var toastTimer;
  function toast(msg) {
    var t = $(".toast"); if (!t) { t = document.createElement("div"); t.className = "toast"; t.setAttribute("role", "status"); document.body.appendChild(t); }
    t.textContent = msg; t.classList.add("show"); clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove("show"); }, 2400);
  }

  /* 확인 창: lines = 한 줄에 한 문장. note = 보조 설명(\n으로 줄바꿈). */
  var askClose = null;
  function ask(o) {
    if (askClose) askClose(false);
    var prev = document.activeElement;
    var wrap = document.createElement("div");
    wrap.className = "ask-backdrop";
    wrap.innerHTML =
      '<div class="ask-box" role="dialog" aria-modal="true" aria-labelledby="ask-t">' +
        '<p class="ask-t" id="ask-t">' + o.lines.map(esc).join("<br>") + '</p>' +
        (o.note ? '<p class="ask-note">' + esc(o.note).replace(/\n/g, "<br>") + '</p>' : '') +
        '<div class="ask-btns"><button class="btn" data-a="0">' + esc(o.cancel || "취소") + '</button>' +
        '<button class="btn solid" data-a="1">' + esc(o.confirm || "확인") + '</button></div>' +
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
  /* PAPER: 푼 문제를 A4에 빽빽하게(글 흐름 · 7pt · 1단) 이어 적으면 몇 장인지.
   * 실제 A4 PDF로 뽑아 센 값: 한 장에 약 647문제 (2026-12-20 측정). 나중에 A4 출력을 만들면 같은 배치를 쓴다. */
  var PAPER_PER_PAGE = 647;
  // 종이에 적힐 한 문제: "번호 단어 뜻 ○". 번호는 장마다 1부터 (장마다 들어가는 양이 같도록)
  function paperEntry(r, i) {
    var w = WORDS[r.wordId];
    return (i % PAPER_PER_PAGE + 1) + " " + (w ? w.term + " " + w.meaning : (r.prompt || "") + " " + (r.answer || "")) + (r.result === "correct" ? " ○" : " ✕");
  }
  function paperBlock(n) {
    var rs = mine().r.filter(isAttempt);
    n = rs.length;
    var pages = n / PAPER_PER_PAGE, full = Math.floor(pages), part = pages - full, inPage = n - full * PAPER_PER_PAGE;
    // 지금 채우는 장: 그 장에 들어간 실제 문제들 (글자 크기·폭을 실제 A4 비율에 맞춰서, 글 양이 곧 채운 높이)
    var cur = [];
    for (var i = full * PAPER_PER_PAGE; i < n; i++) cur.push(paperEntry(rs[i], i));
    // 꽉 찬 장: 바로 앞 장의 실제 문제들 (없으면 최근 것으로 채움)
    var prev = [];
    if (full) for (var k = (full - 1) * PAPER_PER_PAGE; k < full * PAPER_PER_PAGE; k++) prev.push(paperEntry(rs[k], k));
    // 장 수는 "한 장 = PAPER_PER_PAGE문제"로 센다. 단어 길이에 따라 실제 글 높이가 조금씩 달라지므로
    // 종이 그림은 그 비율만큼의 높이로 잘라서 보여 준다(글이 모자라면 앞 문제로 이어 채움).
    var filler = []; for (var q = Math.max(0, n - 2 * PAPER_PER_PAGE); q < n; q++) filler.push(paperEntry(rs[q], q));
    function sheet(entries, cls, fill) {
      return '<div class="sheet-a4 ' + cls + '"><div class="ink" style="height:' + (fill * 100).toFixed(1) + '%"><div class="tx">' +
        esc(entries.concat(filler).join("  ")) + '</div></div></div>';
    }
    var thumbs = "";
    if (full > 3) thumbs += '<div class="sheet-stack">' + sheet(prev, "full", 1) + '<span>' + fmt(full) + '장</span></div>';
    else for (var f = 0; f < full; f++) thumbs += sheet(prev, "full", 1);
    // 지금 장: 아주 조금이라도 풀었으면 첫 줄은 보이게(최소 한 줄 높이)
    thumbs += sheet(cur, "cur", n ? Math.max(part, 0.015) : 0);
    var big = n === 0 ? "0장" : pages < 0.01 ? fmt(n) + "문제" : pages < 10 ? (Math.floor(pages * 100) / 100).toFixed(2) + "장" : (Math.floor(pages * 10) / 10).toFixed(1) + "장";
    var where = n === 0 ? "첫 문제를 풀면 첫 장에 첫 글자가 적힙니다" :
      (full ? fmt(full + 1) + "번째 장 " : "첫 장 ") + (part < 0.01 ? "채우는 중" : Math.floor(part * 100) + "%") + " · 다음 장까지 " + fmt(PAPER_PER_PAGE - inPage) + "문제";
    return '<a class="home-paper" href="#/record" aria-label="A4 ' + big + ' · 기록 보기">' +
      '<p class="eyebrow">PAPER · A4</p>' +
      '<div class="paper-num">' + big + '</div>' +
      '<p class="sub ko-line">푼 문제를 A4에 빽빽하게 이어 적으면 (한 장 ≈ ' + PAPER_PER_PAGE + '문제)<br><span class="dim">' + where + '</span></p>' +
      '<div class="sheets">' + thumbs + '</div></a>';
  }
  var TOTAL_WORDS = { ENG: 0, HNJ: 0 }; DATA.forEach(function (s) { TOTAL_WORDS[s.subject] += s.words.length; });
  function setStats(setId) {
    var M = mine();
    var n = 0; M.r.forEach(function (r) { if (r.setId === setId && isAttempt(r)) n++; });
    // DONE  : 끝까지 마친 TEST(오답 다시 풀기 포함)에서 세트의 모든 단어에 답했음(건너뛰기는 답이 아님).
    //         예) TEST에서 3개 건너뜀 → 진행 중. 이어서 "오답 다시 풀기" TEST로 그 3개에 답하면 → DONE.
    // IN PROGRESS : 진행 중인 세션이 있거나, 풀어본 기록은 있지만 아직 DONE 조건이 안 됨
    // NEW   : 아무 기록 없음
    var ss = M.s.filter(function (s) { return s.setId === setId; });
    var done = false, set = SETS[setId], answered = Object.create(null), testN = 0;
    var testIds = Object.create(null); ss.forEach(function (s) { if (s.mode === "TEST") testIds[s.id] = 1; });
    if (set && Object.keys(testIds).length) {
      M.r.forEach(function (r) { if (testIds[r.sessionId] && isAttempt(r)) answered[r.wordId] = 1; });
      testN = set.words.filter(function (w) { return answered[w.id]; }).length;
      done = testN === set.words.length;
    }
    var status = done ? "done" : (state.active[setId] || ss.length || n) ? "prog" : "new";
    // testWords/testN: DONE 조건(끝까지 마친 TEST에서 답함)을 채운 단어 — 목록 점과 세트 화면에 그대로 보여 준다
    return { attempts: n, status: status, sessions: ss.length, testWords: answered, testN: testN };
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
   * 오답·미응답 → 상자 0 (바로 복습 대상)
   * 정답 → 복습할 때가 된 상태에서 맞혔을 때만 한 칸 올라감.
   *        때가 되기 전에 또 맞힌 것(벼락치기)은 올리지 않는다.
   * 상태는 저장하지 않고 풀이 기록에서 매번 다시 계산한다 → 백업·가져오기와 항상 일치. */
  var BOX_DAYS = [0, 1, 3, 7, 14, 30], DAY_MS = 86400000;
  function sameDay(a, b) { var x = new Date(a), y = new Date(b); return x.getFullYear() === y.getFullYear() && x.getMonth() === y.getMonth() && x.getDate() === y.getDate(); }
  function reviewState() {
    var st = {};
    mine().r.forEach(function (r) {
      if (r.result !== "correct" && r.result !== "wrong" && r.result !== "skipped") return;
      var t = Date.parse(r.at), w = st[r.wordId] || (st[r.wordId] = { box: 0, due: 0, last: 0, n: 0, skip: 0, ans: 0, rc: 0 });
      w.n++; w.last = t;
      if (r.result === "correct" && r.mode !== "TEST") {
        // RECALL 정답은 스스로 채점이라 올리지 않는다. TEST로 확인해야 한 칸 올라간다.
        w.ans = t; w.rc = t;
      } else if (r.result === "correct") {
        w.ans = t;
        if (t >= w.due) { w.box = Math.min(w.box + 1, 5); w.due = t + BOX_DAYS[w.box] * DAY_MS; }
      } else if (r.result === "wrong") {
        // 틀림: 두 칸만 내린다(최소 1). 처음 단계(0)에서 틀리면 바로 다시.
        // 내려간 단어는 내일 다시 보고, 맞히면 거기서부터 다시 올라간다.
        w.ans = t;
        if (w.box === 0) w.due = t;
        else if (w.lapse && sameDay(w.lapse, t)) { /* 같은 날 이미 내려간 단어(예: RECALL에서 틀리고 바로 TEST에서 또 틀림)는 한 번만 내린다 */ }
        else { w.box = Math.max(1, w.box - 2); w.due = t + DAY_MS; w.lapse = t; }
      } else {
        // 건너뛰기: 단계는 그대로. 오늘 복습 목록에서는 맨 뒤로.
        w.skip = t;
      }
    });
    return st;
  }
  // subject: "ENG" | "HNJ", setId: 특정 세트만 (선택)
  var REVIEW_DAILY = 30;   // 과목별 하루 복습 목표. 밀린 것은 다음 날 약한 것부터.
  function reviewInfo(subject, setId) {
    var st = reviewState(), now = Date.now(), due = [], boxes = [0, 0, 0, 0, 0, 0], tomorrow = 0, week = 0;
    var endToday = new Date(); endToday.setHours(23, 59, 59, 999);
    var startToday = endToday.getTime() + 1 - DAY_MS;
    Object.keys(st).forEach(function (id) {
      var set = WORD_SET[id]; if (!set || set.subject !== subject || (setId && set.id !== setId)) return;
      var w = st[id]; boxes[w.box]++;
      if (w.due <= now) due.push({ id: id, due: w.due, box: w.box, skipped: w.skip >= startToday && w.skip > w.ans ? 1 : 0, recalled: w.rc >= startToday && w.rc >= w.due ? 1 : 0 });
      else if (w.due <= endToday.getTime() + DAY_MS) tomorrow++;
      if (w.due > now && w.due <= now + 7 * DAY_MS) week++;
    });
    // 오늘 건너뛴 것은 맨 뒤, 오늘 RECALL로 떠올려 본 것은 맨 앞(바로 TEST로 확인하도록)
    due.sort(function (a, b) { return a.skipped - b.skipped || b.recalled - a.recalled || a.box - b.box || a.due - b.due; });
    // 오늘 목표: 과목 전체 복습은 하루 REVIEW_DAILY개까지. 세트별 복습은 목표 없이 그 세트에서 밀린 만큼.
    var done = 0;
    if (!setId) mine().r.forEach(function (r) {
      if (r.source === "REVIEW" && r.mode === "TEST" && isAttempt(r) && Date.parse(r.at) >= startToday && WORD_SET[r.wordId] && WORD_SET[r.wordId].subject === subject) done++;
    });
    var goal = setId ? due.length : Math.min(REVIEW_DAILY, done + due.length);
    var left = setId ? due.length : Math.max(0, goal - done);
    return { due: due, boxes: boxes, tomorrow: tomorrow, week: week, seen: boxes.reduce(function (a, b) { return a + b; }, 0),
      done: done, goal: goal, left: left, extra: due.length - left,
      recalled: due.filter(function (x) { return x.recalled; }).length };
  }
  var REVIEW_MAX = 20;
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
      p.prompt = w.term; p.answer = w.meaning; p.accepted = accepted;
      p.ask = isH ? "훈과 음을 떠올리세요" : "뜻을 떠올리세요";
      p.promptKind = isH ? "hanja" : "en"; p.answerKind = "ko";
    } else {
      p.prompt = w.meaning; p.answer = w.term; p.accepted = [w.term];
      p.ask = isH ? "한자를 떠올리세요" : "영단어를 떠올리세요";
      p.promptKind = "ko"; p.answerKind = isH ? "hanja" : "en";
    }
    return p;
  }
  // 오답 선택지: 같은 과목·같은 난이도 전체에서 뽑는다. 부족하면 같은 과목 전체.
  /* 영단어 품사(오답 보기를 같은 품사에서 고르기 위함): 세트 제목에 품사가 있으면 그것, 없으면 뜻의 끝 모양으로 추정
   * V 동사(…다) · A 형용사(…한, …은, …적인 등 꾸미는 꼴) · N 그 밖(명사) */
  var POS = Object.create(null);
  (function () {
    var ADJ = /(한|운|른|은|는|의|된|쁜|픈|긴|센|란|있는|없는|적인|찬|난|진|인)$/;
    DATA.forEach(function (s) {
      if (s.subject !== "ENG") return;
      var g = /형용사/.test(s.title) ? "A" : /동사·명사/.test(s.title) ? null : /동사/.test(s.title) ? "V" : /명사/.test(s.title) ? "N" : null;
      s.words.forEach(function (w) {
        var m = core(w.meaning) && String(w.meaning).replace(/\([^)]*\)/g, "").trim();
        POS[w.id] = g || (/다$/.test(m) ? "V" : ADJ.test(m) ? "A" : "N");
      });
    });
  })();
  function distractors(set, w, dir, answer) {
    var wMeans = [w.meaning].concat(w.alt || []).map(core);
    var pos = POS[w.id];
    function samePos(o) { return !pos || POS[o.id] === pos; }
    function collect(filter, wordOk) {
      var seen = {}; seen[norm(answer)] = 1; var out = [];
      DATA.forEach(function (s) {
        if (!filter(s)) return;
        s.words.forEach(function (o) {
          if (o.id === w.id || (wordOk && !wordOk(o))) return;
          var oMeans = [o.meaning].concat(o.alt || []).map(core);
          // 정답과 뜻이 겹치는 단어는 오답으로 쓰지 않는다 (예: "해" → year / sun 둘 다 정답이 되어버림)
          if (oMeans.some(function (m) { return wMeans.indexOf(m) >= 0; })) return;
          var v = dir === "F" ? o.meaning : o.term, k = norm(v);
          if (!seen[k]) { seen[k] = 1; out.push(v); }
        });
      });
      return out;
    }
    // 같은 난이도·같은 품사 → 같은 과목·같은 품사 → 같은 난이도 → 같은 과목 순으로, 3개가 모일 때까지 넓힌다
    var sameLv = function (s) { return s.subject === set.subject && s.level === set.level; };
    var sameSub = function (s) { return s.subject === set.subject; };
    var pool = collect(sameLv, samePos);
    if (pool.length < 3) pool = collect(sameSub, samePos);
    if (pool.length < 3) pool = collect(sameLv);
    if (pool.length < 3) pool = collect(sameSub);
    return shuffle(pool).slice(0, 3);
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
  function route() {
    if (!storageReady) return;   // 기록을 다 불러온 뒤에 그린다
    var h = location.hash.replace(/^#\/?/, "").split("/").map(function (x) { try { return decodeURIComponent(x); } catch (e) { return ""; } });
    document.querySelectorAll("[data-nav]").forEach(function (a) { a.classList.toggle("on", a.getAttribute("data-nav") === h[0]); });
    if (h[0] !== "play") { dropEmptySession(state.ui.play); state.ui.play = null; setKeys(null); }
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
    window.scrollTo(0, 0);
    // 화면이 스스로 포커스를 둔 곳(예: RECALL 입력칸)이 있으면 빼앗지 않는다
    var ae = document.activeElement;
    if (!ae || ae === document.body || !app.contains(ae) || !/^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(ae.tagName)) app.focus({ preventScroll: true });
    document.title = pageTitle(h);
  }
  window.addEventListener("hashchange", route);
  // B28: 화면마다 탭 제목 (방문 기록에서도 구별되도록)
  function pageTitle(h) {
    var T = {
      "": "", problems: h[1] ? (SUBJECT[String(h[1]).toUpperCase()] || {}).name || "PROBLEMS" : "PROBLEMS",
      set: h[1] || "SET", play: state.ui.play ? (state.ui.play.label || state.ui.play.setId) + " · " + state.ui.play.mode : "PLAY",
      result: "RESULT", record: "RECORD", review: "REVIEW" + (h[2] ? " · " + h[2] : h[1] ? " · " + String(h[1]).toUpperCase() : ""),
      login: "LOGIN", register: "REGISTER", account: "ACCOUNT"
    };
    var t = Object.prototype.hasOwnProperty.call(T, h[0]) ? T[h[0]] : "NOT FOUND";
    return (t ? t + " · " : "") + "PLUS_ALPHA";
  }
  // 즉시 화면 전환 (hashchange 비동기 지연 동안 입력이 사라지지 않도록)
  function go(hash, replace) { if (location.hash !== hash) history[replace ? "replaceState" : "pushState"](null, "", hash); route(); }

  /* ── 찾을 수 없음 ── 없는 주소는 어디로 옮기지 않고 그 자리에서 알려 준다 */
  function viewNotFound(msg) {
    app.innerHTML = '<div class="wrap narrow"><p class="eyebrow">404</p><h1 class="h1">NOT FOUND</h1>' +
      '<p class="sub" style="margin-top:12px;white-space:pre-line">' + esc(msg) + '</p>' +
      '<div class="btn-row" style="margin-top:24px"><a class="btn solid" href="#/problems">문제 목록</a><a class="btn" href="#/">처음으로</a></div></div>';
  }

  /* ── HOME ────────────────────────────────────────────── */
  function viewHome() {
    var L = lifetime();
    app.innerHTML =
      '<div class="wrap">' +
        '<section class="hero">' +
          '<p class="eyebrow">PLUS_ALPHA</p>' +
          '<h1 class="h1">EFFORT VISIBLE.</h1>' +
          '<p class="slogan">노력을 보이게.</p>' +
        '</section>' +
        '<section class="lifetime" aria-label="누적 기록">' +
          '<p class="eyebrow">LIFETIME RECORD</p>' +
          '<div class="big-num">' + fmt(L.attempts) + '</div>' +
          '<div class="sub">누적 문제 풀이' + (L.attempts ? ' · 공부한 날 ' + fmt(L.days) + '일' : '') + '</div>' +
          backupNote() +
        '</section>' +
        paperBlock(L.attempts) +
        '<ul class="menu">' +
          '<li><a href="#/problems"><span class="n">01</span><span class="t">PROBLEMS</span><span class="d">영단어 · 한자</span></a></li>' +
          '<li><a href="#/record"><span class="n">02</span><span class="t">RECORD</span><span class="d">기록 · 백업</span></a></li>' +
          '<li><a href="' + (authUser ? '#/account' : '#/login') + '"><span class="n">03</span><span class="t">' + (authUser ? 'ACCOUNT' : 'LOGIN / REGISTER') + '</span><span class="d">' + (authUser ? '계정 · 동기화' : '기록 동기화 · 선택') + '</span></a></li>' +
        '</ul>' +
      '</div>';
  }

  /* ── PROBLEMS: subject ───────────────────────────────── */
  function viewSubjects() {
    function card(code) {
      var sets = DATA.filter(function (s) { return s.subject === code; });
      var words = sets.reduce(function (n, s) { return n + s.words.length; }, 0);
      return '<a class="subject" href="#/problems/' + code.toLowerCase() + '">' +
        '<div class="code">' + code + '</div>' +
        '<div class="name">' + SUBJECT[code].name + '</div>' +
        '<div class="sub">' + SUBJECT[code].ko + ' · 세트 ' + sets.length + ' · ' + words + '개</div>' +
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
    if (code === "ENGLISH") code = "ENG"; if (code === "HANJA") code = "HNJ";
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
          '<span><span class="k">REVIEW · TODAY</span><b>' + (ri.left ? '오늘 복습 ' + ri.done + ' / ' + ri.goal : ri.done ? '오늘 복습 끝 · ' + ri.done + '개' : '지금 복습할 단어 없음') + '</b>' +
          (ri.goal ? '<span class="segs mini">' + todaySegs(ri) + '</span>' : '') + '</span><span class="arrow" aria-hidden="true">→</span></a>'; })() +
        '<div class="toolbar">' +
          '<input class="search" type="search" placeholder="세트 ID, 제목, 단어로 검색" aria-label="검색" value="' + esc(f.q) + '">' +
          '<div class="opts filters-opts">' +
            '<div class="row" role="group" aria-label="난이도"><span class="lbl">LEVEL</span>' +
              ["ALL"].concat(levels).map(function (l) { return '<button class="chip' + (f.level === l ? ' on' : '') + '" data-level="' + l + '">' + (l === "ALL" ? "전체" : l + " · " + lvName(code, l)) + '</button>'; }).join("") + '</div>' +
            '<div class="row" role="group" aria-label="진행 상태"><span class="lbl">STATUS</span>' +
              [["ALL", "전체"], ["new", "NEW"], ["prog", "진행 중"], ["done", "완료"]].map(function (s) { return '<button class="chip' + (f.status === s[0] ? ' on' : '') + '" data-status="' + s[0] + '">' + s[1] + '</button>'; }).join("") + '</div>' +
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
        return s.words.some(function (w) { return [w.term, w.meaning].concat(w.alt || []).some(function (x) { return norm(x).indexOf(q) >= 0; }); });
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
            '<span class="pv' + (code === "HNJ" ? ' hanja' : '') + '">' + s.words.slice(0, code === "HNJ" ? 6 : 4).map(function (w) { return esc(w.term); }).join(code === "HNJ" ? " " : " · ") + '</span>' +
            '<span class="sub2"><span class="mono-id">' + s.id + '</span>' + (tail ? ' · ' + esc(tail) : '') + ' · TEST ' + st.testN + '/' + s.words.length + '</span>' +
            // 점: 흰색 = 끝까지 마친 TEST에서 답함(DONE 조건) · 회색 = 풀어 봤지만 아직 TEST에서는 안 답함 · 어두움 = 안 봄
            '<span class="dots" aria-label="TEST에서 답한 단어 ' + st.testN + '/' + s.words.length + ', 풀어 본 단어 ' + seen + '/' + s.words.length + '">' +
              s.words.map(function (w) { return '<i' + (st.testWords[w.id] ? ' class="t"' : seenW[w.id] ? ' class="on"' : '') + '></i>'; }).join("") + '</span>' +
          '</span>' +
          '<span class="status ' + st.status + '">' + STATUS_LABEL[st.status] + '</span></a>';
      });
      $("#sets").innerHTML = list.length ? html : '<div class="empty">조건에 맞는 세트가 없습니다.</div>';
    }
    draw();
    $(".search").addEventListener("input", function (e) { f.q = e.target.value; draw(); });
    app.querySelectorAll("[data-level]").forEach(function (b) { b.onclick = function () { f.level = b.dataset.level; viewSetList(code); }; });
    app.querySelectorAll("[data-status]").forEach(function (b) { b.onclick = function () { f.status = b.dataset.status; viewSetList(code); }; });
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
          '<div><div class="k">ATTEMPTS</div><div class="v">' + fmt(st.attempts) + '</div></div>' +
          '<div><div class="k">SESSIONS</div><div class="v">' + fmt(st.sessions) + '</div></div>' +
        '</div>' +
        '<p class="done-rule"><b>' + STATUS_LABEL[st.status] + '</b> · ' + (st.status === "done" ? '모든 단어를 TEST에서 답했습니다.' :
          'DONE까지 TEST에서 답한 단어 ' + st.testN + ' / ' + set.words.length + '<br><span class="dim">끝까지 마친 TEST 기준. 건너뛴 문제는 답이 아닙니다. 맞히지 않아도 답하면 됩니다.</span>') + '</p>' +
        (act ? '<div class="resume"><div><div class="eyebrow" style="margin:0">IN PROGRESS · ' + esc(act.mode) + '</div><div>' + esc(progressOf(act).text) + '</div></div>' +
          '<div class="btn-row"><button class="btn" id="discard">버리기</button><button class="btn solid" id="resume">이어 풀기</button></div></div>' : '') +
        '<div class="opts">' +
          '<div class="row"><span class="lbl">DIRECTION</span>' + dirs.map(function (d) { return '<button class="chip' + (dirOf(set.subject) === d[0] ? ' on' : '') + '" data-dir="' + d[0] + '">' + d[1] + '</button>'; }).join("") + '</div>' +
          '<div class="row"><span class="lbl">ORDER</span><button class="chip' + (setOpts.shuffle ? ' on' : '') + '" data-shuf="1">무작위</button><button class="chip' + (!setOpts.shuffle ? ' on' : '') + '" data-shuf="0">순서대로</button></div>' +
        '</div>' +
        '<div class="modes">' +
          '<button class="mode" data-mode="STUDY"><div class="t">STUDY</div><div class="d">' + (isH ? '한자와 훈음을' : '단어와 뜻을') + ' 확인합니다.<br>기록되지 않습니다.</div></button>' +
          '<button class="mode mode-start" data-mode="RECALL"><div class="t">RECALL</div><div class="d">보지 않고 떠올린 뒤 정답을 확인하고 스스로 채점합니다.</div></button>' +
          '<button class="mode mode-start" data-mode="TEST"><div class="t">TEST</div><div class="d">4지선다입니다.<br>끝난 뒤에 한꺼번에 채점합니다.</div></button>' +
          (function () { var n = reviewInfo(set.subject, set.id).due.length;
            return '<a class="mode" href="#/review/' + set.subject.toLowerCase() + '/' + set.id + '"><div class="t">REVIEW' + (n ? ' <span class="due-badge">' + n + '</span>' : '') + '</div><div class="d">' +
              (n ? '이 세트에서 지금 복습할 단어 ' + n + '개' : '이 세트는 지금 복습할 단어가 없습니다.') + '</div></a>'; })() +
        '</div>' +
        '<div id="study"></div>' +
        // 휴대폰: 엄지가 닿는 하단 고정 시작 바 (목록의 RECALL·TEST 칸은 휴대폰에서 숨김)
        '<div class="startbar" role="group" aria-label="시작">' +
          '<button class="sb" data-mode="RECALL"><b>RECALL 시작</b><span>떠올리고 스스로 채점</span></button>' +
          '<button class="sb solid" data-mode="TEST"><b>TEST 시작</b><span>4지선다 · 끝나고 채점</span></button>' +
        '</div>' +
        '<p class="sub dim" style="margin-top:32px">출처: ' + esc(set.source) + ' · v' + set.version + '</p>' +
      '</div>';

    // 방향·순서를 바꿔도 화면을 다시 그리지 않는다 (펼친 STUDY 목록과 스크롤 위치 유지)
    app.querySelectorAll("[data-dir]").forEach(function (b) { b.onclick = function () {
      setDir(set.subject, b.dataset.dir);
      app.querySelectorAll("[data-dir]").forEach(function (x) { x.classList.toggle("on", x === b); });
    }; });
    app.querySelectorAll("[data-shuf]").forEach(function (b) { b.onclick = function () {
      setOpts.shuffle = b.dataset.shuf === "1"; saveOpts();
      app.querySelectorAll("[data-shuf]").forEach(function (x) { x.classList.toggle("on", x === b); });
    }; });
    app.querySelectorAll("[data-mode]").forEach(function (b) {
      b.onclick = function () {
        var mode = b.dataset.mode;
        if (mode === "STUDY") { drawStudy(set); return; }
        var cur = state.active[id];
        if (cur) {
          ask({
            lines: ["진행 중인 " + cur.mode + " 세션이 있습니다.", mode === cur.mode ? "처음부터 새로 시작할까요?" : mode + "로 이동할까요?"],
            note: progressOf(cur).note,
            confirm: mode === cur.mode ? "새로 시작" : "이동",
            onConfirm: function () { delete state.active[id]; persist(); startSession(set, mode); }
          });
          return;
        }
        startSession(set, mode);
      };
    });
    if (act) {
      $("#resume").onclick = function () { state.ui.play = act; go("#/play"); };
      $("#discard").onclick = function () { askDiscard(act, function () { delete state.active[id]; persist(); viewSet(id); }); };
    }
  }
  function drawStudy(set) {
    var isH = set.subject === "HNJ";
    $("#study").innerHTML = '<hr><p class="eyebrow">STUDY</p><div class="wordlist">' + set.words.map(function (w) {
      return '<div class="w"><div class="term ' + (isH ? "hanja" : "en") + '">' + esc(w.term) + '</div><div class="mean">' + esc(w.meaning) + (w.alt ? ' <span class="dim">· ' + esc(w.alt.join(" · ")) + '</span>' : '') + '</div></div>';
    }).join("") + '</div>';
    $("#study").scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }

  // 진행 중 세션이 어디까지 왔는지: 답한 수·건너뛴 수를 나눠서
  function progressOf(cur) {
    var ids = Object.create(null); (cur.recordIds || []).forEach(function (x) { ids[x] = 1; });
    var ans = 0, sk = 0; state.records.forEach(function (r) { if (ids[r.id]) { if (isAttempt(r)) ans++; else sk++; } });
    var total = cur.queue ? cur.queue.length : 0, at = +cur.index || 0;
    return { answered: ans, skipped: sk, at: at, total: total, left: Math.max(0, total - at),
      text: at + " / " + total + "에서 멈춤 · 답 " + ans + (sk ? " · 건너뜀 " + sk : ""),
      note: "지금까지 답한 " + ans + "문제" + (sk ? "와 건너뛴 " + sk + "문제" : "") + "는 기록에 남습니다.\n남은 " + Math.max(0, total - at) + "문제는 이어서 풀 수 없게 됩니다." };
  }
  // 진행 중 세션 버리기 (세트 화면·복습 화면 공통 문구)
  function askDiscard(cur, then) {
    ask({ lines: ["진행 중인 " + cur.mode + " 세션을 버릴까요?"],
      note: progressOf(cur).note,
      confirm: "버리기", onConfirm: then });
  }
  function confirmActive(key, target, go2) {
    var cur = state.active[key];
    if (!cur) return go2();
    ask({
      lines: ["진행 중인 " + cur.mode + " 세션이 있습니다.", target + "로 이동할까요?"],
      note: progressOf(cur).note,
      confirm: "이동",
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
      index: 0, recordIds: [], startedAt: new Date().toISOString()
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
      index: 0, recordIds: [], startedAt: new Date().toISOString()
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
    state.records.push(r); markDirty("records", r); s.recordIds.push(r.id);
    s.index++; persist();
  }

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
    persist(); save("playing", null);
    scheduleSync(1500);
    setKeys(null); go("#/result/" + s.id, true);   // 뒤로가기 시 끝난 문제 화면이 아니라 세트 화면으로
  }

  /* ── PLAY ────────────────────────────────────────────── */
  var keyHandler = null;
  // inKey: 지금 처리 중인 입력이 키보드에서 왔는지 (입력 잠금 시간을 키보드·클릭에 따로 쓰기 위해)
  var inKey = false;
  function setKeys(fn) {
    if (keyHandler) document.removeEventListener("keydown", keyHandler);
    keyHandler = fn ? function (e) { inKey = true; try { fn(e); } finally { inKey = false; } } : null;
    if (keyHandler) document.addEventListener("keydown", keyHandler);
  }
  window.addEventListener("hashchange", function () { if (!/^#\/play/.test(location.hash)) setKeys(null); });
  // 한 문제도 지나지 않고 풀이 화면을 떠난 세션은 남기지 않는다 (IN PROGRESS · 0 / 10 방지)
  function dropEmptySession(s) {
    if (!s || (+s.index || 0) > 0 || (s.recordIds || []).length) return;
    var k = s.review ? reviewKey(s.review.subject, s.review.setId) : s.setId;
    if (state.active[k] === s) { delete state.active[k]; persist(); }
    save("playing", null);
  }

  function viewPlay() {
    var s = state.ui.play;
    if (!s) { var k = load("playing", null); if (k && state.active[k]) s = state.ui.play = state.active[k]; }   // 새로고침해도 이어서
    if (s) save("playing", s.review ? reviewKey(s.review.subject, s.review.setId) : s.setId);
    if (!s) { location.hash = "#/problems"; return; }
    if (s.index >= s.queue.length) { finishSession(s); return; }
    var p = s.queue[s.index], t0 = performance.now(), revealed = false, busy = false;
    // 새 문제가 뜬 직후 잠깐은 입력을 받지 않는다: 앞 문제에서 연달아 누른 키·두 번 탭이
    // 아직 보지도 못한 다음 문제에 적용되지 않도록 (등장 애니메이션 시간과 맞춤)
    // 앞 문제에서 이어진 입력(두 번 탭, 연달아 누른 키)이 새 문제에 적용되지 않게 아주 잠깐만 막는다.
    // 너무 길면 빠르게 푸는 사람에게 버튼이 먹통처럼 느껴지므로 짧게: 탭 0.12초, 키 0.25초. (TEST·RECALL·건너뛰기 모두)
    var T = window.PA_INPUT_LOCK_MS;   // 자동 테스트에서만 바꿈
    var LOCK_KEY = typeof T === "number" ? T : 250, LOCK_PTR = typeof T === "number" ? T : 120;
    function ready() { return performance.now() - t0 >= (inKey ? LOCK_KEY : LOCK_PTR); }

    app.innerHTML =
      '<div class="wrap play">' +
        '<div>' +
          '<div class="play-head"><span class="mono-id">' + esc(s.label || s.setId) + ' · ' + s.mode + '</span>' +
          '<span class="qno"><b>' + String(s.index + 1).padStart(2, "0") + '</b><span> / ' + String(s.queue.length).padStart(2, "0") + '</span></span></div>' +
          '<div class="segs" aria-hidden="true">' + s.queue.map(function (_, i) { return '<i class="' + (i < s.index ? "done" : i === s.index ? "cur" : "") + '"></i>'; }).join("") + '</div>' +
        '</div>' +
        '<div class="stage enter" id="stage"></div>' +
        '<div class="play-foot"><button class="btn" id="quit">중단하고 나가기</button><button class="btn" id="skip">건너뛰기 <span class="key">Esc</span></button></div>' +
      '</div>';

    var stage = $("#stage");
    var promptCls = "prompt " + (p.promptKind === "hanja" ? "hanja" : p.promptKind === "ko" ? "ko" : "en");
    $("#quit").onclick = function () { setKeys(null); location.hash = s.review ? reviewHref(s.review) : "#/set/" + s.setId; };
    function next() {
      // 화면을 이미 떠났거나 다른 세션으로 바뀌었으면 늦게 도착한 전환은 버린다
      if (state.ui.play !== s || !/^#\/play/.test(location.hash)) return;
      setKeys(null); viewPlay();
    }
    function elapsed() { return Math.round(performance.now() - t0); }
    $("#skip").onclick = function () { if (busy || !ready()) return; busy = true; addRecord(s, p, null, "skipped", elapsed()); next(); };

    if (s.mode === "RECALL") {
      // 터치 기기의 입력 모드: 한 번 켜면 끌 때까지 유지 (정답 확인은 끄지 않음)
      var typing = !TOUCH || !!state.prefs.recallTyping;
      stage.innerHTML =
        '<div class="' + promptCls + '">' + esc(p.prompt) + '</div>' +
        '<div class="ask">' + esc(p.ask) + '</div>' +
        '<div class="input-wrap" id="iw"' + (typing ? '' : ' hidden') + '>' +
          '<input class="answer-input" id="ans" maxlength="60" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="done" placeholder="' + (TOUCH ? '답 입력' : '입력은 선택 — 떠올리기만 해도 됩니다') + '" aria-label="답 입력">' +
          (TOUCH ? '<button class="input-off" id="typeoff" aria-label="입력 끄기">입력 끄기</button>' : '') +
        '</div>' +
        (TOUCH ? '<button class="linklike" id="typeit"' + (typing ? ' hidden' : '') + '>직접 입력하기</button>' : '') +
        '<div class="btn-row" style="margin-top:24px" id="act"><button class="btn solid" id="reveal">정답 확인 <span class="key">Enter</span></button></div>';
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
        ["#typeoff", "#reveal", "#skip", "#quit"].forEach(function (sel) {
          var el = $(sel);
          el.addEventListener("pointerdown", function (e) { if (document.activeElement === input) e.preventDefault(); });
          el.addEventListener("mousedown", function (e) { if (document.activeElement === input) e.preventDefault(); });
        });
      }
      if (typing) input.focus();
      var reveal = function () {
        if (revealed || busy || !ready()) return; revealed = true;
        var typed = input.value.trim();
        var match = typed && p.accepted.some(function (a) { return norm(a) === norm(typed) || (core(a) && core(a) === norm(typed)); });
        input.disabled = true; var tb = $("#typeit"); if (tb) tb.hidden = true; var to = $("#typeoff"); if (to) to.hidden = true;
        $("#act").outerHTML =
          '<div class="reveal">' +
            '<div class="k">ANSWER</div><div class="a ' + (p.answerKind === "hanja" ? "hanja" : "") + '">' + esc(p.answer) + '</div>' +
            (p.accepted.length > 1 ? '<div class="sub">허용: ' + esc(p.accepted.slice(1).join(", ")) + '</div>' : '') +
            (typed ? '<div class="match">' + (match ? '입력한 답이 정답 표기와 일치합니다.' : '입력한 답이 정답 표기와 다릅니다.<br>의미가 맞다면 맞음을 고르세요.') + '</div>' : '') +
            '<div class="btn-row" style="justify-content:center;margin-top:24px">' +
              '<button class="btn" id="wrong">틀림 <span class="key">2</span></button>' +
              '<button class="btn" id="right">맞음 <span class="key">1</span></button>' +
            '</div>' +
          '</div>';
        var ms = elapsed();
        $("#right").onclick = function () { if (busy) return; busy = true; addRecord(s, p, typed || null, "correct", ms); next(); };
        $("#wrong").onclick = function () { if (busy) return; busy = true; addRecord(s, p, typed || null, "wrong", ms); next(); };
        // Enter로 바로 채점되지 않게: 입력한 답이 맞을 때만 "맞음"에, 다를 때는 "틀림"에 포커스. 입력이 없으면 어느 쪽에도 두지 않는다.
        if (typed && match) $("#right").focus();
        else if (typed) $("#wrong").focus();
        else { var rv = app.querySelector(".reveal"); if (rv) { rv.tabIndex = -1; rv.focus({ preventScroll: true }); } }
        revealedAt = performance.now();
      };
      var revealedAt = 0;
      $("#reveal").onclick = reveal;
      setKeys(function (e) {
        if (e.isComposing || e.repeat) return;
        // 처리한 키는 preventDefault: 채점 키(1·2)가 다음 문제 입력칸에 글자로 들어가지 않게
        if (!revealed && e.key === "Enter") { e.preventDefault(); reveal(); }
        else if (revealed && e.key === "Enter" && performance.now() - revealedAt < 300) e.preventDefault();   // 정답 확인 Enter가 이어져 바로 채점되지 않게
        else if (revealed && e.key === "1") { e.preventDefault(); $("#right").click(); }
        else if (revealed && e.key === "2") { e.preventDefault(); $("#wrong").click(); }
        // 건너뛰기: Esc. S는 입력칸이 없을 때만(영어 답이 s로 시작할 수 있으므로)
        else if (!revealed && e.key === "Escape") { e.preventDefault(); $("#skip").click(); }
        else if (!revealed && $("#iw").hidden && (e.key === "s" || e.key === "S")) { e.preventDefault(); $("#skip").click(); }
      });
    } else { // TEST
      stage.innerHTML =
        '<div class="' + promptCls + '">' + esc(p.prompt) + '</div>' +
        '<div class="ask">' + esc(String(p.ask).replace("떠올리세요", "고르세요")) + '</div>' +
        '<div class="choices">' + p.choices.map(function (c, i) {
          return '<button class="choice ' + (p.answerKind === "hanja" ? "hanja" : "") + '" data-i="' + i + '"><span class="n">' + (i + 1) + '</span><span>' + esc(c) + '</span></button>';
        }).join("") + '</div>';
      var pick = function (i) {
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
      });
    }
  }

  /* ── RESULT ──────────────────────────────────────────── */
  function viewResult(id) {
    var sum = mine().s.filter(function (s) { return s.id === id; })[0];
    if (!sum) { viewNotFound("결과를 찾을 수 없습니다.\n이 기기·이 계정의 기록이 아니거나 지워진 결과입니다."); return; }
    var L = lifetime(), recs = mine().r.filter(function (r) { return r.sessionId === id; });
    var wrong = recs.filter(function (r) { return r.result !== "correct"; });
    var before = L.attempts - sum.attempts;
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
          '<h1 class="h1">SESSION COMPLETE</h1>' + (sum.retryOf ? '<p class="sub" style="margin:8px 0 0">오답 다시 풀기</p>' : '') +
          '<div class="plus">+' + fmt(sum.attempts) + '</div>' +
          '<div class="sub">새로운 문제 풀이 기록</div>' +
        '</div>' +
        (toTest.length ? '<div class="totest"><p class="sub">RECALL은 떠올리는 연습이라 복습 단계가 올라가지 않습니다.<br>같은 단어를 TEST로 확인하세요.</p>' +
          '<button class="btn solid" id="totest">TEST로 확인 · ' + toTest.length + '개</button></div>' : '') +
        '<div class="stats">' +
          '<div><div class="k">CORRECT</div><div class="v">' + sum.correct + ' <small>/ ' + sum.attempts + '</small></div></div>' +
          '<div><div class="k">SPEED</div><div class="v">' + (sp.score == null ? '—' : sp.score) + '</div>' +
            (sum.mode !== "TEST" ? '<div class="stat-note">RECALL은 스스로 채점이라 속도 점수를 매기지 않습니다</div>' :
            (sp.avgMs != null ? '<div class="stat-note">정답 평균 ' + (sp.avgMs / 1000).toFixed(1) + '초</div>' : '') +
            '<div class="stat-note nw"><span>정답 1.5초↓ 100</span> · <span>10초↑ 0</span> · <span>오답 0</span></div>') + '</div>' +
          '<div><div class="k">SKIPPED</div><div class="v">' + sum.skipped + '</div></div>' +
        '</div>' +
        '<div class="lifetime-block">' +
          '<p class="eyebrow">LIFETIME RECORD</p>' +
          '<div class="big-num">' + fmt(L.attempts) + '</div>' +
          '<div class="sub">누적 문제 풀이</div>' +
          '<canvas class="grid-canvas" id="grid" aria-label="기존 기록 ' + before + '개와 이번 기록 ' + sum.attempts + '개"></canvas>' +
          '<div class="legend"><span><i style="background:#3a3a3a"></i>기존 ' + fmt(before) + '</span><span><i style="background:#fff"></i>이번 ' + fmt(sum.attempts) + '</span></div>' +
        '</div>' +
        (wrong.length ? '<div class="review"><p class="eyebrow">다시 볼 문제 ' + wrong.length + '</p>' +
          '<div class="r head"><span>QUESTION</span><span>ANSWER</span><span class="c3">YOURS</span></div>' +
          wrong.map(function (r) {
            return '<div class="r"><span class="' + (isH && r.dir === "F" ? "hanja" : "") + '">' + esc(r.prompt) + '</span><span class="' + (isH && r.dir === "R" ? "hanja" : "") + '">' + esc(r.answer) + '</span>' +
              '<span class="c3 ' + (r.result === "wrong" ? "x" : "dim") + '">' + (r.result === "skipped" ? "미응답" : esc(r.userAnswer || "—")) + '</span></div>';
          }).join("") + '</div>' : '') +
        '<div class="btn-row result-actions">' +
          (wrong.length ? '<button class="btn' + (toTest.length ? '' : ' solid') + '" id="retry">' + (function () {
            var sk = wrong.filter(function (r) { return r.result === "skipped"; }).length, wr = wrong.length - sk;
            return sk ? '다시 풀기 · 틀림 ' + wr + ' · 건너뜀 ' + sk : '오답만 다시 풀기 · ' + wr;
          })() + '</button>' : '') +
          (nx ? '<a class="btn' + (wrong.length ? '' : ' solid') + '" href="#/set/' + nx.id + '">다음 세트 · ' + nx.id + '</a>' : '') +
          (rv ? '<a class="btn' + (wrong.length || toTest.length ? '' : ' solid') + '" href="' + reviewHref(rv) + '">' + (leftDue ? (rv.setId ? '남은 복습 ' : '오늘 남은 복습 ') + leftDue + '개' : rv.setId ? 'REVIEW로 돌아가기' : '오늘 복습 끝 · 돌아가기') + '</a>'
              : '<a class="btn" href="#/set/' + esc(sum.setId) + '">세트로 돌아가기</a>') +
          '<a class="btn" href="#/record">전체 기록 보기</a></div>' +
        backupNote() +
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
          lines: ["이 세트에 진행 중인 " + cur.mode + " 세션이 있습니다.", "다시 풀기로 이동할까요?"],
          note: progressOf(cur).note,
          confirm: "이동",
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
    if (!SUBJECT[subject] || (setId && !SETS[setId])) { viewNotFound("없는 복습 주소입니다."); return; }
    var ri = reviewInfo(subject, setId), key = reviewKey(subject, setId), act = state.active[key];
    // 오늘 목표가 남았으면 그만큼(최대 REVIEW_MAX), 목표를 채웠으면 원할 때만 "더 하기"
    var more = !ri.left && ri.due.length > 0;
    var n = Math.min(ri.left || ri.due.length, REVIEW_MAX), isH = subject === "HNJ";
    var ids = ri.due.slice(0, n).map(function (x) { return x.id; });
    var maxBox = Math.max.apply(null, ri.boxes.concat([1]));
    var BOX_LABEL = ["바로", "1일", "3일", "7일", "14일", "30일"];

    app.innerHTML =
      '<div class="wrap has-startbar">' +
        '<p class="eyebrow"><a href="#/problems/' + subject.toLowerCase() + '">' + SUBJECT[subject].name + '</a>' + (setId ? ' / <a href="#/set/' + setId + '">' + setId + '</a>' : '') + '</p>' +
        '<h1 class="h1">REVIEW</h1>' +
        '<div class="rv-hero">' +
          (setId
            ? '<div class="big-num">' + ri.due.length + '</div><div class="sub">이 세트에서 지금 복습할 단어</div>'
            : '<div class="big-num">' + (ri.left ? ri.left : ri.done ? '끝' : 0) + '</div>' +
              '<div class="sub">' + (ri.left ? '오늘 남은 복습 · ' + ri.done + ' / ' + ri.goal + ' 완료' : ri.done ? '오늘 복습 목표를 채웠습니다 · ' + ri.done + '개' : '오늘 복습할 단어') + '</div>' +
              (ri.goal ? '<div class="segs rv-segs">' + todaySegs(ri) + '</div>' : '') +
              (ri.recalled ? '<div class="sub rv-extra rv-rc">RECALL로 떠올려 본 단어 ' + ri.recalled + '개 · TEST로 확인해야 올라갑니다.</div>' : '') +
              (ri.extra > 0 ? '<div class="sub rv-extra">' + (ri.left ? '그 밖의 ' + ri.extra + '개는 내일부터 약한 단어 먼저 나옵니다.' : '밀린 ' + ri.extra + '개는 내일 약한 단어부터 나옵니다.<br>더 하고 싶으면 아래에서 더 할 수 있어요.') + '</div>' : '')) +
        '</div>' +
        '<div class="kv">' +
          '<div><div class="k">TOMORROW</div><div class="v">' + ri.tomorrow + '</div></div>' +
          '<div><div class="k">7 DAYS</div><div class="v">' + ri.week + '</div></div>' +
          '<div><div class="k">IN REVIEW</div><div class="v">' + ri.seen + '</div><div class="stat-note">건너뛴 단어 포함</div></div>' +
        '</div>' +
        (act ? '<div class="resume"><div><div class="eyebrow" style="margin:0">IN PROGRESS · ' + esc(act.mode) + '</div><div>' + esc(progressOf(act).text) + '</div></div>' +
          '<div class="btn-row"><button class="btn" id="discard">버리기</button><button class="btn solid" id="resume">이어 풀기</button></div></div>' : '') +
        '<section class="rec-sec">' +
          '<p class="eyebrow">BOXES · 다음 복습까지의 간격</p>' +
          '<div class="boxes">' + ri.boxes.map(function (c, i) {
            return '<div class="bx"><div class="bar"><i style="height:' + Math.round(c / maxBox * 100) + '%"></i></div><div class="n">' + c + '</div><div class="l">' + BOX_LABEL[i] + '</div></div>';
          }).join("") + '</div>' +
          '<p class="sub" style="margin:16px 0 0">TEST에서 맞히면 오른쪽 상자로 한 칸 올라갑니다.<br>RECALL은 떠올리는 연습이라 맞혀도 올라가지 않습니다. 이어서 TEST로 확인하세요.<br>틀리면 두 칸 내려가고 내일 다시 나옵니다. 맨 왼쪽에서 틀리면 바로 다시 나옵니다.<br>건너뛰면 상자는 그대로이고, 오늘 목록 맨 뒤로 갑니다.<br>복습할 때가 되기 전에 또 맞힌 것은 올라가지 않습니다.<br>과목 전체 복습은 하루 TEST ' + REVIEW_DAILY + '개가 목표입니다.</p>' +
        '</section>' +
        (ri.due.length ? '<section class="rec-sec"><p class="eyebrow">' + (more ? '더 하기 ' : '이번 복습 ') + n + '개</p><div class="wall rv-words">' +
          ids.map(function (id) { return '<button type="button" class="' + (isH ? "hanja w-item" : "w-item") + '" data-word="' + esc(id) + '" aria-label="' + esc(WORDS[id].term) + ' 풀이 이력">' + esc(WORDS[id].term) + '</button>'; }).join("") + '</div></section>'
          : '<div class="empty">' + (ri.seen ? '지금은 복습할 단어가 없습니다.<br>' + (ri.tomorrow ? '내일 ' + ri.tomorrow + '개가 돌아옵니다.' : '') : '아직 푼 단어가 없습니다.<br>세트를 먼저 풀면 여기에 복습할 단어가 쌓입니다.') + '</div>') +
        '<div class="opts" style="margin-top:24px"><div class="row"><span class="lbl">DIRECTION</span>' +
          [["F", isH ? "한자 → 훈음" : "영어 → 뜻"], ["R", isH ? "훈음 → 한자" : "뜻 → 영어"], ["mix", "혼합"]].map(function (d) { return '<button class="chip' + (dirOf(subject) === d[0] ? ' on' : '') + '" data-dir="' + d[0] + '">' + d[1] + '</button>'; }).join("") + '</div></div>' +
        '<div class="modes rv-modes">' +
          '<button class="mode mode-start" data-rmode="RECALL"' + (n ? '' : ' disabled') + '><div class="t">RECALL</div><div class="d">떠올리고 스스로 채점</div></button>' +
          '<button class="mode mode-start" data-rmode="TEST"' + (n ? '' : ' disabled') + '><div class="t">TEST</div><div class="d">4지선다 · 끝나고 채점</div></button>' +
        '</div>' +
        '<div class="startbar" role="group" aria-label="복습 시작">' +
          '<button class="sb" data-rmode="RECALL"' + (n ? '' : ' disabled') + '><b>RECALL ' + (more ? '더 하기' : '복습') + '</b><span>' + (n ? n + '개' : '복습할 단어 없음') + '</span></button>' +
          '<button class="sb solid" data-rmode="TEST"' + (n ? '' : ' disabled') + '><b>TEST ' + (more ? '더 하기' : '복습') + '</b><span>' + (n ? n + '개' : '복습할 단어 없음') + '</span></button>' +
        '</div>' +
      '</div>';

    app.querySelectorAll("[data-dir]").forEach(function (b) { b.onclick = function () {
      setDir(subject, b.dataset.dir);
      app.querySelectorAll("[data-dir]").forEach(function (x) { x.classList.toggle("on", x === b); });
    }; });
    app.querySelectorAll(".rv-words [data-word]").forEach(function (b) { b.onclick = function () { openWordSheet(b.dataset.word); }; });
    app.querySelectorAll("[data-rmode]").forEach(function (b) {
      b.onclick = function () { var m = b.dataset.rmode; confirmActive(key, m + " 복습", function () { startReview(subject, setId, m, ids); }); };
    });
    if (act) {
      $("#resume").onclick = function () { state.ui.play = act; go("#/play"); };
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
  var TERMS_VERSION = "2026-12-16";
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
    document.querySelectorAll("[data-nav]").forEach(function (x) { x.classList.toggle("on", x.getAttribute("data-nav") === h); });
  }
  // 테스트 기간: 나이 확인·약관 동의 절차를 끈다 (CFG.requireConsent = true로 다시 켬)
  var REQUIRE_CONSENT = CFG.requireConsent === true;
  function consentOk(u) {
    if (!REQUIRE_CONSENT) return true; var m = (u && u.user_metadata) || {}; return m.age_14plus === true && !!m.terms_agreed_at; }
  function cleanAuthUrl() {   // 로그인 후 주소에 남은 ?code= 등을 지운다
    if (/[?&](code|error)=/.test(location.search)) history.replaceState(null, "", location.pathname + (location.hash || "#/"));
  }
  function onSignedIn(u) {
    authUser = u; navAuth(); cleanAuthUrl();
    // 가입 화면에서 방금(10분 안) 나이 확인·약관 동의를 하고 구글로 넘어온 경우에만 그 동의를 계정에 적는다. 한 번 쓰면 지운다.
    var pending = null; try { pending = JSON.parse(sessionStorage.getItem("pa.pendingConsent") || "null"); sessionStorage.removeItem("pa.pendingConsent"); } catch (e) {}
    var fresh = pending && typeof pending.at === "string" && Date.now() - Date.parse(pending.at) < 600000 && Date.now() >= Date.parse(pending.at);
    if (!consentOk(u) && fresh && pending.age14 === true && pending.terms === true) {
      sb.auth.updateUser({ data: { age_14plus: true, terms_agreed_at: pending.at, terms_version: TERMS_VERSION } })
        .then(function (r) { if (r.data && r.data.user) authUser = r.data.user; afterLogin(); });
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
  var authInitDone, authInit = new Promise(function (res) { authInitDone = res; setTimeout(res, 1500); });
  if (sb) {
    sb.auth.onAuthStateChange(function (event, session) { whenReady.then(function () {
      var u = session ? session.user : null;
      if (event === "SIGNED_IN" && u && (!authUser || authUser.id !== u.id)) { setTimeout(function () { onSignedIn(u); }, 0); return; }
      if (event === "SIGNED_OUT") {   // 세션 만료·다른 탭 로그아웃 등: 서버에 올라간 이 계정 기록은 이 기기에서 지운다
        var was = authUser ? authUser.id : null; authUser = null; navAuth();
        (was ? forgetAccountHere(was) : Promise.resolve()).then(route); return;
      }
      if (u) { authUser = u; navAuth(); }
    }); });
    sb.auth.getSession().then(function (r) { return whenReady.then(function () { return r; }); }).then(function (r) {
      authReady = true;
      var u = r.data && r.data.session ? r.data.session.user : null;
      if (u && !authUser) onSignedIn(u); else navAuth();
      authInitDone();
      if (/^#\/(login|register|account)/.test(location.hash)) route();
    }).catch(function () { authReady = true; authInitDone(); route(); });
  } else { authReady = true; authInitDone(); }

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
      var sc = document.createElement("script"); sc.src = "https://accounts.google.com/gsi/client"; sc.async = true;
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
      (sb ? '' : '<div class="notice">로그인 서비스를 불러오지 못했습니다.<br>인터넷 연결을 확인한 뒤 새로고침해 주세요.</div>');
  }
  function consentData() {
    return REQUIRE_CONSENT ? { age_14plus: true, terms_agreed_at: new Date().toISOString(), terms_version: TERMS_VERSION } : {};
  }

  /* LOGIN */
  function viewLogin(step) {
    if (step === "consent") return viewConsent();
    if (authUser && consentOk(authUser)) { location.hash = "#/account"; return; }
    var L = loginState, P = CFG.providers || {};
    app.innerHTML = authHead("LOGIN", "로그인하지 않아도 모든 기능을 쓸 수 있습니다.<br>계정은 기록을 저장하고 여러 기기에서 이어 쓰기 위한 것입니다.") +
      '<section class="rec-sec">' + (P.email ? '<form id="f-login" class="auth-form" novalidate>' +
        '<label class="fld"><span>이메일</span><input type="email" id="l-email" autocomplete="email" inputmode="email" maxlength="254" value="' + esc(L.email) + '" required></label>' +
        '<label class="fld"><span>비밀번호</span><input type="password" id="l-pw" autocomplete="current-password" maxlength="72" required></label>' +
        '<p class="form-err" id="l-err" role="alert"></p>' +
        '<button class="btn solid login-btn" type="submit"' + (sb ? '' : ' disabled') + '>로그인</button>' +
      '</form>' : '') +
      (P.google ? (P.email ? '<div class="or">또는</div>' : '') + '<div class="gsi-box" id="gsi-login"></div>' : '') +
      '</section>' +
      '<p class="switch">처음인가요? <a href="#/register">REGISTER · 가입하기</a></p>' +
      (P.email ? '<p class="sub">비밀번호를 잊었다면 지금은 운영자에게 문의해 주세요.</p>' : '<p class="sub">계정은 구글 계정으로만 만들고 로그인합니다.</p>') + '</div>';
    mountGoogle($("#gsi-login"), false);   // 로그인 화면에서는 동의를 받지 않았으므로 기록하지 않는다. 새 계정이면 동의 화면으로 간다.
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
    if (authUser && consentOk(authUser)) { location.hash = "#/account"; return; }
    var L = loginState, R = regState, P = CFG.providers || {};
    var html = authHead("REGISTER", P.email ? "이메일로 계정을 만들거나 구글 계정으로 바로 시작할 수 있습니다." : "구글 계정으로 시작합니다.<br>비밀번호를 따로 만들지 않습니다.");
    var ready = true;
    if (REQUIRE_CONSENT) {   // 정식 공개 때 다시 켜는 나이 확인·약관 동의
      html += '<section class="rec-sec"><p class="eyebrow">나이 확인</p><div class="opts"><div class="row">' +
        '<button class="chip' + (R.age === "14+" ? ' on' : '') + '" data-age="14+">만 14세 이상</button>' +
        '<button class="chip' + (R.age === "u14" ? ' on' : '') + '" data-age="u14">만 14세 미만</button></div></div></section>';
      if (R.age === "u14") { app.innerHTML = html + '<section class="rec-sec"><p>만 14세 미만은 보호자 동의 절차가 준비되면 가입할 수 있습니다.</p><a class="btn solid" href="#/problems">로그인 없이 공부하기</a></section></div>'; bindReg(); return; }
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
      '<p class="switch">이미 계정이 있나요? <a href="#/login">LOGIN · 로그인</a></p>' +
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
    function bindReg() {
      app.querySelectorAll("[data-age]").forEach(function (b) { b.onclick = function () { R.age = b.dataset.age; viewRegister(); }; });
      var t = $("#terms"); if (t) t.onchange = function () { var em = $("#s-email"); if (em) L.email = em.value; R.terms = t.checked; viewRegister(); };
    }
  }

  // 로그인은 됐지만 동의 기록이 없는 경우 (다른 경로로 들어온 경우)
  function viewConsent() {
    if (!authUser) { location.hash = "#/login"; return; }
    var agreed = false;
    app.innerHTML = '<div class="wrap narrow"><p class="eyebrow">ACCOUNT</p><h1 class="h1">확인이 필요합니다</h1>' +
      '<p class="sub" style="margin-top:12px">계정을 쓰기 전에 두 가지를 확인해 주세요.</p>' +
      '<section class="rec-sec">' +
        '<label class="check"><input type="checkbox" id="c-age"><span>만 14세 이상입니다.</span></label>' +
        '<label class="check"><input type="checkbox" id="c-terms"><span><a href="terms.html" target="_blank" rel="noopener">이용약관</a>과 <a href="privacy.html" target="_blank" rel="noopener">개인정보 수집·이용</a>에 동의합니다.</span></label>' +
        '<div class="btn-row" style="margin-top:20px"><button class="btn" id="c-no">만 14세 미만이에요</button><button class="btn solid" id="c-ok" disabled>확인</button></div>' +
      '</section></div>';
    var upd = function () { agreed = $("#c-age").checked && $("#c-terms").checked; $("#c-ok").disabled = !agreed; };
    $("#c-age").onchange = upd; $("#c-terms").onchange = upd;
    $("#c-ok").onclick = function () {
      sb.auth.updateUser({ data: { age_14plus: true, terms_agreed_at: new Date().toISOString(), terms_version: TERMS_VERSION } }).then(function (r) {
        if (r.error) { toast("저장하지 못했습니다.\n다시 시도해 주세요."); return; }
        authUser = r.data.user; go("#/account", true);
        setTimeout(function () { claimThenSync(); }, 300);
      });
    };
    $("#c-no").onclick = function () {
      // 동의를 받을 수 없으므로 방금 만들어진 계정을 지우고 나간다 (이메일 등 계정 정보를 남기지 않음)
      deleteMyAccount(false).then(function () { loginState.age = "u14"; go("#/login", true); });
    };
  }

  function viewAccount() {
    if (!authReady) { app.innerHTML = '<div class="wrap narrow"><p class="sub">불러오는 중…</p></div>'; return; }
    if (!authUser) { location.hash = "#/login"; return; }
    if (!consentOk(authUser)) { location.hash = "#/login/consent"; return; }
    var u = authUser, m = u.user_metadata || {}, prov = (u.app_metadata && u.app_metadata.provider) || "";
    app.innerHTML = '<div class="wrap narrow"><p class="eyebrow">ACCOUNT</p><h1 class="h1">계정</h1>' +
      '<div class="kv acc-kv">' +
        '<div><div class="k">LOGIN</div><div class="v sm">' + esc(prov === "google" ? "구글" : prov === "kakao" ? "카카오" : prov === "email" ? "이메일" : prov || "—") + '</div></div>' +
        '<div><div class="k">SINCE</div><div class="v sm">' + esc(new Date(u.created_at).toLocaleDateString("ko-KR")) + '</div></div>' +
      '</div>' +
      '<p style="margin:0">' + esc(m.full_name || m.name || "") + '</p>' +
      '<p class="sub" style="margin:4px 0 0">' + esc(u.email || "이메일 없음") + '</p>' +
      '<section class="rec-sec"><p class="eyebrow">SYNC · 기록 동기화</p><div id="sync-box"></div></section>' +
      '<section class="rec-sec"><div class="btn-row"><button class="btn" id="logout">로그아웃</button></div>' +
        '<p class="sub" style="margin:12px 0 0">로그아웃하면 이 계정의 기록은 이 기기에서 지워지고, 다시 로그인하면 서버에서 돌아옵니다.</p></section>' +
      '<section class="rec-sec"><p class="eyebrow">회원 탈퇴</p><p class="sub" style="margin:0 0 12px">계정과 서버에 저장된 학습 기록을 모두 지웁니다. 되돌릴 수 없습니다.</p>' +
        '<div class="btn-row"><button class="btn danger" id="delete-account">회원 탈퇴</button></div></section>' +
      '<p class="sub"><a href="privacy.html">개인정보처리방침</a> · <a href="terms.html">이용약관</a></p>' +
      '</div>';
    drawSyncBox();
    $("#delete-account").onclick = function () {
      ask({ lines: ["회원 탈퇴할까요?"], note: "계정과 서버에 저장된 학습 기록이 모두 지워집니다.\n이 기기에 있는 이 계정 기록도 지웁니다.\n되돌릴 수 없습니다.", confirm: "탈퇴",
        onConfirm: function () {
          setTimeout(function () {
            ask({ lines: ["정말 탈퇴할까요?"], note: "필요하면 먼저 RECORD에서 백업을 내보내 두세요.", confirm: "탈퇴하기",
              onConfirm: function () { deleteMyAccount(true); } });
          }, 0);
        } });
    };
    $("#logout").onclick = function () {
      ask({ lines: ["로그아웃할까요?"], note: "이 계정의 기록은 이 기기에서 지웁니다.\n서버에 저장돼 있어서 다시 로그인하면 돌아옵니다.\n(여럿이 쓰는 컴퓨터에서 남이 보지 못하게)", confirm: "로그아웃",
        onConfirm: function () {
          var id = authUser.id;
          syncNow().then(function () { return forgetAccountHere(id); }).then(function (left) {
            return sb.auth.signOut().then(function () {
              authUser = null; navAuth();
              toast(left ? "로그아웃했습니다.\n아직 서버에 못 보낸 기록 " + fmt(left) + "개는 이 기기에 남겨 두었습니다.\n다시 로그인하면 올라갑니다." : "로그아웃했습니다.");
              go("#/", true);
            });
          });
        } });
    };
  }

  /* 로그아웃할 때: 서버에 올라간 이 계정 기록만 이 기기에서 지운다. 못 보낸 기록과 진행 중 세션은 남긴다.
   * 다음 로그인 때 처음부터 다시 받도록 이 계정의 동기화 표시도 지운다. 돌려주는 값 = 남긴(못 보낸) 기록 수 */
  function idbDel(kind, ids) {
    if (!IDB || !ids.length) return Promise.resolve();
    return new Promise(function (res) {
      try {
        var tx = IDB.transaction(kind, "readwrite"), st = tx.objectStore(kind);
        ids.forEach(function (k) { st.delete(k); });
        tx.oncomplete = tx.onerror = tx.onabort = function () { res(); };
      } catch (e) { res(); }
    });
  }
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
      .then(function () { if (!IDB) persist(); return left; });
  }

  /* 회원 탈퇴: 서버 함수 delete_my_account (supabase/schema.sql 8번)로 본인 계정을 지운다.
   * 서버에서 계정이 지워지면 기록·세션도 함께 지워진다. 이 기기에 있는 이 계정 기록과 진행 중 세션도 지운다. */
  function deleteMyAccount(loud) {
    var id = authUser && authUser.id; if (!id || !sb) return Promise.resolve();
    return sb.rpc("delete_my_account").then(function (r) {
      if (r.error) throw r.error;
      var goneR = state.records.filter(function (x) { return x.uid === id; }).map(function (x) { return x.id; });
      var goneS = state.sessions.filter(function (x) { return x.uid === id; }).map(function (x) { return x.id; });
      state.records = state.records.filter(function (x) { return x.uid !== id; });
      state.sessions = state.sessions.filter(function (x) { return x.uid !== id; });
      dirty.records = dirty.records.filter(function (x) { return x.uid !== id; });
      dirty.sessions = dirty.sessions.filter(function (x) { return x.uid !== id; });
      delete state.activeAll[id]; ownVer++;
      var all = load("sync", {}); delete all[id]; save("sync", all);
      return flushIdb().then(function () { return Promise.all([idbDel("records", goneR), idbDel("sessions", goneS)]); })
        .then(function () { persist(); return sb.auth.signOut({ scope: "local" }).catch(function () {}); })
        .then(function () { authUser = null; navAuth(); if (loud) { toast("탈퇴했습니다.\n계정과 기록을 모두 지웠습니다."); go("#/", true); } });
    }).catch(function (e) {
      // 서버 함수가 아직 없거나 실패: 로그아웃만 하고 운영자에게 요청하도록 안내
      return sb.auth.signOut({ scope: "local" }).catch(function () {}).then(function () {
        authUser = null; navAuth();
        toast("탈퇴를 처리하지 못했습니다.\n" + (CFG.operatorEmail || "운영자") + "로 탈퇴를 요청해 주세요.");
        if (loud) go("#/", true);
      });
    });
  }

  /* ── SYNC: 계정 기록 동기화 ─────────────────────────────
   * 서버 표: pa_records(user_id, id, at, data), pa_sessions(user_id, id, at, data). 행 수준 보안으로 본인 것만.
   * 기록은 바뀌지 않으므로 "없는 것만 올리기 + 새로 생긴 것만 받기"로 충분하다.
   *  - 올리기: uid가 내 계정이고 아직 안 올린(_s 없음) 기록 → upsert(중복 무시)
   *  - 받기: 마지막으로 받은 시각 이후 서버에 생긴 기록 → 로컬에 없는 것만 추가
   * 로그인하지 않고 쌓은 기록(uid 없음)은 로그인할 때 계정에 넣을지 먼저 묻는다. */
  var SYNC_BATCH = 500, syncing = false, syncTimer = null;
  var sync = { status: "idle", msg: "", at: null };
  function syncMeta() { var all = load("sync", {}); return all[authUser.id] || {}; }
  function saveSyncMeta(m) { var all = load("sync", {}); all[authUser.id] = m; save("sync", all); }
  function scheduleSync(ms) { if (!sb || !authUser || !consentOk(authUser)) return; clearTimeout(syncTimer); syncTimer = setTimeout(syncNow, ms || 2000); }
  function guestRecords() { return state.records.filter(function (r) { return !r.uid; }); }
  // 화면에 보이는 숫자는 RECORD와 같은 기준(정답·오답 제출 수). 건너뛴 기록은 따로 센다.
  function solvedOf(list) { return list.filter(isAttempt).length; }
  function mineCount() { var id = authUser && authUser.id; return solvedOf(state.records.filter(function (r) { return r.uid === id; })); }
  function guestLine(g) {
    var n = solvedOf(g), k = g.length - n;
    return { n: n, note: k ? "건너뛴 문제 " + fmt(k) + "개의 기록도 함께 저장됩니다." : "" };
  }

  function claimThenSync() {
    if (!sb || !authUser || !consentOk(authUser)) return;
    var g = guestRecords(), meta = syncMeta();
    // 로그인 전 기록이 새로 생겼을 때만 다시 묻는다
    if (!g.length || (meta.guestAskedN || 0) >= g.length) return syncNow();
    var gl = guestLine(g);
    ask({
      lines: ["이 기기에 로그인 전에 푼 문제가 " + fmt(gl.n) + "개 있습니다.", "이 계정에 저장할까요?"],
      note: (gl.note ? gl.note + "\n" : "") + "저장하면 다른 기기에서도 이 기록을 볼 수 있습니다.\n저장하지 않아도 이 기기에서는 그대로 보입니다.",
      cancel: "저장 안 함", confirm: "계정에 저장",
      onConfirm: function () { claimGuest(); }
    });
    meta.guestAskedN = g.length; saveSyncMeta(meta);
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
    var mt = syncMeta(); mt.guestAskedN = 0; saveSyncMeta(mt);   // 옮겼으니 다음에 새로 생긴 로그인 전 기록은 다시 묻는다
    persist(); syncNow();
  }

  function syncErr(e) {
    var m = (e && (e.message || e.msg)) || String(e || "");
    if (/does not exist|Could not find the table|PGRST205|42P01/i.test(m)) return "서버에 기록 표가 아직 없습니다. (운영 설정 필요)";
    if (/Failed to fetch|NetworkError|network/i.test(m)) return "인터넷 연결을 확인해 주세요.";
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
  function push(table, rows) {
    var i = 0;
    function next() {
      if (i >= rows.length) return Promise.resolve();
      var part = rows.slice(i, i + SYNC_BATCH); i += SYNC_BATCH;
      return sb.from(table).upsert(part.map(function (x) {
        var d = fitRow(Object.assign({}, x)); delete d._s;
        return { user_id: authUser.id, id: x.id, at: x.at || x.endedAt || x.startedAt || new Date().toISOString(), data: d };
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
  function syncNow() {
    if (!sb || !authUser || syncing || !consentOk(authUser)) return Promise.resolve();
    syncing = true; sync.status = "busy"; sync.msg = ""; drawSyncBox();
    var uid = authUser.id, meta = syncMeta();
    var upR = state.records.filter(function (r) { return r.uid === uid && !r._s; });
    var upS = state.sessions.filter(function (x) { return x.uid === uid && !x._s; });
    // 서버 시계 기준 최근 받은 시각에서 1분 여유를 두고 다시 받는다 (중복은 id로 거른다)
    var since = meta.pulledAt ? new Date(Date.parse(meta.pulledAt) - 60000).toISOString() : null;
    var added = 0;
    return push("pa_records", upR).then(function () { return push("pa_sessions", upS); })
      .then(function () { return Promise.all([pull("pa_records", since), pull("pa_sessions", since)]); })
      .then(function (res) {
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
          x.uid = uid; x._s = 1; state.sessions.push(x); markDirty("sessions", x); haveS[row.id] = 1;
        });
        if (added) state.records.sort(byAt);
        persist();
        meta.pulledAt = maxAt; meta.lastSync = new Date().toISOString(); saveSyncMeta(meta);
        sync.status = "ok"; sync.at = meta.lastSync;
        sync.msg = (upR.length ? "올림 " + fmt(upR.length) + "개" : "") + (upR.length && added ? " · " : "") + (added ? "받음 " + fmt(added) + "개" : "");
        if (added && !/^#\/play/.test(location.hash)) route();
      })
      .catch(function (e) { sync.status = "err"; sync.msg = syncErr(e); })
      .then(function () { syncing = false; drawSyncBox(); });
  }
  function drawSyncBox() {
    var box = $("#sync-box"); if (!box || !authUser) return;
    var meta = syncMeta(), gRec = guestRecords(), g = solvedOf(gRec), mine = mineCount();
    var notSent = state.records.filter(function (r) { return r.uid === authUser.id && !r._s; }).length;
    box.innerHTML =
      '<div class="kv acc-kv">' +
        '<div><div class="k">ACCOUNT · 풀이</div><div class="v sm">' + fmt(mine) + '</div></div>' +
        '<div><div class="k">UNSENT · 기록</div><div class="v sm">' + fmt(notSent) + '</div></div>' +
      '</div>' +
      '<p class="sub" style="margin:0">' +
        (sync.status === "busy" ? "동기화 중…" :
         sync.status === "err" ? esc(sync.msg) :
         meta.lastSync ? "마지막 동기화: " + new Date(meta.lastSync).toLocaleString("ko-KR") + (sync.msg ? " · " + esc(sync.msg) : "") : "아직 동기화하지 않았습니다.") + '</p>' +
      '<div class="btn-row" style="margin-top:16px"><button class="btn solid" id="sync-now"' + (syncing ? ' disabled' : '') + '>지금 동기화</button>' +
        (gRec.length ? '<button class="btn" id="sync-claim">로그인 전 풀이 ' + fmt(g) + '개 계정에 저장</button>' : '') + '</div>' +
      '<p class="sub" style="margin:12px 0 0">문제를 다 풀 때마다 자동으로 동기화됩니다.<br>다른 기기에서 같은 계정으로 로그인하면 기록이 합쳐집니다.</p>';
    $("#sync-now").onclick = function () { syncNow(); };
    var c = $("#sync-claim"); if (c) c.onclick = function () {
      var gl = guestLine(gRec);
      ask({ lines: ["로그인 전에 푼 문제 " + fmt(gl.n) + "개를", "이 계정에 저장할까요?"], note: gl.note, confirm: "계정에 저장", onConfirm: claimGuest });
    };
  }
  window.addEventListener("online", function () { scheduleSync(1000); });
  document.addEventListener("visibilitychange", function () { if (document.visibilityState === "visible") scheduleSync(1500); });



  /* ── RECORD ──────────────────────────────────────────── */
  /* ── RECORD helpers ──────────────────────────────────── */
  var PER_PAGE = 60;          // VOLUME 환산: A4 한 장에 문제 60개 (문제·정답·판정 한 줄씩, 2단). 임시 기준
  var SHEET_MM = 0.1;         // A4 80g 한 장 두께 약 0.1mm
  function dayKey(d) { return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); }
  var WD = ["일", "월", "화", "수", "목", "금", "토"];
  function dayLabel(k) { var p = k.split("-"), d = new Date(+p[0], +p[1] - 1, +p[2]); return (+p[1]) + "월 " + (+p[2]) + "일 (" + WD[d.getDay()] + ")"; }
  function heatLevel(n) { return n === 0 ? 0 : n < 10 ? 1 : n < 30 ? 2 : n < 60 ? 3 : 4; }

  function openSheet(html) {
    var prev = document.activeElement, wrap = document.createElement("div");
    wrap.className = "ask-backdrop";
    wrap.innerHTML = '<div class="ask-box sheet" role="dialog" aria-modal="true">' + html +
      '<div class="ask-btns"><button class="btn" data-close>닫기</button></div></div>';
    document.body.appendChild(wrap);
    var close = function () { if (!wrap.parentNode) return; wrap.remove(); document.removeEventListener("keydown", onKey, true); window.removeEventListener("hashchange", close); if (prev && prev.focus) try { prev.focus({ preventScroll: true }); } catch (e) {} };
    var onKey = function (e) { if (e.key === "Escape") { e.preventDefault(); close(); } else e.stopPropagation(); };
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("hashchange", close);
    wrap.addEventListener("click", function (e) { if (e.target === wrap || e.target.closest("[data-close]")) close(); });
    wrap.querySelector("[data-close]").focus();
  }

  function viewRecord() {
    var L = lifetime();
    var seen = {}, order = [], byDay = {}, perWord = {}, subj = { ENG: 0, HNJ: 0 }, M = mine();
    M.r.forEach(function (r) {
      if (!isAttempt(r)) return;
      if (!seen[r.wordId]) { seen[r.wordId] = 0; order.push(r.wordId); }
      seen[r.wordId]++;
      var k = dayKey(new Date(r.at)); byDay[k] = (byDay[k] || 0) + 1;
      (perWord[r.wordId] = perWord[r.wordId] || []).push(r);
      subj[r.setId.slice(0, 3)] = (subj[r.setId.slice(0, 3)] || 0) + 1;
    });
    function termOf(id) {
      if (WORDS[id]) return WORDS[id].term;
      var r = M.r.filter(function (x) { return x.wordId === id; })[0]; // 데이터에서 사라진 단어도 스냅샷으로 복원
      return r ? (r.dir === "F" ? r.prompt : r.answer) : id;
    }

    // 오늘 · 공부한 날(총) · 하루 최다 — 오늘을 빼면 모두 줄지 않는 숫자
    var now = new Date(), todayK = dayKey(now);
    var today = byDay[todayK] || 0;

    // 종이 환산(PAPER)은 실물 기록 규격을 정한 뒤 다시 넣는다 (PER_PAGE, SHEET_MM 보관)

    // 히트맵: 최근 26주, 일요일 시작 열
    var WEEKS = 26, end = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    var start = new Date(end); start.setDate(end.getDate() - end.getDay() - (WEEKS - 1) * 7);
    var cells = [], activeDays = 0;
    for (var c = 0; c < WEEKS * 7; c++) {
      var dd = new Date(start); dd.setDate(start.getDate() + c);
      var key = dayKey(dd), n = byDay[key] || 0, future = dd > end;
      if (n) activeDays++;
      cells.push('<button class="hm l' + (future ? 'x' : heatLevel(n)) + (key === todayK ? ' today' : '') + '"' + (future ? ' disabled tabindex="-1" aria-hidden="true"' : ' data-day="' + key + '" data-n="' + n + '" aria-label="' + dayLabel(key) + ' ' + n + '문제"') + '></button>');
    }

    // 세트 지도
    function setMap(code) {
      var sets = DATA.filter(function (s) { return s.subject === code; });
      var done = 0;
      var tiles = sets.map(function (s) {
        var st = setStats(s.id); if (st.status === "done") done++;
        return '<a class="tile ' + st.status + '" href="#/set/' + s.id + '" aria-label="' + s.id + ' ' + STATUS_LABEL[st.status] + '"><span>' + s.id.slice(4) + '</span></a>';
      }).join("");
      return '<div class="map-row"><div class="map-h"><span class="en">' + SUBJECT[code].name + '</span><span class="sub">DONE ' + done + ' / ' + sets.length + ' · 풀이 ' + fmt(subj[code] || 0) + '</span></div><div class="tiles">' + tiles + '</div></div>';
    }

    app.innerHTML =
      '<div class="wrap">' +
        '<p class="eyebrow">02 · RECORD</p>' +
        '<div class="rec-hero">' +
          '<div class="big-num">' + fmt(L.attempts) + '</div>' +
          '<div class="sub">누적 문제 풀이</div>' +
          '<div class="rec-sub">' +
            '<div><div class="k">TODAY</div><div class="v">+' + fmt(today) + '</div><div class="ko">오늘 푼 문제</div></div>' +
            '<div><div class="k">DAYS</div><div class="v">' + fmt(L.days) + '<small> 일</small></div><div class="ko">공부한 날 (총)</div></div>' +
            '<div><div class="k">BEST_DAY</div><div class="v">' + fmt(L.best) + '</div><div class="ko">하루 최다 풀이</div></div>' +
          '</div>' +
        '</div>' +

        '<section class="rec-sec">' +
          '<p class="eyebrow">DAYS · 최근 26주 · 기록한 날 ' + activeDays + '일</p>' +
          '<div class="heat" role="group" aria-label="날짜별 풀이 수">' + cells.join("") + '</div>' +
          '<div class="heat-foot"><span id="hm-info" class="sub">' + dayLabel(todayK) + ' · ' + fmt(today) + '문제</span>' +
            '<span class="heat-legend" aria-hidden="true"><i class="hm l0"></i><i class="hm l1"></i><i class="hm l2"></i><i class="hm l3"></i><i class="hm l4"></i></span></div>' +
        '</section>' +

        '<section class="rec-sec">' +
          '<p class="eyebrow">SETS</p>' + setMap("ENG") + setMap("HNJ") +
          '<div class="legend"><span><i class="tile-l new"></i>NEW</span><span><i class="tile-l prog"></i>IN PROGRESS</span><span><i class="tile-l done"></i>DONE</span></div>' +
        '</section>' +

        '<section class="rec-sec">' +
          '<p class="eyebrow">EFFORT</p><p class="sub ko-line">쌓이기만 하고 줄지 않는 기록</p>' +
          '<div class="record-stats">' +
            '<div><div class="k">ATTEMPTS</div><div class="v">' + fmt(L.attempts) + '</div><div class="note">누적 문제 풀이 (건너뛰기 제외)</div></div>' +
            '<div><div class="k">UNIQUE_WORDS</div><div class="v">' + fmt(L.unique) + '</div><div class="note">한 번 이상 풀어 본 서로 다른 단어·한자</div></div>' +
            '<div><div class="k">SESSIONS</div><div class="v">' + fmt(M.s.length) + '</div><div class="note">끝까지 마친 세션</div></div>' +
            '<div><div class="k">SKIPPED</div><div class="v">' + fmt(L.skipped) + '</div><div class="note">건너뛴 문제. 풀이 수에는 넣지 않습니다.</div></div>' +
          '</div>' +
        '</section>' +

        '<section class="rec-sec">' +
          '<p class="eyebrow">LEVEL</p><p class="sub ko-line">지금 실력 상태 · 틀리면 내려갈 수 있습니다</p>' +
          (function () {
            var dn = 0; DATA.forEach(function (x) { if (setStats(x.id).status === "done") dn++; });
            var b = [0, 0, 0, 0, 0, 0];
            ["ENG", "HNJ"].forEach(function (c) { var ri = reviewInfo(c); ri.boxes.forEach(function (v, k) { b[k] += v; }); });
            var longT = b[3] + b[4] + b[5];
            return '<div class="record-stats">' +
              '<div><div class="k">DONE_SETS</div><div class="v">' + fmt(dn) + '<small> / ' + DATA.length + '</small></div><div class="note">TEST에서 모든 단어에 답한 세트</div></div>' +
              '<div><div class="k">LONG_TERM</div><div class="v">' + fmt(longT) + '</div><div class="note">복습 간격이 7일 이상인 단어. 틀리면 줄어듭니다.</div></div>' +
            '</div>';
          })() +
        '</section>' +

        '<section class="rec-sec">' +
          '<p class="eyebrow">WORDS · ' + fmt(order.length) + ' / ' + fmt(TOTAL_WORDS.ENG + TOTAL_WORDS.HNJ) + '</p>' +
          '<p class="sub ko-line">전체 단어 중 풀어 본 단어가 밝아집니다 · 눌러서 이력 보기</p>' +
          '<div class="w-legend"><span><i class="lg un"></i>아직</span><span><i class="lg seen"></i>풀어 봄</span><span><i class="lg many"></i>5번 이상</span></div>' +
          ["ENG", "HNJ"].map(function (code) {
            var n = 0, h = code === "HNJ", inData = Object.create(null), html = "";
            DISPLAY.forEach(function (st) { if (st.subject !== code) return; st.words.forEach(function (w) {
              inData[w.id] = 1;
              if (seen[w.id]) { n++; html += '<button class="w-item ' + (h ? "hanja" : "en") + (seen[w.id] >= 5 ? " many" : "") + '" data-word="' + esc(w.id) + '">' + esc(w.term) + '</button>'; }
              else html += '<span class="w-item un ' + (h ? "hanja" : "en") + '" aria-hidden="true">' + esc(w.term) + '</span>';
            }); });
            // 데이터에서 빠진 단어도 기록은 남아 있으므로 끝에 붙인다
            order.forEach(function (id) { if (!inData[id] && id.slice(0, 3) === code) html += '<button class="w-item ' + (h ? "hanja" : "en") + ' gone" data-word="' + esc(id) + '">' + esc(termOf(id)) + '</button>'; });
            return '<div class="wall-h"><span class="en">' + SUBJECT[code].name + '</span><span class="sub">' + fmt(n) + ' / ' + fmt(TOTAL_WORDS[code]) + '</span></div><div class="wall">' + html + '</div>';
          }).join("") +
        '</section>' +

        '<section class="rec-sec">' +
          '<p class="eyebrow">BACKUP</p>' +
          '<div class="backup">' +
            '<p class="sub" style="margin:0">기록은 이 브라우저에만 저장됩니다.<br>브라우저 데이터를 지우면 사라지므로 주기적으로 내보내 두세요.</p>' +
            '<p class="sub" style="margin:0">' + (state.backup ? '마지막 백업: ' + new Date(state.backup.at).toLocaleString("ko-KR") + ' · 이후 +' + fmt(sinceBackup()) + '개' : '아직 백업한 적이 없습니다.') + '</p>' +
            '<div class="btn-row"><button class="btn solid" id="export">기록 내보내기 (JSON)</button><label class="btn" for="import">기록 가져오기</label><input id="import" type="file" accept="application/json,.json" hidden></div>' +
          '</div>' +
        '</section>' +
      '</div>';

    // 히트맵: 칸을 누르면 그날 기록
    var info = $("#hm-info");
    app.querySelectorAll(".heat [data-day]").forEach(function (b) {
      b.onclick = function () {
        app.querySelectorAll(".heat .sel").forEach(function (x) { x.classList.remove("sel"); });
        b.classList.add("sel");
        info.textContent = dayLabel(b.dataset.day) + " · " + fmt(+b.dataset.n) + "문제";
      };
    });
    // 단어 이력
    app.querySelectorAll("[data-word]").forEach(function (b) { b.onclick = function () { openWordSheet(b.dataset.word); }; });

    $("#export").onclick = exportData;
    $("#import").onchange = function (e) { var f = e.target.files[0]; if (f) importData(f); };
  }

  /* 단어 하나의 풀이 이력 (기록 화면·복습 화면에서 단어를 누르면) */
  function openWordSheet(id) {
    var rs = mine().r.filter(function (r) { return r.wordId === id && isAttempt(r); }), w = WORDS[id];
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
      '<p class="eyebrow mono-id" style="margin:0 0 8px">' + esc(id) + '</p>' +
      '<div class="wd-term ' + (isH ? "hanja" : "en") + '">' + esc(termOf(id)) + '</div>' +
      (w ? '<div class="sub">' + esc([w.meaning].concat(w.alt || []).join(" · ")) + '</div>' : '') +
      '<div class="wd-stats">' +
        '<div><div class="k">풀이</div><div class="v">' + rs.length + '</div></div>' +
        '<div><div class="k">정답</div><div class="v">' + ok + '</div></div>' +
        '<div><div class="k">정답 평균</div><div class="v">' + (avg == null ? '—' : (avg / 1000).toFixed(1) + '<small>초</small>') + '</div></div>' +
      '</div>' +
      '<div class="k" style="margin-top:16px">최근 ' + recent.length + '회 (왼쪽이 오래된 것)</div>' +
      '<div class="wd-dots" aria-label="정답 ' + recent.filter(function (r) { return r.result === "correct"; }).length + ', 오답 ' + recent.filter(function (r) { return r.result === "wrong"; }).length + '">' +
        recent.map(function (r) { return '<i class="' + (r.result === "correct" ? "o" : "x") + '" title="' + esc(r.mode) + ' · ' + new Date(r.at).toLocaleDateString("ko-KR") + '"></i>'; }).join("") + '</div>' +
      '<div class="legend" style="margin-top:8px"><span><i style="background:#fff"></i>정답</span><span><i style="background:transparent;border:1px solid #8a8a8a"></i>오답</span></div>' +
      (last ? '<p class="sub" style="margin:12px 0 0">마지막 풀이: ' + new Date(last.at).toLocaleString("ko-KR") + '</p>' : '')
    );
  }

  function exportData() {
    var payload = { app: "PLUS_ALPHA", schema: 1, exportedAt: new Date().toISOString(), records: mine().r, sessions: mine().s, active: state.active };
    var blob = new Blob([JSON.stringify(payload, null, 1)], { type: "application/json" });
    var a = document.createElement("a"), d = new Date();
    a.href = URL.createObjectURL(blob);
    a.download = "PLUS_ALPHA_backup_" + d.getFullYear() + String(d.getMonth() + 1).padStart(2, "0") + String(d.getDate()).padStart(2, "0") + ".json";
    document.body.appendChild(a); a.click(); a.remove();
    state.backup = { at: new Date().toISOString(), count: lifetime().attempts }; save("backup", state.backup);
    if (/^#\/record/.test(location.hash)) viewRecord();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  }
  var IMPORT_MAX_BYTES = 50 * 1024 * 1024;
  function importData(file) {
    if (!file || file.size > IMPORT_MAX_BYTES) { toast("파일이 너무 큽니다.\n50MB 이하의 PLUS_ALPHA 백업만 가져올 수 있습니다."); return; }
    var rd = new FileReader();
    rd.onload = function () {
      try {
        var d = JSON.parse(rd.result);
        if (!d || d.app !== "PLUS_ALPHA" || !Array.isArray(d.records)) throw 0;
        var have = Object.create(null); state.records.forEach(function (r) { have[r.id] = 1; });
        var own = authUser ? authUser.id : null;   // 가져온 기록은 지금 화면의 주인 것으로
        var inR = cleanAll(d.records, cleanRecord), inS = cleanAll(d.sessions, cleanSession);
        var bad = d.records.length - inR.length;
        var addR = inR.filter(function (r) { if (have[r.id]) return false; have[r.id] = 1; return true; }).map(function (r) { delete r._s; if (own) r.uid = own; else delete r.uid; return r; });
        var haveS = Object.create(null); state.sessions.forEach(function (s) { haveS[s.id] = 1; });
        var addS = inS.filter(function (x) { if (haveS[x.id]) return false; haveS[x.id] = 1; return true; }).map(function (x) { delete x._s; if (own) x.uid = own; else delete x.uid; return x; });
        state.records = state.records.concat(addR).sort(byAt);
        state.sessions = state.sessions.concat(addS);
        addR.forEach(function (x) { markDirty("records", x); }); addS.forEach(function (x) { markDirty("sessions", x); });
        persist(); toast("기록 " + addR.length + "개를 합쳤습니다.\n" + (bad ? "중복과 형식이 맞지 않는 " + bad + "개는 제외했습니다." : "중복은 제외했습니다.")); viewRecord();
      } catch (e) { toast("PLUS_ALPHA 백업 파일이 아닙니다."); }
    };
    rd.readAsText(file);
  }

  app.innerHTML = '<div class="wrap"><p class="sub">불러오는 중…</p></div>';
  whenReady.then(function () { return authInit; }).then(route);
  window.addEventListener("pagehide", function () { flushIdb(); });
})();
