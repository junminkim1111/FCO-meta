"""FC 온라인 데이터센터의 선수 검색 폼과 결과 목록."""
import html
import xml.etree.ElementTree as ET
from difflib import get_close_matches
from functools import lru_cache
import re
import time
from pathlib import PurePosixPath

import httpx
from selectolax.parser import HTMLParser

from ..market.parser import parse_player_list, parse_player_preview
from ..market.money import format_bp, parse_bp
from ..market.roles import resolve_roles

URL = "https://fconline.nexon.com/datacenter"
FIELDS = {
    "team_color": "teamcolorid", "team_color_category": "strTeamColorCategory",
    "league": "n4LeagueId", "club": "n4TeamId", "continent": "n1Confederation",
    "nationality": "n4NationId", "preferred_foot": "preferredfoot",
    "reputation": "n1InterationalRep",
}
MULTIPLE = {"roles": "strPosition", "seasons": "strSeason", "body_types": "strPhysical"}
NUMBERS = {
    "weak_foot": ("n1FootAblity", 1, 5), "skill_moves": ("n1SkillMove", 1, 6),
    "grade": ("n1Strong", 0, 13), "team_color_bonus": ("n1TeamColor", 0, 9),
    "birth_month": ("n4BirthMonth", 1, 12), "birth_day": ("n4BirthDay", 1, 31),
    "club_year": ("n4PlayYear", 1900, 2100),
}
RANGES = {"salary": "n4Salary", "ovr": "n4Ovr", "birth_year": "n4BirthYear",
          "height": "n4Height", "weight": "n4Weight", "rating": "n4AvgPoint",
          "price": "n8PlayerGrade1"}
# 다른 도구·캔버스의 역할·자리 이름 → 데이터센터 포지션. 데이터센터의 CDM은 LDM·RDM까지 한 묶음.
# RAM·LAM은 랭커들이 윙어 카드를 쓰는 자리라 (RAM 카드의 86%가 LW·RW·LM, CAM은 8%) CAM이 아니라 윙으로 찾는다
_WINGS = ("RW", "LW", "RM", "LM")
ROLE_ALIASES = {"DM": ("CDM",), "RDM": ("CDM",), "LDM": ("CDM",), "AM": ("CAM",), "RAM": _WINGS, "LAM": _WINGS,
                "RCM": ("CM",), "LCM": ("CM",), "RCB": ("CB",), "LCB": ("CB",), "RS": ("ST",), "LS": ("ST",), "RF": ("CF",), "LF": ("CF",)}
