"""녹화본에 나온 스쿼드 3개를 사이트의 상태 형식으로 만든다 → capture/squads.json. 값이 녹화본과 다르면 멈춘다.
실행: (fco-meta에서) .venv/bin/python promo/1226CLAUDE/capture/squads.py"""
import json, sqlite3, sys
from pathlib import Path
from fco_meta.web import squad_maker as sm

here = Path(__file__).parent
conn = sqlite3.connect("file:data/fco_meta.sqlite?mode=ro", uri=True, check_same_thread=False)
K23 = conn.execute("select c.spid from card c join meta_season s using(season_id) where c.name='조현우' and c.salary=17 and s.class_name like '%23%'").fetchall()
print("조현우 K23", K23)
억, 만 = 10**8, 10**4
# 자리: (sp_id, 강화, 녹화본 가격 BP, 녹화본 OVR)
KOREA = {"LS": (864200104, 10, 83*억+3000*만, 153), "RS": (861191208, 11, 110*억, 149), "LM": (864039943, 10, 28*억+7000*만, 153),
         "RM": (864226380, 11, 35*억+6000*만, 150), "LDM": (883268342, 10, 7*억+1600*만, 149), "RDM": (883238089, 10, 15*억+3000*만, 151),
         "LB": (853261078, 10, 8*억+1700*만, 146), "RB": (853199231, 10, 6*억+4100*만, 146), "LCB": (883267401, 10, 9*억+5600*만, 151),
         "RCB": (864136600, 11, 35*억+8000*만, 152), "GK": (K23[0][0], 10, 1*억+8400*만, 134)}
KOREA_MO = {**KOREA, "RM": (883238173, 11, 25*억+3000*만, 152)}
NOIZ = {"ST": (100191208, 11, 2060*억, 157), "CAM": (864200104, 11, 525*억, 154), "LM": (861039943, 11, 34*억+7000*만, 152),
        "RM": (864226380, 11, 35*억+6000*만, 151), "LDM": (864140053, 11, 61*억+9000*만, 154), "RDM": (864180283, 11, 24*억+5000*만, 153),
        "LB": (830268342, 13, 4980*만, 150), "LCB": (883267401, 11, 38*억+4000*만, 154), "RCB": (864136600, 11, 35*억+8000*만, 153),
        "RB": (830269093, 13, 7800*만, 150), "GK": (277212432, 13, 93*만, 144)}
REC = {"korea": ("4-2-2-2", KOREA, 312, 149, 342), "korea_mo": ("4-2-2-2", KOREA_MO, 313, 149, 332), "noiz": ("4-2-2-1-1", NOIZ, 315, 152, 2817)}
out, bad = {}, []
for key, (fm, cards, sal, ovr, val) in REC.items():
    _, tpl = sm.formation_slots(fm)
    sp = {t["slot"]: cards[t["slot"]] for t in tpl}
    raw = {"title": "@구단주명" if key == "noiz" else "스쿼드메이커", "formation": fm, "adap": 5,
           "slots": [{"index": t["index"], "player": {"sp_id": sp[t["slot"]][0], "grade": sp[t["slot"]][1]}} for t in tpl]}
    st = sm.normalize_squad_state(conn, raw)
    for s in st["slots"]:
        p, (_, _, price, o) = s["player"], cards[s["slot"]]
        if (p.get("final_ovr") or p["ovr"]) != o: bad.append((key, s["slot"], p["name"], p.get("final_ovr"), p["ovr"], "녹화본", o))
        p["price_bp"], p["price"] = price, sm.format_bp(price)  # 시세는 녹화 시각 값으로 고정
        p["prices"] = {**(p.get("prices") or {}), str(p["grade"]): price}
    st["totals"] = sm._compute_totals(st["slots"], st["subs"], st["team_colors_detail"])
    t = st["totals"]; got = (t["total_salary"], int(t["avg_ovr"] + .5), int(t["total_price_bp"] / 억 + .5))  # 화면과 같은 반올림
    print(key, got, t["total_price"], "traits", [s["player"].get("new_traits") for s in st["slots"]][:3])
    if got != (sal, ovr, val): bad.append((key, got, "녹화본", (sal, ovr, val)))
    out[key] = st
for k, fm in (("empty424", "4-2-4"), ("empty4222", "4-2-2-2")):
    out[k] = sm.normalize_squad_state(conn, {"title": "스쿼드메이커", "formation": fm, "adap": 5, "slots": []})
(here / "squads.json").write_text(json.dumps(out, ensure_ascii=False))
print("다른 값:", *bad, sep="\n  ") if bad else print("녹화본과 모두 일치")
sys.exit(bool(bad))
