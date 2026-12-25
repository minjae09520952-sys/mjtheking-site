#!/usr/bin/env python3
"""TEST 보기 표(js/data/english-close.js) 만들기

  python3 tools/close/build.py 벡터파일.gz      # GloVe 형식: 한 줄에 "단어 숫자 숫자 …"

단어마다 뜻이 가장 가까운 단어 12개와 철자가 닮은 단어 2개를 골라 표로 적는다.
 - 후보: kin.txt(손으로 만든 묶음)와 more.txt(따로 붙인 짝). 품사가 같고, 난이도는 A·B끼리, C·D끼리.
 - 순서: 단어 벡터의 코사인 유사도(가까울수록 헷갈림) + 여러 묶음에 함께 있으면 조금 더.
 - 뺌: 인정하는 뜻(meaning·alt·also)이 겹치는 단어, kin.txt의 같은 칸, english.js의 PA_NOT, near.txt.
벡터는 순서를 매기는 데만 쓰고 사이트에는 올리지 않는다. (만들 때 쓴 것: GloVe Wikipedia+Gigaword 200차원, 공개 도메인)
단어를 추가하거나 뜻·묶음을 고치면 다시 돌리고, 이어서 check-data.js 와 check-problems.js 를 돌린다."""
import sys, os, re, json, gzip, subprocess, itertools, collections, math
HERE = os.path.dirname(os.path.abspath(__file__)); ROOT = os.path.join(HERE, "..", "..")
N, LIKE = 12, 2
B64 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_-"
js = 'global.window={};require(process.argv[1]);console.log(JSON.stringify([window.PA_DATA.filter(s=>s.subject==="ENG"),window.PA_NOT]))'
SETS, NOTS = json.loads(subprocess.run(["node", "-e", js, os.path.join(ROOT, "js/data/english.js")], capture_output=True, text=True, check=True).stdout)
W = {}
for s in SETS:
    for w in s["words"]:
        w.update(level=s["level"], key=("1" if s["level"] in "AB" else "2") + (w.get("pos") or s["pos"]), n=int(w["id"][6:]))
        W[w["term"]] = w
core = lambda t: re.sub(r"[\s.,·~!?'\"()\-]", "", re.sub(r"\([^)]*\)", "", t)).lower()
for w in W.values(): w["means"] = {core(m) for m in [w["meaning"]] + w.get("alt", []) + w.get("also", [])}
pair = lambda a, b: (a, b) if a < b else (b, a)
def lines(name):
    for ln in open(os.path.join(HERE, name), encoding="utf8"):
        ln = ln.strip()
        if ln: yield ln
kin, same, cells = collections.Counter(), set(), []
cur = None
for ln in lines("kin.txt"):
    if ln[0] == "#": cur = ln[1:] if re.match(r"^#[12][NVA]$", ln) else cur; continue
    cs = [c.split() for c in ln.split("|")]
    for t in itertools.chain(*cs):
        if t not in W or W[t]["key"] != cur: sys.exit(f"kin.txt: '{t}'는 {cur}에 없는 단어")
    for c in cs:
        if len(c) > 1:
            same.update(pair(a, b) for a, b in itertools.combinations(c, 2))
            if " ".join(sorted(c)) not in cells: cells.append(" ".join(sorted(c)))
    for c, d in itertools.combinations(cs, 2):
        for a in c:
            for b in d: kin[pair(a, b)] += 1
for ln in lines("more.txt"):
    if ln[0] == "#": continue
    a, rest = ln.split(":")
    for b in rest.split():
        if a not in W or b not in W or W[a]["key"] != W[b]["key"]: sys.exit(f"more.txt: '{a}: {b}'를 붙일 수 없음")
        kin[pair(a, b)] += 1
block = same | {pair(a, b) for g in NOTS for a, b in itertools.combinations(g.split(), 2)}
for ln in lines("near.txt"):
    if ln[0] != "#": block |= {pair(a, b) for a, b in itertools.combinations(ln.split(), 2) if a in W and b in W and not kin[pair(a, b)]}
V = {}
with (gzip.open if sys.argv[1].endswith(".gz") else open)(sys.argv[1], "rt", encoding="utf8") as f:
    for ln in f:
        t, _, r = ln.partition(" ")
        if t in W:
            v = [float(x) for x in r.split()]; n = math.sqrt(sum(x * x for x in v)); V[t] = [x / n for x in v]
missing = [t for t in W if t not in V]
if missing: print("벡터가 없는 단어(묶음 순서로만 고름):", missing)
sim = lambda a, b: sum(x * y for x, y in zip(V[a], V[b])) if a in V and b in V else 0.2
ok = lambda a, b: a != b and pair(a, b) not in block and not (W[a]["means"] & W[b]["means"])
def bigrams(t): t = "^" + t + "$"; return collections.Counter(t[i:i + 2] for i in range(len(t) - 1))
BG = {t: bigrams(t) for t in W}
def alike(a, b): return 2 * sum((BG[a] & BG[b]).values()) / (sum(BG[a].values()) + sum(BG[b].values()))
byKey, near = collections.defaultdict(list), collections.defaultdict(list)
for t, w in W.items(): byKey[w["key"]].append(t)
for (a, b), k in kin.items():
    if k and ok(a, b): near[a].append((b, k)); near[b].append((a, k))
code = lambda w: B64[w["n"] >> 6] + B64[w["n"] & 63]
table = {}
for t, w in W.items():
    r = sorted(((sim(t, o) + .04 * min(k - 1, 3) + (.02 if W[o]["level"] == w["level"] else 0), o) for o, k in near[t]), reverse=True)[:N]
    top = [o for _, o in r]
    if len(top) < 6: print("가까운 단어가 적음:", t, top)
    sp = sorted(((alike(t, o), o) for o in byKey[w["key"]] if o not in top and ok(t, o)), reverse=True)
    sp = [o for s, o in sp if s >= .6][:LIKE]
    table[w["n"]] = "".join(code(W[o]) for o in top).ljust(N * 2, "0") + "".join(code(W[o]) for o in sp).ljust(LIKE * 2, "0")
last = max(table); rows = [table.get(n, "0" * (N + LIKE) * 2) for n in range(1, last + 1)]
out = ["/* PLUS_ALPHA — 영단어 TEST 보기 표. tools/close/build.py 가 만든 파일이므로 직접 고치지 않는다.",
       " * PA_CLOSE: 단어 번호(ENG_W_000001 = 1번) 순서로 한 단어에 28글자. 두 글자가 단어 번호 하나(64진수), 00은 빈칸.",
       " *   앞의 12개 = 뜻이 가까운 순서, 뒤의 2개 = 철자가 닮은 단어.",
       " * PA_SAME: 뜻이 비슷해서 한 문제의 보기에 함께 넣지 않는 단어 묶음. */", "window.PA_CLOSE = ["]
out += ['  "' + "".join(rows[i:i + 10]) + '"' + ("," if i + 10 < len(rows) else "") for i in range(0, len(rows), 10)]
out += ['].join("");', "window.PA_SAME = ["] + ['  "' + c + '"' + ("," if i < len(cells) - 1 else "") for i, c in enumerate(cells)] + ["];", ""]
open(os.path.join(ROOT, "js/data/english-close.js"), "w", encoding="utf8").write("\n".join(out))
print(f"단어 {len(W)}개, 함께 낼 수 있는 쌍 {sum(len(x) for x in near.values()) // 2}개, 파일 {os.path.getsize(os.path.join(ROOT, 'js/data/english-close.js')) // 1024}KB")