BENCH_ONLY_SEASONS = {"110"}  # ICON TM(제한): 지금은 후보로만 쓸 수 있다. 선발이 풀리면 비우면 된다
TEXT = {"type": "string"}
INTEGER = {"type": "integer"}
STRINGS = {"type": "array", "items": TEXT}
PROPERTIES = {
    "name": {**TEXT, "description": "선수명 (부분 검색)"},
    **{k: TEXT for k in FIELDS},
    "preferred_foot": {**TEXT, "enum": ["왼발", "오른발"]},
    "team_color_category": {**TEXT, "enum": ["소속 팀컬러", "특성 팀컬러"]},
    "roles": {**STRINGS, "description": "FW(ST, CF, LW, RW), MF(CM, CAM, CDM, LM, RM), DF(CB, RB, LB, RWB, LWB), GK"},
    "seasons": STRINGS, "body_types": {**STRINGS, "items": {**TEXT, "enum": ["마름", "보통", "건장"]}},
    **{k: {**INTEGER, "minimum": lo, "maximum": hi} for k, (_, lo, hi) in NUMBERS.items()},
    "weak_foot": {**INTEGER, "minimum": 1, "maximum": 5,
                  "description": "약발. 정확히 그 값만 찾음(이상 아님: 4 이상이면 4와 5를 따로 검색). '양발'은 5"},
    "adaptation": {**INTEGER, "enum": [1, 5]},
    "club_history": {"type": "boolean", "description": "과거 소속 포함 (기본 true)"},
    "collapse_players": {"type": "boolean", "description": "동일 선수 접기"},
    "traits": {**STRINGS, "maxItems": 3}, "exclude_traits": {**STRINGS, "maxItems": 3},
    "abilities": {"type": "array", "maxItems": 3, "items": {"type": "object",
                 "properties": {"name": TEXT, "min": INTEGER, "max": INTEGER}, "required": ["name"]},
                 "description": "능력치 범위. 예: [{\"name\":\"속력\",\"min\":130}]"},
    "sort": {**TEXT, "description": "급여, OVR, 가격, 평점 또는 능력치 이름"},
    "show_stats": {**STRINGS, "maxItems": 4, "description": "결과의 stats에 넣을 능력치·키 최대 4개. 예: [\"속력\",\"키\",\"태클\"]. "
                   "sort·abilities·키 조건에 쓴 것은 저절로 들어가고, 남는 칸은 속력·가속력·몸싸움·스태미너"},
    "ascending": {"type": "boolean", "description": "sort 오름차순 (기본 내림차순)"},
    "bench": {"type": "boolean", "description": "후보(벤치)용 검색이면 true. 생략하면 선발로 못 쓰는 ICON TM(제한) 카드는 빠짐"},
    "limit": {**INTEGER, "minimum": 1, "description": "결과 최대 개수 (기본 전부, 최대 200)"},
}
for key in RANGES:
    for bound in ("min", "max"):
        PROPERTIES[f"{bound}_{key}"] = (
            {**TEXT, "description": "BP, 예: 10억 (데이터센터 단위 1,000 BP)"}
            if key == "price" else {"type": "number" if key == "rating" else "integer"}
        )


def _key(value, field=None):
    key = "".join(str(value).split()).casefold()
    if field == "strSeason":  # 우리 DB·결과 이미지의 26TOTS·26TOTY·26TOTN = 검색 폼의 26TS·26TY·26TN
        return re.sub(r"tot([syn])$", r"t\1", re.sub(r"[-_]", "", key))
    return key


@lru_cache(maxsize=1)
def _form(_day):
    response = httpx.get(URL, timeout=10)
    response.raise_for_status()
    tree = HTMLParser(response.content)
    form = tree.css_first("#form1")
    if not form:
        raise ValueError("데이터센터 검색 폼을 읽을 수 없습니다.")
    defaults = {n.attributes["name"]: n.attributes.get("value", "") for n in form.css("input[name]")
                if n.attributes.get("type") not in ("radio", "checkbox")}
    choices = {}
    labels = {}

    def add(field, label, code, *, display=None):
        if code != "":
            if label and (code != "0" or field == "strPosition"):
                labels.setdefault(field, {}).setdefault(code, display or label)
            options = choices.setdefault(field, {})
            options[_key(label, field)] = options[_key(code, field)] = code

    for a in tree.css("a[onclick]"):
        action = a.attributes["onclick"]
        m = re.search(r"Set(?:AbilitySearch|TeamColorId|TeamColorCategory)\('?([^',)]*)'?,\s*'([^']+)'", action)
        if m:
            add(m[2], a.text(strip=True), m[1])
        elif "SetTeamOption(" in action or "SetNationOption(" in action:
            add("n4LeagueId" if "SetTeamOption(" in action else "n1Confederation",
                a.text(strip=True), a.attributes["data-no"])
    for selector, field in (("position", "strPosition"), ("season", "strSeason"), ("physical", "strPhysical")):
        for n in form.css(f"input.{selector}_check[data-no]"):
            ident = n.attributes["id"]
            code = n.attributes["data-no"]
            label = form.css_first(f'label[for="{ident}"]')
            short = ident.removeprefix(selector + "_").removesuffix("_all")
            display = label.text(strip=True) if selector == "physical" and label else short.upper()
            add(field, short, code, display=display)
            if label and (label.attributes.get("title") or label.text(strip=True) not in ("", "전체")):
                add(field, label.attributes.get("title") or label.text(strip=True), code)
    return defaults, choices, labels


