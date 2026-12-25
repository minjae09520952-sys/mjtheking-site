#!/usr/bin/env node
/* PLUS_ALPHA 데이터 검사기
 * 사용: node tools/check-data.js
 * 세트를 추가·수정한 뒤 반드시 실행한다. 오류가 하나라도 있으면 종료 코드 1.
 *
 * 검사 항목
 *  1. 세트 ID 형식(과목_난이도_4자리), 중복, 과목·난이도 일치, version, title, source
 *  2. 세트 크기 10~30
 *  3. 단어 ID 형식·중복(전체), 같은 과목 안 term 중복
 *  4. 한자: hun/eum 존재, meaning === "hun eum"
 *  5. 한 단어 안의 허용 답 중복
 *  6. 모호성: 한 단어의 대표 뜻이 다른 단어의 허용 뜻에 들어 있으면 오류
 *     → 역방향(뜻 → 단어) 문제에서 정답이 둘이 되기 때문
 *     괄호를 뺀 핵심 뜻끼리 겹쳐도 오류. 예: "눈"(snow)과 "눈(신체)"(eye)
 *     → 둘 다 괄호로 구분해야 한다: "눈(날씨)" / "눈(신체)"
 *  7. 괄호 풀이가 빈 경우, 괄호를 빼면 뜻이 남지 않는 경우
 *  8. 영어: 품사(pos)가 단어마다 또는 세트에 있음, 영어 철자에 영문 소문자만 씀
 *  9. 한자: 한 글자이고 정식 코드(U+4E00~9FFF)임. 모양만 같은 호환용 글자는 글꼴에 따라 깨진다
 * 10. PA_NEAR(뜻이 가까운 묶음)·PA_HANJA_GROUPS(헷갈리는 글자 묶음)에 실제로 있는 단어만 있음
 */
