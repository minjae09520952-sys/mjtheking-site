#!/usr/bin/env node
/* PLUS_ALPHA 출제 검사기
 * 사용: node tools/check-problems.js [반복 횟수=40] [--show 단어…]
 * js/app.js 의 "Problem building" 구역을 그대로 떼어 내, 모든 단어 × 두 방향으로 TEST 문제를 여러 번 만들어 본다.
 *
 * 검사 항목
 *  1. 보기가 정확히 4개, 서로 다르고, 정답이 한 번만 들어 있음
 *  2. 오답 보기의 단어가 정답과 뜻이 겹치거나(허용 뜻), 함께 내지 않는 단어(PA_NOT, PA_SAME)가 아님 → 정답이 둘이 되지 않음
 *  3. 영어: 오답 보기가 정답과 같은 품사이고 난이도 묶음(A·B / C·D)이 같음. 보기 표(PA_CLOSE)에 있는 단어이고, 뜻이 가까운 보기가 2개 이상
 *  4. 한자: 보기 3개가 모두 관련 없는 글자인 경우(너무 쉬운 문제)를 센다
 */
"use strict";
const fs = require("fs"), path = require("path");
const args = process.argv.slice(2), si = args.indexOf("--show");
const show = si >= 0 ? args.slice(si + 1) : [];
const REP = +(si === 0 ? 0 : args[0]) || 40;
global.window = {};
require(path.join(__dirname, "../js/data/english.js"));
require(path.join(__dirname, "../js/data/english-close.js"));
require(path.join(__dirname, "../js/data/hanja.js"));
const src = fs.readFileSync(path.join(__dirname, "../js/app.js"), "utf8");
const cut = (a, b) => { const i = src.indexOf(a), j = src.indexOf(b, i); if (i < 0 || j < 0) throw new Error("app.js에서 구역을 찾지 못함: " + a); return src.slice(i, j); };
const fn = (name) => { const m = new RegExp("\\n  function " + name + "\\([^\\n]*").exec(src); if (!m) throw new Error("app.js에서 함수를 찾지 못함: " + name); return m[0]; };
const body = `
  var DATA = window.PA_DATA.slice(), WORDS = {}, WORD_SET = {};
  DATA.forEach(function (s) { s.words.forEach(function (w) { WORDS[w.id] = w; WORD_SET[w.id] = s; }); });
  ${["shuffle", "norm", "core"].map(fn).join("\n")}
  ${cut("/* ── Problem building", "/* ── Router")}
  return { DATA, WORDS, WORD_SET, POS, HJ_LOOK, HJ_PART, HJ_KIND, buildQueue, sharesMeaning, isNear, closeWords, LV, hjShare, hjEums };`;
const A = new Function("window", body)(window);

const errors = [], easy = {}; const close = {}; A.DATA.forEach((s) => { if (s.subject === "ENG") s.words.forEach((w) => { close[w.id] = A.closeWords(w); }); });
let made = 0, kinN = 0, likeN = 0, restN = 0;
const byTerm = { ENG: {}, HNJ: {} }, byMean = { ENG: {}, HNJ: {} };
A.DATA.forEach((s) => s.words.forEach((w) => { byTerm[s.subject][w.term] = w; byMean[s.subject][w.meaning] = w; }));
for (const s of A.DATA) for (const dir of ["F", "R"]) for (let r = 0; r < REP; r++) {
  for (const p of A.buildQueue(s, { mode: "TEST", dir, shuffle: false })) {
    made++;
    const w = A.WORDS[p.wordId], at = `${s.id} "${w.term}" ${dir}`;
    if (p.choices.length !== 4) errors.push(`${at}: 보기 ${p.choices.length}개`);
    if (new Set(p.choices).size !== p.choices.length) errors.push(`${at}: 보기 중복 ${p.choices}`);
    if (p.choices.filter((c) => c === p.answer).length !== 1) errors.push(`${at}: 정답이 보기에 한 번 들어 있지 않음`);
    let related = 0;
    for (const c of p.choices) {
      if (c === p.answer) continue;
      const o = (dir === "F" ? byMean : byTerm)[s.subject][c];
      if (!o) { errors.push(`${at}: 보기 "${c}"의 단어를 찾지 못함`); continue; }
      if (A.sharesMeaning(o, w)) errors.push(`${at}: 보기 "${c}"(${o.term})의 뜻이 정답과 겹침`);
      if (A.isNear(o, w)) errors.push(`${at}: 보기 "${c}"(${o.term})가 정답과 뜻이 가까움`);
      if (s.subject === "ENG") {
        if (A.POS[o.id] !== A.POS[w.id]) errors.push(`${at}: 보기 "${c}"의 품사가 다름`);
        if (A.LV[A.WORD_SET[o.id].level] >> 1 !== A.LV[s.level] >> 1) errors.push(`${at}: 보기 "${c}"의 난이도 묶음이 다름`);
        const c0 = close[w.id].find((c) => c.w === o);
        if (c0 && !c0.like) { related++; kinN++; } else if (c0) likeN++; else { restN++; errors.push(`${at}: 보기 "${c}"가 보기 표에 없는 단어`); }
      } else if (A.hjShare(A.HJ_LOOK, w.term, o.term) || A.hjShare(A.HJ_PART, w.term, o.term) || A.hjShare(A.HJ_KIND, w.term, o.term) || o.hun === w.hun ||
        A.hjEums(o).some((e) => A.hjEums(w).includes(e))) related++;
    }
    if (s.subject === "ENG" && related < 2) errors.push(`${at}: 뜻이 가까운 보기가 ${related}개뿐 (${p.choices})`);
    if (s.subject === "HNJ" && related < 3) { const k = w.term + dir; easy[k] = (easy[k] || 0) + 1; }
    if (show.includes(w.term) && r < 3) console.log(`${at}: ${p.prompt} → [${p.answer}] ${p.choices.filter((c) => c !== p.answer).join(" / ")}`);
  }
}
if (errors.length) { console.error([...new Set(errors)].slice(0, 60).map((e) => "✗ " + e).join("\n")); console.error(`\n오류 ${new Set(errors).size}종 (문제 ${made}개 중)`); process.exit(1); }
const ez = Object.entries(easy).filter(([, n]) => n >= REP / 2).map(([k]) => k);
if (ez.length) console.log(`참고: 관련 있는 보기가 3개 미만으로 자주 나오는 한자 ${ez.length}개: ${ez.join(" ")}`);
const pct = (n) => (100 * n / (kinN + likeN + restN)).toFixed(1) + "%";
console.log(`영어 오답 보기: 뜻이 가까움 ${pct(kinN)} · 철자가 닮음 ${pct(likeN)} · 그 밖 ${pct(restN)}`);
console.log(`✓ 통과 — 문제 ${made.toLocaleString("en-US")}개를 만들어 확인 (단어 ${A.DATA.reduce((n, s) => n + s.words.length, 0)} × 방향 2 × ${REP}번)`);