def _search_html(args):
    unknown = args.keys() - PROPERTIES.keys()
    if unknown:
        raise ValueError(f"지원하지 않는 검색 인자: {sorted(unknown)}")
    defaults, choices, labels = _form(int(time.time() // 86400))
    form = dict(defaults, n4PageNo="1")

    def option(field, value, argument):
        try:
            return choices[field][_key(value, field)]
        except KeyError:
            names = labels.get(field, {})
            message = f"{argument}: '{value}' 값을 찾을 수 없습니다."
            if len(names) <= 40 and names:
                message += " 허용값: " + ", ".join(names.values())
            else:
                query = _key(value, field)
                keys = [k for k, code in choices.get(field, {}).items() if code in names and not k.isdecimal()]
                matches = get_close_matches(query, keys, n=len(keys) or 1, cutoff=0.65)
                if len(query) >= 2:
                    matches.extend(k for k in keys if k.startswith(query))
                hints = dict.fromkeys(names[choices[field][k]] for k in matches)
                if hints:
                    message += " 비슷한 후보: " + ", ".join(list(hints)[:3])
            raise ValueError(message) from None

    def items(key, limit=None):
        values = args.get(key, [])
        if isinstance(values, str):
            values = [values]
        if not isinstance(values, list):
            raise ValueError(f"{key}: 목록으로 입력하세요.")
        if limit and len(values) > limit:
            raise ValueError(f"{key}: 최대 {limit}개")
        return values

    form["strPlayerName"] = args.get("name", "")
    for key, field in FIELDS.items():
        if key in args:
            form[field] = option(field, args[key], key)
    for key, field in MULTIPLE.items():
        values = items(key)
        if key == "roles":
            # 데이터센터 묶음과 같은 한국어 큰 묶음(미드필더 등)은 그대로 MF·FW·DF로 넘겨 RW·LW가 섞이지 않게 한다
            groups = {"공격수": ("FW",), "포워드": ("FW",), "미드필더": ("MF",), "수비수": ("DF",)}
            values = [r for v in map(str, values)
                      for r in groups.get("".join(v.split())) or (not v.isascii() and resolve_roles(v)) or (v,)]
            values = list(dict.fromkeys(p for v in values for p in ROLE_ALIASES.get(v.upper(), (v,))))
        values = [option(field, v, key) for v in values]
        if values:
            form[field] = "," + ",".join(values) + ","
    for key, (field, lo, hi) in NUMBERS.items():
        if key in args:
            value = args[key]
            if type(value) is not int or not lo <= value <= hi:
                raise ValueError(f"{key}: {lo}~{hi} 정수")
            form[field] = str(value)
    for key in ("club_history", "collapse_players", "ascending"):
        if key in args and type(args[key]) is not bool:
            raise ValueError(f"{key}: true/false")
    form["n1History"] = int(not args.get("club_history", True))
    form["IsSummaryPlayer"] = int(args.get("collapse_players", False))
    if args.get("adaptation", 1) not in (1, 5):
        raise ValueError("적응도는 1 또는 5")
    form["n1Grow"] = args.get("adaptation", 1) - 1
    slider_bounds = {"salary": (4, 99), "ovr": (0, 200), "birth_year": (1900, 2010),
                     "height": (140, 250), "weight": (40, 200), "rating": (0, 10),
                     "price": (0, 999900000)}
    for key, field in RANGES.items():
        if f"min_{key}" not in args and f"max_{key}" not in args:
            continue
        form[field + "Min"], form[field + "Max"] = slider_bounds[key]
        for bound in ("min", "max"):
            value = args.get(f"{bound}_{key}")
            if value is None:
                continue
            if key == "price":
                bp = parse_bp(str(value))
                value = (bp + (999 if bound == "min" else 0)) // 1000
            elif type(value) not in ((int, float) if key == "rating" else (int,)):
                raise ValueError(f"{key}: 숫자를 입력하세요")
            elif not slider_bounds[key][0] <= value <= slider_bounds[key][1]:
                raise ValueError(f"{bound}_{key}: {slider_bounds[key][0]}~{slider_bounds[key][1]} 사이")
            form[field + bound.title()] = value
        if form[field + "Min"] > form[field + "Max"]:
            raise ValueError(f"{key}: 최솟값이 최댓값보다 큽니다.")
    for key, field in (("traits", "strTrait"), ("exclude_traits", "strTraitNon")):
        for i, value in enumerate(items(key, 3), 1):
            form[field + str(i)] = option(field + str(i), value, key)
    for i, ability in enumerate(items("abilities", 3), 1):
        if not isinstance(ability, dict) or not ability.get("name") or not ({"min", "max"} & ability.keys()):
            raise ValueError("능력치 이름과 min 또는 max가 필요합니다.")
        form[f"strAbility{i}"] = option("strAbility1", ability["name"], "abilities.name")
        # The site submits both slider handles even when only one was moved.
        form[f"n1Ability{i}Min"], form[f"n1Ability{i}Max"] = 40, 200
        for bound in ("min", "max"):
            if bound in ability:
                if type(ability[bound]) is not int:
                    raise ValueError("능력치 범위는 정수입니다.")
                form[f"n1Ability{i}{bound.title()}"] = ability[bound]
        if form[f"n1Ability{i}Min"] > form[f"n1Ability{i}Max"]:
            raise ValueError("능력치 최솟값이 최댓값보다 큽니다.")
    shown = []  # 결과 표의 능력치 네 칸
    if "sort" in args:
        sort = {"급여": "salary", "ovr": "overallrating", "가격": "n8playergrade1", "평점": "n4AvgAssessmentPoint",
                "salary": "salary", "price": "n8playergrade1", "rating": "n4AvgAssessmentPoint"}.get(_key(args["sort"]))
        if not sort:
            sort = option("strSkill1", args["sort"], "sort")
            shown.append(sort)
        form["strOrderby"] = " " + sort + (" " if args.get("ascending") else " descending")
        if sort == "n8playergrade1" and args.get("ascending") and not form["n8PlayerGrade1Min"]:
            # 시세 0은 거래가 없는 카드(SH·HRT 등)라 '가장 싼 카드'로 앞에 오지 않게 뺀다 (단위 1,000 BP)
            form["n8PlayerGrade1Min"], form["n8PlayerGrade1Max"] = 1, form["n8PlayerGrade1Max"] or slider_bounds["price"][1]

    shown += [option("strSkill1", v, "show_stats") for v in items("show_stats", 4)]
    shown += [form.get(f"strAbility{i}") for i in (1, 2, 3)]
    shown += ["height"] if {"min_height", "max_height"} & args.keys() else []
    shown += [form.get(f"strSkill{i}") for i in (1, 2, 3, 4)]
    for i, code in enumerate([c for c in dict.fromkeys(shown) if c][:4], 1):
        form[f"strSkill{i}"] = code

    response = httpx.post(URL + "/PlayerList", data=form, timeout=15)
    response.raise_for_status()
    return response.text


def search_players(**args):
    limit = args.pop("limit", None)
    if limit is not None and (type(limit) is not int or limit < 1):
        raise ValueError("limit: 1 이상 정수")
    if args.pop("bench", False) is not True and not args.get("seasons"):
        # 받은 뒤 거르면 200장 상한을 못 쓰는 카드가 차지하므로 나머지 시즌만 요청한다
        _, choices, _ = _form(int(time.time() // 86400))
        args["seasons"] = sorted(set(choices.get("strSeason", {}).values()) - BENCH_ONLY_SEASONS)
    tree = HTMLParser(_search_html(args))
    stat_names = _form(int(time.time() // 86400))[2].get("strSkill1", {})
    players = []
    for row in tree.css('div[id^="area_playerunit_"]'):
        season = row.css_first(".info_top .season img")
        name = row.css_first(".info_top .name")
        if not season or not name:
            raise ValueError("데이터센터 선수 카드 형식이 변경되었습니다.")
        card = {"season": PurePosixPath(season.attributes["src"]).stem, "name": name.text(strip=True)}
        if ovr := row.css_first(".info_middle .position span[class^=skillData]"):  # 대표 포지션 OVR (grade 기준, 생략 시 1강)
            card["ovr"] = int(ovr.text(strip=True)) if ovr.text(strip=True).isdecimal() else None
        if (pay := row.css_first(".td_ar .pay")) and pay.text(strip=True).isdecimal():
            card["salary"] = int(pay.text(strip=True))
        stats = {cell.attributes["data-type"]: cell.text(strip=True) for cell in row.css(".td_ar span[data-type]")}
        card["stats"] = {stat_names.get(code, code): int(v) for code, v in stats.items() if code and v.isdecimal()}
        card.update(price_bp=None, price=None)
        if "grade" in args:
            card["grade"] = args["grade"]
            price = row.css_first(f".td_ar_bp .span_bp{card['grade']}")
            if price:
                amount = (price.attributes.get("title") or price.attributes.get("alt") or "").replace(",", "")
                if amount.isdecimal() and int(amount):  # 0 = 거래 없는 카드 (공짜가 아님) → null
                    card["price_bp"] = int(amount)
                    card["price"] = format_bp(card["price_bp"])
        players.append(card)
    if not players and not tree.css_first(".tr.empty"):
        raise ValueError("데이터센터 검색 결과를 읽을 수 없습니다.")
    return {"players": players[:limit], "stats_grade": args.get("grade", 1), "possibly_truncated": len(players) >= 200}

def season_cards(name, season):
    html = _search_html({"name": name, "seasons": [season]})
    cards = parse_player_list(html)
    if not cards and not HTMLParser(html).css_first(".tr.empty"):
        raise ValueError("데이터센터 검색 결과를 읽을 수 없습니다.")
    return cards


def card_preview(spid):
    response = httpx.post(URL + "/PlayerPreView", data={"spid": spid, "n1strong": 1,
                          "n1Grow": 0, "n1TeamColor": 0}, timeout=15)
    response.raise_for_status()
    return parse_player_preview(response.text, spid, 1)


# 인벤 선수 DB: 카드 페이지(code = 넥슨 spid)의 댓글이 그 카드의 이용자 후기다. robots.txt 허용 범위 (2026-12 확인)
INVEN_PAGE = "https://fifaonline4.inven.co.kr/dataninfo/player/?code={}"
_AD = re.compile(r"https?://|open\.kakao|팝니다|삽니다|팔아요|판매|구매합니다|팜$")


def inven_reviews(spid, limit=20, xml=None):
    """Newest user comments on the card's Inven page, without ads, links and one-liners (verbatim text and date)."""
    page = INVEN_PAGE.format(spid)
    if xml is None:
        response = httpx.post("https://fifaonline4.inven.co.kr/common/comment/cmtdata.xml.php", timeout=10,
                              data={"refidx": spid, "confidx": 450, "refcate": 450, "pg": 1, "act": "list", "searchFn": ""},
                              headers={"Referer": page, "User-Agent": "Mozilla/5.0"})
        xml = response.raise_for_status().text
    rows = []
    for item in ET.fromstring(xml).iter("item"):
        text = " ".join(html.unescape(item.findtext(".//comment") or "").split())
        if len(text) < 15 or _AD.search(text) or (text.endswith("?") and len(text) < 30):
            continue
        rows.append({"date": item.findtext(".//postdate") or "", "text": text[:300]})
    rows.sort(key=lambda r: r["date"], reverse=True)
    return {"source": page, "reviews": rows[:limit], "total": len(rows)}