"use strict";
const path = require("path");
global.window = {};
require(path.join(__dirname, "../js/data/english.js"));
require(path.join(__dirname, "../js/data/hanja.js"));
const DATA = window.PA_DATA;
const norm = (s) => String(s || "").toLowerCase().replace(/[\s.,·~!?'"()\-]/g, "");
// 괄호 풀이를 뺀 핵심 뜻. 앱은 입력 답을 이것으로도 맞다고 본다. 예: "눈(신체)" → "눈"
const core = (s) => norm(String(s || "").replace(/\([^)]*\)/g, ""));
const errors = [];
const err = (m) => errors.push(m);

const setIds = new Set(), wordIds = new Set(), terms = {};
const SUBJ = { ENG: /^ENG_W_\d{6}$/, HNJ: /^HNJ_W_\d{6}$/ };
for (const s of DATA) {
  const m = /^(ENG|HNJ)_([A-F])_(\d{4})$/.exec(s.id);
  if (!m) err(`세트 ID 형식 오류: ${s.id}`);
  else {
    if (m[1] !== s.subject) err(`${s.id}: subject(${s.subject})가 ID와 다름`);
    if (m[2] !== s.level) err(`${s.id}: level(${s.level})이 ID와 다름`);
  }
  if (setIds.has(s.id)) err(`세트 ID 중복: ${s.id}`); setIds.add(s.id);
  if (!Number.isInteger(s.version) || s.version < 1) err(`${s.id}: version 없음`);
  if (!s.title) err(`${s.id}: title 없음`);
  if (!s.source) err(`${s.id}: source 없음`);
  if (!Array.isArray(s.words) || s.words.length < 10 || s.words.length > 30) err(`${s.id}: 단어 수 ${s.words && s.words.length} (10~30이어야 함)`);
  for (const w of s.words || []) {
    const where = `${s.id}/${w.id} "${w.term}"`;
    if (!SUBJ[s.subject] || !SUBJ[s.subject].test(w.id)) err(`${where}: 단어 ID 형식 오류`);
    if (wordIds.has(w.id)) err(`${where}: 단어 ID 중복`); wordIds.add(w.id);
    if (!w.term || !w.meaning) err(`${where}: term/meaning 없음`);
    const tk = s.subject + "|" + norm(w.term);
    if (terms[tk]) err(`${where}: 같은 단어가 ${terms[tk]}에도 있음`); terms[tk] = where;
    if (s.subject === "ENG") {
      if (!/^[NVA]$/.test(w.pos || s.pos || "")) err(`${where}: 품사(pos) 없음`);
      if (!/^[a-z]+$/.test(w.term)) err(`${where}: 영어 철자에 소문자 아닌 글자가 있음`);
    }
    if (s.subject === "HNJ") {
      if (!/^[\u4e00-\u9fff]$/.test(w.term)) err(`${where}: 한자 한 글자(U+4E00~9FFF)가 아님`);
      if (!w.hun || !w.eum) err(`${where}: hun/eum 없음`);
      else if (w.meaning !== `${w.hun} ${w.eum}`) err(`${where}: meaning("${w.meaning}") ≠ "${w.hun} ${w.eum}"`);
    }
    for (const x of [w.meaning, ...(w.alt || [])]) {
      if (/\(\s*\)/.test(x) || !core(x)) err(`${where}: 괄호 표기 오류 "${x}"`);
    }
    // also: RECALL에서만 인정하는 흔한 뜻. 자기 뜻과 겹치지 않아야 한다(다른 단어와 겹치는 것은 괜찮다)
    if (w.also) {
      const own = new Set([w.meaning, ...(w.alt || [])].map(core));
      if (!Array.isArray(w.also) || !w.also.length) err(`${where}: also가 비어 있음`);
      else w.also.forEach((x) => { if (!core(x) || own.has(core(x))) err(`${where}: also가 비었거나 겹침 "${x}"`); own.add(core(x)); });
    }
    const acc = [w.meaning, ...(w.alt || [])].map(norm);
    if (new Set(acc).size !== acc.length) err(`${where}: 허용 답 중복 ${JSON.stringify([w.meaning, ...(w.alt || [])])}`);
  }
}
// 모호성: 역방향 문제는 대표 뜻(meaning)을 보여주고 단어를 묻는다.
// 어떤 단어의 대표 뜻이 다른 단어의 허용 뜻(meaning + alt)에 들어 있으면 정답이 둘이 되므로 오류.
// 대표 뜻이 아닌 보조 뜻(alt)끼리 겹치는 것은 문제 화면에 나오지 않으므로 참고로만 알린다.
// (TEST 오답 선택지는 앱에서 허용 뜻이 겹치는 단어를 아예 빼므로 이 경우도 안전하다)
const notes = [];
for (const subj of ["ENG", "HNJ"]) {
  const words = [];
  DATA.filter((s) => s.subject === subj).forEach((s) => s.words.forEach((w) => words.push({ s: s.id, w, acc: [w.meaning, ...(w.alt || [])].map(norm), cores: [w.meaning, ...(w.alt || [])].map(core) })));
  for (const a of words) for (const b of words) {
    if (a.w.id === b.w.id) continue;
    if (b.acc.includes(norm(a.w.meaning))) err(`모호: ${a.s} "${a.w.term}"의 대표 뜻 "${a.w.meaning}"이 ${b.s} "${b.w.term}"의 정답으로도 인정됨`);
    else if (b.cores.includes(norm(a.w.meaning))) err(`모호: ${a.s} "${a.w.term}"의 대표 뜻 "${a.w.meaning}"이 ${b.s} "${b.w.term}"의 괄호 뺀 뜻과 같음 → 괄호로 구분할 것`);
    else if (a.w.id < b.w.id) {
      const both = (a.w.alt || []).filter((x) => b.acc.includes(norm(x)));
      if (both.length) notes.push(`참고: "${both.join(", ")}" → ${a.s} "${a.w.term}" / ${b.s} "${b.w.term}" 보조 뜻 공유 (문제 화면에는 안 나옴)`);
    }
  }
}
// 보기 고르기에 쓰는 묶음: 없는 단어가 적혀 있으면 묶음이 조용히 무시되므로 오류로 알린다
const has = { ENG: new Set(), HNJ: new Set() };
DATA.forEach((s) => s.words.forEach((w) => has[s.subject].add(w.term)));
(window.PA_NEAR || err("PA_NEAR 없음") || []).forEach((g) => {
  if (g.length < 2 || new Set(g).size !== g.length) err(`PA_NEAR 묶음 오류: ${g.join(" ")}`);
  g.forEach((t) => { if (!has.ENG.has(t)) err(`PA_NEAR에 없는 단어: ${t}`); });
});
const HG = window.PA_HANJA_GROUPS || {};
// PA_KIN: 있는 단어만, 한 묶음에 한 번씩, 네 칸 이상, 품사와 난이도 묶음(A·B / C·D)이 같음. 모든 영단어가 한 묶음 이상에 있음
{
  const info = {}, seen = new Set();
  window.PA_DATA.filter((s) => s.subject === "ENG").forEach((s) => s.words.forEach((w) => { info[w.term] = (w.pos || s.pos) + ("AB".includes(s.level) ? 1 : 2); }));
  (window.PA_KIN || (err("PA_KIN 없음"), [])).forEach((g) => {
    const cells = g.split("|"), ws = cells.join(" ").split(" ");
    if (cells.length < 4 || new Set(ws).size !== ws.length) err(`PA_KIN 묶음 오류: ${g}`);
    if (new Set(ws.map((t) => info[t] || err(`PA_KIN에 없는 단어: ${t}`))).size > 1) err(`PA_KIN 묶음에 품사나 난이도가 섞임: ${g}`);
    ws.forEach((t) => seen.add(t));
  });
  Object.keys(info).forEach((t) => { if (!seen.has(t)) err(`PA_KIN 어느 묶음에도 없음: ${t}`); });
  (window.PA_NOT || []).forEach((g) => g.split(" ").forEach((t) => { if (!info[t]) err(`PA_NOT에 없는 단어: ${t}`); }));
}
for (const k of ["look", "part", "kind"]) {
  if (!Array.isArray(HG[k])) { err(`PA_HANJA_GROUPS.${k} 없음`); continue; }
  HG[k].forEach((g) => {
    const cs = Array.from(g);
    if (cs.length < 2 || new Set(cs).size !== cs.length) err(`PA_HANJA_GROUPS.${k} 묶음 오류: ${g}`);
    cs.forEach((c) => { if (!has.HNJ.has(c)) err(`PA_HANJA_GROUPS.${k}에 없는 한자: ${c}`); });
  });
}
const count = {}; DATA.forEach((s) => (count[s.subject] = (count[s.subject] || 0) + s.words.length));
if (errors.length) { console.error(errors.map((e) => "✗ " + e).join("\n")); console.error(`\n오류 ${errors.length}개`); process.exit(1); }
notes.forEach((n) => console.log(n));
console.log(`✓ 통과 — 세트 ${DATA.length}개, ${Object.entries(count).map(([k, v]) => k + " " + v).join(", ")}`);
