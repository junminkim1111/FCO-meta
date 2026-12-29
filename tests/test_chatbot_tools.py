"""New chatbot tools: squad, value sort, player summary, meta trends, evidence lines."""

import json
from collections import Counter
import sqlite3
from unittest.mock import patch

import pytest
from test_analytics import db  # noqa: F401  (fixture: 아스널 4명 랭커)
from test_chatbot import toolbox  # noqa: F401  (볼란치 카드 시세 포함)
from test_top_rankers import setup

from fco_meta.analytics import ALL_FORMATIONS, role_slots
from fco_meta.chatbot import RuleBot, Toolbox
from fco_meta.chatbot.tools import _choose, _choose_floored, normalize_formation

OLDER = "2026-09-21T20:00:00+09:00"


def run(tb, name, args):
    content, is_error = tb.run(name, args)
    assert not is_error, content
    return json.loads(content)


@pytest.mark.parametrize(
    ("text", "expected"),
    [("4231", "4-2-3-1"), ("4-2-3-1", "4-2-3-1"), ("442", "4-4-2"), ("4 4 2 (2)", "4-4-2(2)"), ("4422", "4-4-2(2)"),
     ("전체", None), (None, None), ("9-9", "9-9")],
)  # fmt: skip
def test_normalize_formation(text, expected):
    assert normalize_formation(text) == expected


def test_role_slots_from_matching_squads(db):  # noqa: F811
    # A·B만 실제 배치가 4-2-3-1 (D는 스냅샷만 4-2-3-1이고 4-4-2로 경기)
    assert role_slots(db.conn, "4-2-3-1") == ({"GK": 1, "CB": 2, "RB": 1, "LB": 1, "DM": 2, "CAM": 1, "RAM": 1, "LAM": 1, "ST": 1}, 2)
    assert role_slots(db.conn, "3-4-3") == ({}, 0)


def test_matchups_share_scan_and_refresh_when_inputs_change(tmp_path, fixture_html, monkeypatch):
    from fco_meta.chatbot import tools
    from fco_meta.pipeline.formation import FormationTable, signature
    from test_pipeline import F4231

    storage, _, _ = setup(tmp_path, fixture_html)
    tb = Toolbox(storage.conn)
    with patch.object(tools, "all_formation_matchups", wraps=tools.all_formation_matchups) as aggregate:
        first = run(tb, "get_formation_overview", {"formation": "4231"})["matchups"]
        assert first["games"] > 0
        assert run(tb, "get_formation_overview", {"formation": "442"})["matchups"]["games"] > 0
        aggregate.assert_called_once()

    positions = signature(pos for pos, _ in F4231)
    monkeypatch.setattr(FormationTable, "load", lambda: FormationTable({positions: "new"}))
    assert not run(tb, "get_formation_overview", {"formation": "4231"})["matchups"]["games"]
    assert tb._formation_matchups("new") == first
    storage.conn.execute("DELETE FROM match_team")
    assert tb._formation_matchups("new")["games"] == 0
    storage.conn.rollback()
    assert tb._formation_matchups("new") == first
    with sqlite3.connect(tmp_path / "db.sqlite") as writer:
        writer.execute("DELETE FROM match_team")
    assert tb._formation_matchups("new")["games"] == 0


def test_available_data_uses_latest_snapshot_per_team_and_mode(toolbox):
    conn = toolbox.conn
    conn.execute("DELETE FROM usage_sample")
    conn.executemany(
        "INSERT INTO usage_sample VALUES (?, ?, ?, '*', ?, 1, 1, 'now')",
        [("old", "1vs1", 0, 0), ("recent", "1vs1", 0, 1), ("old", "manager", 0, 0), ("old", "1vs1", 1021, 0)],
    )
    combos = run(toolbox, "list_available_data", {})["combos"]
    assert sorted((r["mode"], r["team_color"], r["data_as_of"]) for r in combos) == [("1vs1", toolbox._scope_name(1021), "old")]
    combos = run(toolbox, "list_available_data", {"mode": "manager"})["combos"]  # 감독모드는 감독모드 조합만
    assert [(r["mode"], r["team_color"], r["data_as_of"]) for r in combos] == [("manager", toolbox._scope_name(0), "old")]


def test_recommend_squad_fills_every_slot_once(toolbox):  # noqa: F811
    r = run(toolbox, "recommend_squad", {"team_color": "아스날", "formation": "4231"})
    assert r["formation"] == "4-2-3-1" and r["formation_source"] == "requested" and r["sample_size"] == 3
    assert [s["role"] for s in r["lineup"]] == ["GK", "CB", "CB", "RB", "LB", "DM", "DM", "CAM", "RAM", "LAM", "ST"]
    pids = [s["pid"] for s in r["lineup"]]
    assert len(set(pids)) == 11  # 같은 선수를 두 자리에 넣지 않음
    dms = [s for s in r["lineup"] if s["role"] == "DM"]
    assert [(s["player"], s["card"]["season"]) for s in dms] == [("볼란치R", "S250"), ("볼란치L", "ICON")]
    assert r["total_price"] == "12억" and len(r["unpriced_players"]) == 9  # 볼란치 카드만 시세 있음

    r = run(toolbox, "recommend_squad", {"team_color": "아스널"})
    assert (r["formation_source"], r["formation"]) == ("most_used", "4-2-3-1")
    assert r["salary_floor"] == {"target": 310, "met": False, "automatic": True}


def test_unnamed_team_color_is_drawn_by_ranker_share_unless_a_player_or_chemistry_decides(toolbox):  # noqa: F811
    arsenal = toolbox._scope("아스널")[0]
    toolbox._unfiltered_snapshots = lambda: [("x", 10_000)]
    toolbox._team_color_counts = lambda *a: Counter({arsenal: 30, 999_999: 70})  # 스쿼드가 수집되지 않은 팀컬러는 뽑지 않는다
    r = run(toolbox, "recommend_squad", {})
    assert r["team_color"] == r["picked"]["team_color"]["name"] and r["picked"]["team_color"]["usage_rank"] == 1
    assert "picked" not in run(toolbox, "recommend_squad", {"slots": "DM,DM"})  # 두세 자리 조합은 팀컬러를 정하지 않는다


def test_unnamed_team_color_with_card_conditions_compares_teams_spot_by_spot(toolbox, monkeypatch):  # noqa: F811
    from fco_meta.chatbot import tools

    conn, wide, st = toolbox.conn, 700000001, 700000002  # 측면·톱 조건에 맞는 카드
    monkeypatch.setattr(tools, "COMPARE_MIN_SAMPLE", 10)
    arsenal, chelsea, liverpool, spurs = (toolbox._scope(n)[0] for n in ("아스널", "첼시", "리버풀", "토트넘 홋스퍼"))
    as_of = conn.execute("SELECT MAX(data_as_of) FROM usage_sample").fetchone()[0]
    conn.execute("DELETE FROM usage_sample WHERE formation = '*'")
    conn.execute("DELETE FROM usage_stats WHERE formation = '*'")
    conn.executemany(
        "INSERT INTO card_detail (spid, grade, positions, traits, summary, stats, clubs, fetched_at, left_foot, right_foot)"
        " VALUES (?, 1, '{}', ?, '{}', '{}', '[]', 'x', 5, ?)",
        [(wide, "[]", 5), (st, '["아크로바틱 피니셔"]', 5), (700000003, '["아크로바틱 피니셔"]', 4)],
    )

    def team(tc, squads, *cards):
        conn.execute("INSERT INTO usage_sample VALUES (?, '1vs1', ?, '*', 0, ?, ?, 'now')", (as_of, tc, squads, squads))
        conn.executemany(
            "INSERT INTO usage_stats (data_as_of, mode, team_color_id, formation, strict, role, sp_id, pid, season_id, ranker_count,"
            " sample_size, usage_rate, grade_dist, computed_at) VALUES (?, '1vs1', ?, '*', 0, ?, ?, ?, 700, ?, ?, 0, '{}', 'now')",
            [(as_of, tc, role, sp, sp % 1_000_000, n, squads) for role, sp, n in cards])  # fmt: skip

    bad = 700000003  # 약발 4
    team(arsenal, 20, ("RM", wide, 10), ("LAM", bad, 10), ("ST", st, 10), ("ST", bad, 10))  # 50% × 50%: 서로 다른 랭커의 카드여도 센다
    team(chelsea, 20, ("RM", wide, 18), ("LM", bad, 2), ("ST", st, 2), ("ST", bad, 18))  # 90% × 10%: 한쪽만 강하다
    team(liverpool, 20, ("RM", wide, 20), ("ST", bad, 20))  # 톱에 맞는 카드가 없다
    team(spurs, 9, ("RM", wide, 9), ("ST", st, 9))  # 표본이 적다
    team(0, 50, ("RM", 700000099, 50))  # 클럽·국가 외 범위는 prefetch 전에 거른다
    conn.commit()
    seen_prefetch = []
    orig_prefetch = toolbox._prefetch_cards
    toolbox._prefetch_cards = lambda ids, **kw: (ids := list(ids), seen_prefetch.extend(ids), orig_prefetch(ids, **kw))
    wants = {"min_weak_foot": [{"role": r, "min_weak_foot": 5} for r in ("윙어", "ST")], "trait_rules": [{"roles": ["ST"], "traits": ["아크로"]}]}
    teams = toolbox._teams_by_card_rules(toolbox._squad_knobs(**wants))
    assert 700000099 not in seen_prefetch
    assert [(t["id"], t["squads"], t["share"]) for t in teams] == [
        (arsenal, 20, {"윙어": 0.5, "ST": 0.5}), (chelsea, 20, {"윙어": 0.9, "ST": 0.1})]  # fmt: skip
    both = toolbox._teams_by_card_rules(toolbox._squad_knobs(min_weak_foot=wants["min_weak_foot"]))
    assert set(both[0]["share"]) == {"윙어", "ST"}  # 조건이 같아도 자리는 따로 센다
    for group in ("공격수", "미드필더"):
        grouped = toolbox._teams_by_card_rules(toolbox._squad_knobs(min_weak_foot=[{"role": group, "min_weak_foot": 5}]))
        assert grouped and list(grouped[0]["share"]) == [group]
    mixed = toolbox._teams_by_card_rules(toolbox._squad_knobs(trait_rules=[{"roles": ["LAM"], "traits": ["아크로"]}, {"traits": ["아무"]}]))
    assert mixed and set(mixed[0]["share"]) == {"LAM", "나머지 자리"}
    assert mixed[0]["roles"][0].isdisjoint(mixed[0]["roles"][1])
    assert toolbox._teams_by_card_rules({}) == []


def test_card_conditions_pick_the_best_team_that_fills_or_fall_back_to_a_random_one(toolbox):  # noqa: F811
    arsenal, chelsea = toolbox._scope("아스널")[0], toolbox._scope("첼시")[0]
    row = lambda tc, *roles: {"id": tc, "team_color": toolbox._scope_name(tc), "squads": 100, "roles": [set(roles)], "share": {"DM": 0.5}}  # noqa: E731
    toolbox.conn.execute("UPDATE card_detail SET left_foot = 5, right_foot = 5")
    toolbox.conn.commit()
    toolbox._unfiltered_snapshots = lambda: [("x", 10_000)]
    toolbox._team_color_counts = lambda *a: Counter({arsenal: 30})
    wants = {"min_weak_foot": [{"role": "DM", "min_weak_foot": 5}]}
    toolbox._teams_by_card_rules = lambda knobs: [row(chelsea, "DM"), row(arsenal, "DM")]  # 첼시는 랭커 기록이 없어 못 짠다
    r = run(toolbox, "recommend_squad", wants)
    assert r["team_color"] == "아스널" and r["picked"]["teams"] == [{"team_color": "아스널", "squads": 100, "share": {"DM": 0.5}}]
    assert "자리별 비율" in r["picked"]["note"]
    assert "picked" not in run(toolbox, "recommend_squad", {**wants, "team_color": "아스널"})
    toolbox._teams_by_card_rules = lambda knobs: [row(arsenal, "CF")]  # 조건을 건 자리가 포메이션에 없다
    r = run(toolbox, "recommend_squad", wants)
    assert "teams" not in r["picked"] and "무작위" in r["picked"]["note"]
    toolbox._teams_by_card_rules = lambda knobs: [row(arsenal, "DM")]
    toolbox.conn.execute("UPDATE card_detail SET left_foot = 4")  # 조건에 맞는 볼란치가 없어 자리를 못 채운다
    toolbox.conn.commit()
    assert "teams" not in run(toolbox, "recommend_squad", wants)["picked"]  # 볼란치가 없는 4-4-2로만 채워진다
    assert "teams" not in run(toolbox, "recommend_squad", {**wants, "formation": "4231"})["picked"]
    toolbox._teams_by_card_rules = lambda knobs: [row(arsenal, "GK")]
    r = run(toolbox, "recommend_squad", wants)  # 채워지는 포메이션에 그 자리가 있으면 그 포메이션으로
    assert r["formation"] == "4-4-2" and r["picked"]["teams"]
    # 대표 포메이션(4-4-2)이 다 채워져도 조건 자리(DM)가 없으면 그 자리가 있는 포메이션(4-2-3-1)으로 옮긴다
    toolbox.conn.execute("UPDATE card_detail SET left_foot = 5, right_foot = 5")
    as_of = toolbox.conn.execute("SELECT MAX(data_as_of) FROM usage_sample WHERE team_color_id = ?", (arsenal,)).fetchone()[0]
    toolbox.conn.execute("INSERT OR REPLACE INTO usage_sample VALUES (?, '1vs1', ?, '4-4-2', 0, 100, 100, 'x')", (as_of, arsenal))
    toolbox.conn.commit()
    toolbox._teams_by_card_rules = lambda knobs: [row(arsenal, "DM")]
    r = run(toolbox, "recommend_squad", wants)
    assert r["formation"] == "4-2-3-1" and r["picked"]["teams"] and "formation_note" not in r


def test_card_conditions_move_to_the_same_side_when_the_formation_has_no_such_spot(toolbox):  # noqa: F811
    toolbox.conn.execute("UPDATE card_detail SET left_foot = 4, right_foot = 5, traits = '[\"트릭스터\"]'")
    toolbox.conn.commit()
    args = {"team_color": "아스널", "formation": "4231"}  # 측면이 RAM·LAM
    side = lambda r: next(s for s in r["lineup"] if s["role"] == "RAM").get("pid")  # noqa: E731
    assert side(run(toolbox, "recommend_squad", args)) is not None
    assert side(run(toolbox, "recommend_squad", {**args, "min_weak_foot": [{"role": "RW", "min_weak_foot": 5}]})) is None
    assert side(run(toolbox, "recommend_squad", {**args, "min_weak_foot": [{"role": "RW", "min_weak_foot": 5}, {"role": "RAM", "min_weak_foot": 4}]})) is None
    assert side(run(toolbox, "recommend_squad", {**args, "min_weak_foot": [{"role": "RW", "min_weak_foot": 5}, {"role": "RM", "min_weak_foot": 4}]})) is None
    assert side(run(toolbox, "recommend_squad", {**args, "trait_rules": [{"roles": ["RAM"], "traits": ["트릭스터"]}]})) is not None
    assert side(run(toolbox, "recommend_squad", {**args, "trait_rules": [{"roles": ["RW"], "traits": ["스피드스터"]}, {"roles": ["RAM"], "traits": ["트릭스터"]}]})) is None


def test_unnamed_formation_always_uses_the_most_used_formation(toolbox):  # noqa: F811
    tc = toolbox._scope("아스널")[0]
    as_of = toolbox.conn.execute("SELECT MAX(data_as_of) FROM usage_sample WHERE team_color_id = ?", (tc,)).fetchone()[0]
    toolbox.conn.execute(
        "INSERT INTO usage_sample VALUES (?, '1vs1', ?, '4-2-2-2', 0, 100, 100, 'x')", (as_of, tc),
    )
    args = {"team_color": "아스널"}
    assert {run(toolbox, "recommend_squad", args)["formation"] for _ in range(4)} == {"4-2-2-2"}


def test_recommend_squad_budget_swaps_cheapest_loss_first(toolbox):  # noqa: F811
    r = run(toolbox, "recommend_squad", {"team_color": "아스널", "formation": "4-2-3-1", "max_total_price_bp": 1_000_000_000})
    dms = [(s["player"], s["card"]["season"]) for s in r["lineup"] if s["role"] == "DM"]
    # 같은 선수(볼란치R)의 싼 시즌 카드로 바꾸면 사용률 손실 없이 2억 5,000만 절약
    assert dms == [("볼란치R", "S300"), ("볼란치L", "ICON")]
    assert r["budget"]["within_budget"] and r["total_price_bp"] == 950_000_000

    r = run(toolbox, "recommend_squad", {"team_color": "아스널", "formation": "4-2-3-1", "max_total_price_bp": 500_000_000})
    assert not r["budget"]["within_budget"] and "한도를 넘음" in r["note"]  # 볼란치L은 더 싼 대안이 없음


def test_recommend_squad_without_matching_squads(toolbox):  # noqa: F811
    r = run(toolbox, "recommend_squad", {"team_color": "아스널", "formation": "3-4-3"})
    assert r["lineup"] == [] and "포지션 구성을 알 수 없음" in r["note"]


def test_recommend_players_price_sort(toolbox):  # noqa: F811
    toolbox.conn.execute("UPDATE card_price SET price = 10000000 WHERE spid = 101000011")
    toolbox.conn.commit()
    args = {"team_color": "아스널", "formation": "4-2-3-1", "role": "DM"}
    assert [p["season"] for p in run(toolbox, "recommend_players", args)["players"]] == ["ICON", "S250", "S300"]
    r = run(toolbox, "recommend_players", {**args, "sort": "price"})  # 싼 순: ICON 1,000만 < S300 5,000만 < S250 3억
    assert [p["season"] for p in r["players"]] == ["ICON", "S300", "S250"] and "가성비" in r["definitions"]["sort"]
    assert [p["season"] for p in run(toolbox, "recommend_players", {**args, "sort": "price", "min_usage_rate": 0.5})["players"]] == ["ICON"]
    assert run(toolbox, "recommend_players", {**args, "sort": "price", "min_usage_rate": 0.9})["players"] == []
    assert toolbox.run("recommend_players", {**args, "sort": "cheap"})[1] is True


def test_recommend_players_lowers_the_grade_to_fit_the_budget(toolbox):  # noqa: F811
    # 볼란치L ICON: 랭커들은 11강(30억)을 쓴다. 10억이면 같은 카드를 예산 안의 가장 높은 강화로 (9강 8억), 8강 아래로는 안 내린다
    toolbox.conn.execute("""UPDATE usage_stats SET grade_dist = '{"11": 2}' WHERE sp_id = 101000011""")
    toolbox.conn.executemany(
        "INSERT INTO card_price (spid, grade, price, fetched_at) VALUES (101000011, ?, ?, '2026-09-28T12:00:00+00:00')",
        [(7, 200_000_000), (8, 400_000_000), (9, 800_000_000), (10, 1_500_000_000), (11, 3_000_000_000)],
    )
    toolbox.conn.commit()
    args = {"team_color": "아스널", "formation": "4-2-3-1", "role": "DM"}
    top = run(toolbox, "recommend_players", {**args, "max_price_bp": 1_000_000_000})["players"][0]
    card = top["cards"][0]
    assert (top["season"], card["most_used_grade"], card["ranker_grade"], card["price_at_most_used_grade"]["price"]) == ("ICON", 9, 11, "8억")
    # 3억: 8강(4억)도 넘으면 7강으로 내리지 않고 그 카드는 빠진다
    assert "ICON" not in [p["season"] for p in run(toolbox, "recommend_players", {**args, "max_price_bp": 300_000_000})["players"]]
    assert run(toolbox, "recommend_players", {**args, "max_price_bp": "10억"})["players"][0]["cards"][0]["most_used_grade"] == 9  # 금액 표기 그대로
    # 예산이 없으면 랭커들이 쓰는 11강 그대로
    card = run(toolbox, "recommend_players", args)["players"][0]["cards"][0]
    assert card["most_used_grade"] == 11 and "ranker_grade" not in card


def test_player_detail_summary_in_scope(toolbox):  # noqa: F811
    r = run(toolbox, "get_player_detail", {"name": "볼란치R", "team_color": "아스널"})
    (p,) = r["players"]
    assert p["scope"] == {"team_color": "아스널", "formation": "전체", "sample_size": 4, "data_as_of": "2026-09-28T20:00:00+09:00"}
    (role,) = p["roles"]
    assert (role["role"], role["rank_in_role"], role["players_in_role"], role["usage_rate"]) == ("DM", 1, 2, 0.5)
    assert [c["price_at_most_used_grade"]["price"] for c in role["cards"]] == ["3억", "5,000만"]
    assert p["usage_history"] is None  # 스냅샷 1개
    assert r["usage"] and r["usage"][0]["team_color"] == "아스널"  # 웹 화면이 쓰는 기존 필드 유지

    # 범위 안에 데이터가 없으면 요약은 비지만 찾지 못했다고 하지는 않음
    r = run(toolbox, "get_player_detail", {"name": "볼란치R", "formation": "4-2-3-1"})
    assert r["players"] == [] and r["usage"]


def test_player_detail_prices_use_latest_collection_for_each_grade(toolbox):
    args = {"name": "볼란치R", "team_color": "아스널"}
    spid = run(toolbox, "get_player_detail", args)["usage"][0]["sp_id"]
    toolbox.conn.executemany(
        "INSERT INTO card_price (spid, grade, price, fetched_at) VALUES (?, ?, ?, ?)",
        [
            (spid, 7, 100, "2026-10-01"),
            (spid, 7, 200, "2026-10-02"),
            (spid, 8, 300, "2026-10-01"),
            (spid, 8, None, "2026-10-02"),
        ],
    )
    prices = {p["grade"]: p["price_bp"] for p in run(toolbox, "get_player_detail", args)["prices"] if p["sp_id"] == spid}
    assert prices[7] == 200 and 8 not in prices
    assert toolbox._price(spid, 7)["fetched_at"] == "2026-10-02"
    assert toolbox._price(spid, 8) is None


def copy_snapshot(conn, as_of, older):
    """Duplicate every row of one snapshot under an older data_as_of."""
    conn.row_factory = sqlite3.Row
    for table in ("crawl_run", "ranker_snapshot", "ranker_team_color", "usage_sample", "usage_stats"):
        rows = conn.execute(f"SELECT * FROM {table} WHERE data_as_of = ?", (as_of,)).fetchall()
        cols = [c for c in rows[0].keys() if c != "id"]
        conn.executemany(
            f"INSERT INTO {table} ({', '.join(cols)}) VALUES ({', '.join('?' * len(cols))})",
            [[older if c == "data_as_of" else r[c] for c in cols] for r in rows],
        )
    conn.commit()


def test_meta_trends(tmp_path, fixture_html):
    storage, as_of, targets = setup(tmp_path, fixture_html, top=10)
    conn = storage.conn
    conn.execute("INSERT INTO meta_spid VALUES (101000011, '볼란치L'), (101000025, '스트라이커')")
    copy_snapshot(conn, as_of, OLDER)
    # 일주일 전에는 볼란치L을 아무도 쓰지 않았고, 1위 랭커의 포메이션이 달랐다
    conn.execute("DELETE FROM usage_stats WHERE data_as_of = ? AND pid = 11", (OLDER,))
    old_formation = conn.execute("SELECT formation FROM ranker_snapshot WHERE data_as_of = ? AND rank = 1", (OLDER,)).fetchone()[0]
    conn.execute("UPDATE ranker_snapshot SET formation = '5-3-2' WHERE data_as_of = ? AND rank = 1", (OLDER,))
    conn.commit()
    tb = Toolbox(conn, min_sample=1)

    r = run(tb, "get_meta_trends", {})
    assert (r["scope"], r["data_as_of"], r["compared_with"], r["ranking_scope"]) == ("전체 랭커", as_of, OLDER, 20)
    assert r["team_colors"] and all(t["share_change"] == 0 for t in r["team_colors"])  # 소속은 그대로 복사
    changed = {f["formation"]: f["share_change"] for f in r["formations"]}
    assert changed[old_formation] == pytest.approx(0.05)  # 20명 중 1명
    assert r["top_players"][0]["usage_rate"] > 0 and r["player_sample_size"] == 10
    (rise,) = r["rising"]
    assert (rise["player"], rise["main_role"], rise["previous_usage_rate"]) == ("볼란치L", "DM", 0.0)
    assert r["falling"] == []

    evidence = tb.evidence("get_meta_trends", r)
    assert evidence.startswith("전체 랭커 메타 — 랭킹 상위 20명") and "과 비교" in evidence

    # 이전 스냅샷의 스쿼드 표본이 지금의 절반도 안 되면 선수 변화는 비교하지 않는다 (모두 급상승으로 보이므로)
    conn.execute("UPDATE usage_sample SET squads = 1 WHERE data_as_of = ? AND formation = '*'", (OLDER,))
    conn.commit()
    r = run(tb, "get_meta_trends", {})
    assert "rising" not in r and "1명만 집계" in r["note"] and r["formations"][0].get("share_change") is not None

    # 스냅샷이 하나뿐이면 변화량 없이 안내
    conn.execute("DELETE FROM crawl_run WHERE data_as_of = ?", (OLDER,))
    r = run(tb, "get_meta_trends", {})
    assert r["compared_with"] is None and "rising" not in r and "이전 스냅샷이 없어" in r["note"]
    assert "share_change" not in r["formations"][0]


def test_player_detail_history_across_snapshots(tmp_path, fixture_html):
    storage, as_of, _ = setup(tmp_path, fixture_html, top=10)
    storage.conn.execute("INSERT INTO meta_spid VALUES (101000011, '볼란치L')")
    copy_snapshot(storage.conn, as_of, OLDER)
    storage.conn.execute("DELETE FROM usage_stats WHERE data_as_of = ? AND pid = 11", (OLDER,))
    r = run(Toolbox(storage.conn, min_sample=1), "get_player_detail", {"name": "볼란치L"})
    history = r["players"][0]["usage_history"]
    assert [(h["data_as_of"], h["rankers"]) for h in history][0] == (OLDER, 0) and history[-1]["rankers"] > 0


def test_evidence_lines(toolbox):  # noqa: F811
    r = run(toolbox, "recommend_squad", {"team_color": "아스널", "formation": "4-2-3-1"})
    assert toolbox.evidence("recommend_squad", r) == "아스널 4-2-3-1 스쿼드 — 랭커 3명 스쿼드 (2026-09-28 20:00 기준)"
    r = run(toolbox, "get_player_detail", {"name": "볼란치R", "team_color": "아스널"})
    assert toolbox.evidence("get_player_detail", r) == "볼란치R — 아스널 전체 포메이션 랭커 4명 스쿼드 (2026-09-28 20:00 기준)"
    assert toolbox.evidence("resolve_terms", {}) is None
    assert toolbox.evidence("recommend_players", {"players": [], "sample_size": 0}) is None


def test_unsupported_numbers_flags_made_up_figures():
    from fco_meta.chatbot.numbers import unsupported_numbers

    results = [{"players": [{"usage_rate": 0.5641, "rankers": 53, "price": "3억 2,000만", "change": -0.021}], "sample_size": 94}]
    answer = (
        "라이스 56.4% (94명 중 53명), 시세 3.2억, 2.1%p 하락. 2명 추천합니다.\n"
        "수비멘디 35.1%, 시세 7억, 12명\n"
        "[근거] 99.9% 무시되는 줄"
    )
    assert unsupported_numbers(answer, results, "볼란치 2명 추천") == ["35.1%", "7억", "12명"]

    # 쉼표 있는 수를 잘라 읽지 않는다 ("9,996명" ≠ "996명"), 이미 %인 값을 반올림한 것도 결과에 있는 값
    results = [{"squads": 9996, "rows": [{"rankers": 1718, "pass_success_rate": 94.88}]}]
    assert unsupported_numbers("9,996명 중 1,718명, 패스 성공률 94.9%", results) == []
    assert unsupported_numbers("9,996명 중 2,718명", results) == ["2,718명"]
    assert unsupported_numbers("9,996명 중 2,718명\n\n**이어서 무어볼 만한 질분**\n- 100억으로 다시 짜줘", results) == ["2,718명"]  # 제안 질문의 금액은 빼고
    assert unsupported_numbers("9,996명 중 2,718명입니다. **다음 질문: 100억으로 다시 짜줘**", results) == ["2,718명"]  # 줄 중간에 붙은 다음 질문도

    # 편의상 반올림한 값은 통과 (쓴 자리 한 단위까지), 결과에 없는 합계·새 비율은 그대로 걸린다
    results = [{"total_price": "81억 6,600만", "price": "3억 6,800만", "usage_rate": 0.328}]
    assert unsupported_numbers("총액 약 81억, 시세 3.7억, 사용률 33%", results) == []
    assert unsupported_numbers("총액 81.7억, 사용률 32.8%", results) == []
    assert unsupported_numbers("두 선수 합 85억 4,600만, 사용률 41%, 시세 3.5억", results) == ["41%", "85억 4,600만", "3.5억"]


def test_evaluate_cli_rules(db, tmp_path, capsys):  # noqa: F811
    from fco_meta.chatbot.evaluate import main

    questions = tmp_path / "q.txt"
    questions.write_text("# 주석\n아스날 4-2-3-1 볼란치 1명 추천 || recommend_players\n아스널 포메이션\n", encoding="utf-8")
    out = tmp_path / "report.md"
    assert main(["--db", str(tmp_path / "db.sqlite"), "--backend", "rules", "--questions", str(questions), "--out", str(out)]) == 0
    report = out.read_text(encoding="utf-8")
    assert "## 1. 아스날 4-2-3-1 볼란치 1명 추천" in report and "도구 `list_formations`" in report
    assert "질문 2개" in report and "- 기대: recommend_players" in report

    assert main(["--db", str(tmp_path / "db.sqlite"), "--backend", "rules", "--questions", str(questions), "--out", str(out), "--only", "2"]) == 0
    report = out.read_text(encoding="utf-8")
    assert "## 2. 아스널 포메이션" in report and "## 1." not in report


def test_default_question_file_parses():
    from fco_meta.chatbot.evaluate import DEFAULT_QUESTIONS, load_questions

    questions = load_questions(DEFAULT_QUESTIONS)
    assert len(questions) >= 30 and all(q and expected for q, expected in questions)


def test_partial_team_color_name_resolves_when_unique(toolbox):  # noqa: F811
    r = run(toolbox, "resolve_terms", {"team_color": "롬바르디아"})
    assert r["team_color"]["name"] == "롬바르디아 FC"
    r = run(toolbox, "resolve_terms", {"team_color": "맨체스터"})  # 시티·유나이티드 둘 다 → 후보만
    assert r["team_color"] is None and r["team_color_candidates"]


def test_every_alias_points_to_a_real_team_color():
    from fco_meta.chatbot.tools import TEAM_COLOR_ALIASES
    from fco_meta.crawler.teamcolors import TeamColorCatalog

    catalog = TeamColorCatalog.load()
    missing = {alias: name for alias, name in TEAM_COLOR_ALIASES.items() if not catalog.find(name)}
    assert missing == {}


@pytest.mark.parametrize(
    ("alias", "name"),
    [("AC밀란", "밀라노 FC"), ("ac 밀란", "밀라노 FC"), ("레알", "레알 마드리드"), ("돌문", "보루시아 도르트문트"), ("PSG", "파리 생제르맹"), ("인테르", "롬바르디아 FC"),
     ("인터 마이애미", "인터 마이애미")],
)
def test_alias_resolution(toolbox, alias, name):  # noqa: F811
    assert run(toolbox, "resolve_terms", {"team_color": alias})["team_color"]["name"] == name


def add_salaries(conn):
    conn.executemany(
        "INSERT INTO card (spid, pid, season_id, name, salary, updated_at) VALUES (?, ?, ?, ?, ?, 'x')",
        [(250000009, 9, 250, "볼란치R", 20), (300000009, 9, 300, "볼란치R", 15), (101000011, 11, 101, "볼란치L", 30)],
    )
    conn.commit()


def test_recommend_players_role_group(toolbox):  # noqa: F811
    r = run(toolbox, "recommend_players", {"team_color": "아스널", "role": "측면미드필더"})
    assert (r["role"], r["positions"]) == ("RM+LM", [12, 16])
    assert [(p["pid"], p["rankers"]) for p in r["players"]] == [(101000012, 2), (101000016, 2)]  # C·D의 4-4-2 (pid = 그 시즌 카드)
    assert RuleBot(toolbox).parse("아스널 윙어 추천").role == "RW+LW+RM+LM+RAM+LAM"  # 측면 미드·공미도 윙어


def test_recommend_players_salary(toolbox):  # noqa: F811
    add_salaries(toolbox.conn)
    args = {"team_color": "아스널", "formation": "4-2-3-1", "role": "DM"}
    r = run(toolbox, "recommend_players", {**args, "max_salary": 25})
    assert [(p["name"], [c["salary"] for c in p["cards"]]) for p in r["players"]] == [("볼란치R", [20]), ("볼란치R", [15])]
    r = run(toolbox, "recommend_players", {**args, "sort": "salary"})
    assert [p["season"] for p in r["players"]] == ["S300", "S250", "ICON"] and "급여" in r["definitions"]["sort"]


def test_recommend_squad_slots_with_salary_cap(toolbox):  # noqa: F811
    add_salaries(toolbox.conn)
    r = run(toolbox, "recommend_squad", {"team_color": "아스널", "slots": "DM,DM", "max_total_salary": 45})
    assert r["formation_source"] == "slots" and r["layout"] == {"DM": 2}
    assert [(s["player"], s["card"]["season"], s["card"]["salary"]) for s in r["lineup"]] == [
        ("볼란치R", "S300", 15), ("볼란치L", "ICON", 30),
    ]  # fmt: skip
    assert r["total_salary"] == 45 and r["budget"]["within_budget"]

    r = run(toolbox, "recommend_squad", {"team_color": "아스널", "slots": "DM,DM", "max_total_salary": 40})
    assert not r["budget"]["within_budget"] and r["total_salary"] == 45  # 가장 가까운 조합
    assert toolbox.run("recommend_squad", {"slots": "윙어"})[1] is True  # 자리마다 역할 하나


def test_full_squad_keeps_the_game_salary_cap(toolbox):  # noqa: F811
    # 이 픽스처의 아스널 4-2-3-1은 볼란치 두 자리만 채워진다. 가장 많이 쓴 카드로는 200 + 150 = 350 > 315,
    # 볼란치R은 급여 100짜리 다른 시즌 카드도 쓰였다
    toolbox.conn.executemany(
        "INSERT INTO card (spid, pid, season_id, name, salary, updated_at) VALUES (?, ?, ?, ?, ?, 'x')",
        [(250000009, 9, 250, "볼란치R", 200), (300000009, 9, 300, "볼란치R", 100), (101000011, 11, 101, "볼란치L", 150)],
    )
    toolbox.conn.commit()
    args = {"team_color": "아스널", "formation": "4-2-3-1"}
    r = run(toolbox, "recommend_squad", args)  # 급여를 말하지 않아도 게임 상한 315
    assert r["total_salary"] == 250 and r["budget"]["within_budget"] and r["budget"]["salary_cap"] == 315
    assert [(s["player"], s["card"]["season"]) for s in r["lineup"] if s["player"]] == [("볼란치R", "S300"), ("볼란치L", "ICON")]
    # 사용자가 급여 합을 더 크게 말하면 그 값을 따르고, 게임 상한을 넘으면 경고한다
    r = run(toolbox, "recommend_squad", {**args, "max_total_salary": 400})
    assert r["budget"]["max_total_salary"] == 400 and r["total_salary"] == 350 and "315 초과" in r["warnings"][0]
    # 일부 자리만 고를 때는 팀 전체 상한이 아니므로 걸지 않는다
    assert "budget" not in run(toolbox, "recommend_squad", {"team_color": "아스널", "slots": "DM,DM"})


def test_choose_finds_best_pair_within_limit():
    from fco_meta.chatbot.tools import _choose

    def opt(pid, usage, salary):
        return {"entry": {"pid": pid, "usage_rate": usage}, "price": None, "salary": salary}

    options = [opt(1, 0.6, 32), opt(2, 0.5, 30), opt(3, 0.3, 20), opt(4, 0.2, 15)]
    chosen = _choose([("DM", options), ("DM", options)], {"salary": 53})
    assert sorted(c["entry"]["pid"] for c in chosen) == [1, 3]  # 사용률 합 0.9, 급여 52
    assert [c["entry"]["pid"] for c in _choose([("DM", options), ("DM", options)], {})] == [1, 2]


def test_choose_fills_chemistry_with_least_usage_loss():
    from fco_meta.chatbot.tools import _choose

    def opt(pid, usage, salary=0, chem=False):
        return {"entry": {"pid": pid, "usage_rate": usage}, "price": None, "salary": salary, "tags": {"chem"} if chem else set()}

    # 자리 3개, 케미 명단에서 2명: 사용률 손해가 가장 적은 자리부터 명단 선수로
    slots = [("ST", [opt(1, 0.9), opt(3, 0.2, chem=True)]), ("CAM", [opt(2, 0.8), opt(5, 0.7, chem=True)]), ("GK", [opt(4, 0.9)])]
    chosen = _choose(slots, {}, {"chem": 2})
    assert [c["entry"]["pid"] for c in chosen] == [3, 5, 4]
    # 급여 상한도 같이 지킨다: 명단 선수(급여 40)를 넣고 한도 안으로
    slots = [("ST", [opt(1, 0.9, 30), opt(3, 0.5, 40, chem=True)]), ("CAM", [opt(2, 0.8, 30), opt(6, 0.1, 10)])]
    chosen = _choose(slots, {"salary": 55}, {"chem": 1})
    assert [c["entry"]["pid"] for c in chosen] == [3, 6]
    # 급여 상한을 넘겨야만 채울 수 있으면 상한이 먼저 (명단 선수를 넣지 않음)
    slots = [("ST", [opt(1, 0.9, 30), opt(3, 0.5, 40, chem=True)]), ("CAM", [opt(2, 0.8, 30)])]
    assert [c["entry"]["pid"] for c in _choose(slots, {"salary": 60}, {"chem": 1})] == [1, 2]


def test_recommend_squad_chemistry(toolbox):  # noqa: F811
    toolbox.team_color_info = [{"name": "19-20 아스널", "type": "relation", "description": "",
                                "levels": [{"level": 1, "players": 2, "effects": ["짧은 패스 +3"]}],
                                "players": [{"pid": 9, "name": "볼란치R"}, {"pid": 11, "name": "볼란치L"}], "players_complete": True}]  # fmt: skip
    r = run(toolbox, "recommend_squad", {"team_color": "아스널", "formation": "4-2-3-1", "chemistry": "19-20 아스널"})
    assert r["chemistry"]["active"] and sorted(r["chemistry"]["players_in_lineup"]) == ["볼란치L", "볼란치R"]
    assert sorted(x["player"] for x in r["lineup"] if (x["player"] or "").endswith(" ★")) == ["볼란치L ★", "볼란치R ★"]  # 표에 그대로 옮기면 ★가 남는다
    assert run(toolbox, "recommend_squad", {"team_color": "아스널", "formation": "4-2-3-1", "chemistry": "현역 아스널"})["chemistry"]["team_color"] == "19-20 아스널"
    content, is_error = toolbox.run("recommend_squad", {"team_color": "아스널", "chemistry": "없는 케미"})
    assert is_error and "하나로 정할 수 없음" in json.loads(content)["error"]


def test_query_season_win_rate_and_costs(toolbox):  # noqa: F811
    add_salaries(toolbox.conn)
    # A·B·D = 스냅샷 4-2-3-1, C = 4-4-2
    for rank, (w, d, l) in {1: (60, 0, 40), 2: (50, 10, 40), 3: (30, 0, 70), 4: (10, 0, 10)}.items():
        toolbox.conn.execute("UPDATE ranker_snapshot SET wins = ?, draws = ?, losses = ? WHERE rank = ?", (w, d, l, rank))
    toolbox.conn.commit()
    r = run(toolbox, "query_squads", {"group_by": "formation", "sort_by": "season_win_rate", "min_rankers": 1})
    rows = {x["formation"]: x for x in r["rows"]}
    assert rows["4-2-3-1"]["season_win_rate"] == round(120 / 220, 4) and rows["4-2-3-1"]["season_games"] == 220
    assert [x["formation"] for x in r["rows"]] == ["4-2-3-1", "4-4-2"] and "season_win_rate" in r["definitions"]

    r = run(toolbox, "query_squads", {"group_by": "role", "sort_by": "avg_salary", "min_rankers": 1})
    dm = next(x for x in r["rows"] if x["role"] == "DM")
    assert r["rows"][0]["role"] == "DM" and dm["avg_salary"] == 23.75 and dm["salary_coverage"] == 1.0  # (20+30+15+30)/4
    assert dm["avg_price"] == "5억 3,750만"  # (3억 + 9억 + 5,000만 + 9억) / 4


def add_details(conn, fixture_html):
    """볼란치R S250(속력 124)·볼란치L ICON(속력 100, 키 175) 상세."""
    from dataclasses import replace

    from fco_meta.market.parser import parse_player_preview
    from fco_meta.market.storage import MarketStorage

    base = parse_player_preview(fixture_html("player_preview_854234378_1.html"), 250000009, 1)
    store = MarketStorage.__new__(MarketStorage)
    store.conn = conn
    store.save_card_detail(base)
    store.save_card_detail(replace(base, spid=101000011, height=175, stats={**base.stats, "속력": 100}))


def test_query_by_stat(toolbox, fixture_html):  # noqa: F811
    add_details(toolbox.conn, fixture_html)
    r = run(toolbox, "query_squads", {"group_by": "card", "role": "DM", "stat": "속 력", "sort_by": "stat", "min_rankers": 1})
    got = [(x["sp_id"], x["stat"], x["stat_coverage"]) for x in r["rows"]]
    assert got == [(250000009, 124.0, 1.0), (101000011, 100.0, 1.0), (300000009, None, 0.0)]  # 상세 없는 카드는 뒤로

    r = run(toolbox, "query_squads", {"group_by": "player", "role": "DM", "stat": "속력", "stat_min": 120})
    assert [(x["player"], x["rankers"]) for x in r["rows"]] == [("볼란치R", 1)]  # S250을 쓴 A만
    assert "속력 120 이상 카드만" in r["scope"]["description"]
    r = run(toolbox, "query_squads", {"group_by": "player", "role": "DM", "stat": "키", "sort_by": "stat", "min_rankers": 1})
    assert [x["stat"] for x in r["rows"]] == [188.0, 175.0]

    for args, message in [({"group_by": "player", "stat": "순발력"}, "알 수 없는 능력치"),
                          ({"group_by": "player", "sort_by": "stat"}, "stat(능력치 이름)이 필요")]:  # fmt: skip
        content, is_error = toolbox.run("query_squads", args)
        assert is_error and message in json.loads(content)["error"]


def test_card_profiles_in_detail(toolbox, fixture_html):  # noqa: F811
    toolbox.conn.execute("DELETE FROM card_detail WHERE spid = 300000009")  # S300은 상세 미수집
    add_details(toolbox.conn, fixture_html)
    r = run(toolbox, "get_player_detail", {"name": "볼란치R", "team_color": "아스널"})
    (profile,) = r["players"][0]["card_profiles"]  # S300은 상세 미수집
    assert profile["season"] == "S250" and profile["foot"] == "L3-R5" and profile["stats"]["속력"] == 124
    assert profile["traits"][0] == "커맨더" and profile["stats_grade"] == 1 and profile["height"] == 188


def add_match_stats(conn):
    """볼란치 카드들의 경기 기록(우리 랭커)과 TOP 10,000 랭커 스탯."""
    for sp_id, tackle, intercept in [(250000009, 4, 3), (300000009, 2, 1), (101000011, 1, 5)]:
        conn.execute(
            "UPDATE match_player SET stats = ? WHERE sp_id = ?",
            (json.dumps({"tackle": tackle, "intercept": intercept, "passTry": 40, "passSuccess": 36}), sp_id),
        )
    conn.execute(
        "CREATE TABLE IF NOT EXISTS ranker_stats (sp_id INTEGER, sp_position INTEGER, match_count INTEGER, stats TEXT,"
        " created_at TEXT, fetched_at TEXT, PRIMARY KEY (sp_id, sp_position))"
    )
    conn.executemany(
        "INSERT INTO ranker_stats (sp_id, sp_position, match_count, stats, created_at, fetched_at) VALUES (?, ?, ?, ?, 'x', 'x')",
        [(250000009, 9, 100, json.dumps({"tackle": 3.0, "passTry": 50, "passSuccess": 45})),
         (300000009, 9, 300, json.dumps({"tackle": 1.0, "passTry": 50, "passSuccess": 40})),
         (101000011, 11, 50, json.dumps({"tackle": 2.5, "passTry": 20, "passSuccess": 19})),
         (101000011, 18, 999, json.dumps({"tackle": 9.9}))],  # CAM 자리 기록 — DM 역할에는 안 들어감
    )  # fmt: skip
    conn.commit()


def test_query_match_stats_both_sources(toolbox):  # noqa: F811
    add_match_stats(toolbox.conn)
    base = {"group_by": "player", "role": "DM", "sort_by": "match_stat", "min_rankers": 1}
    r = run(toolbox, "query_squads", {**base, "match_stat": "tackle"})
    rows = {x["player"]: x for x in r["rows"]}
    assert (rows["볼란치R"]["match_stat"], rows["볼란치R"]["match_stat_matches"]) == (2.0, 400)  # (3.0 + 1.0) / 2 출전
    assert (rows["볼란치L"]["match_stat"], rows["볼란치L"]["match_stat_matches"]) == (2.5, 50)
    assert [x["player"] for x in r["rows"]] == ["볼란치L", "볼란치R"]

    r = run(toolbox, "query_squads", {**base, "match_stat": "intercept", "match_stat_source": "rankers"})
    assert [(x["player"], x["match_stat"]) for x in r["rows"]] == [("볼란치L", 5.0), ("볼란치R", 2.0)]
    r = run(toolbox, "query_squads", {**base, "match_stat": "pass_success_rate", "match_stat_source": "rankers"})
    assert r["rows"][0]["match_stat"] == 0.9  # 성공/시도 합

    for args, message in [({**base, "match_stat": "intercept"}, "match_stat_source='rankers'"),
                          ({**base, "match_stat": None}, "match_stat이 필요"),
                          ({**base, "match_stat": "slide"}, "알 수 없는 match_stat")]:  # fmt: skip
        content, is_error = toolbox.run("query_squads", {k: v for k, v in args.items() if v is not None})
        assert is_error and message in json.loads(content)["error"], args


def test_player_detail_top10000_stats(toolbox):  # noqa: F811
    add_match_stats(toolbox.conn)
    r = run(toolbox, "get_player_detail", {"name": "볼란치R", "team_color": "아스널"})
    stats = r["players"][0]["roles"][0]["top10000_stats"]
    # 경기 수 가중: 태클 (3.0×100 + 1.0×300) / 400, 패스 성공률 (45×100 + 40×300) / (50×400)
    assert stats["matches"] == 400 and stats["tackle"] == 1.5 and stats["pass_success_rate"] == 0.825
    assert "top10000_stats" in r["definitions"]


def test_unexpected_tool_failures_come_back_as_tool_errors(toolbox, monkeypatch):
    import json as _json

    # 잘못된 조합(analytics의 ValueError): 모델이 고쳐 다시 부를 수 있게 그 이유를 돌려준다
    content, is_error = toolbox.run("query_squads", {"group_by": "role", "sort_by": "price"})
    assert is_error and "price" in _json.loads(content)["error"]

    # 예상 못 한 오류(DB 등): 답 전체를 실패시키지 않고 도구 오류로
    def broken(**kwargs):
        raise sqlite3.OperationalError("database disk image is malformed")

    monkeypatch.setitem(toolbox._handlers, "list_formations", broken)
    content, is_error = toolbox.run("list_formations", {})
    assert is_error and "OperationalError" in _json.loads(content)["error"]


def test_model_view_formats_rates_decimals_and_times():
    from fco_meta.chatbot.tools import model_view

    raw = {
        "data_as_of": "2026-10-01T09:00:00+09:00",
        "rows": [{"usage_rate": 0.528, "season_win_rate": 0.5568, "share_change": -0.0117, "avg_elo": 2769.9251,
                  "avg_rating": 6.2118, "avg_salary": 31.001, "rankers": 9996, "match_stat": 1.59, "pass_success_rate": 0.8976, "avg_season_win_rate_of_users": 0.5523}],
    }  # fmt: skip
    assert model_view(raw) == {
        "data_as_of": "2026-10-01 09:00",
        "rows": [{"usage_rate": "52.8%", "season_win_rate": "55.7%", "share_change": "-1.2%p", "avg_elo": 2769.9,
                  "avg_rating": 6.21, "avg_salary": 31.0, "rankers": 9996, "match_stat": 1.59, "pass_success_rate": "89.8%", "avg_season_win_rate_of_users": "55.2%"}],
    }  # fmt: skip


def test_team_color_rules(toolbox):  # noqa: F811
    from fco_meta.crawler.models import TeamColor

    # 클럽 팀컬러: 11명 모두 그 클럽 경력 카드 — 첼시 경력뿐인 볼란치L 카드는 아스널 스쿼드에 못 들어간다
    args = {"team_color": "아스널", "formation": "4-2-3-1"}
    assert "볼란치L" in [s["player"] for s in run(toolbox, "recommend_squad", args)["lineup"]]
    toolbox.conn.execute("UPDATE card_detail SET clubs = '[{\"club\": \"첼시\"}]' WHERE spid = 101000011")
    r = run(toolbox, "recommend_squad", args)
    assert "볼란치L" not in [s["player"] for s in r["lineup"]] and "11명 모두" in r["team_color_rule"]

    # 시즌 단일(스페셜) 팀컬러 = 그 시즌 카드: "Winning Streak" → WS, "TOTY" → 19 TOTY
    toolbox.conn.executemany("INSERT OR REPLACE INTO meta_season (season_id, class_name) VALUES (?, ?)",
                             [(848, "WS (Winning Streak)"), (211, "19 TOTY (19 Team Of The Year)")])  # fmt: skip
    fits = toolbox._team_color_cards(TeamColor(id=1, name="Winning Streak", category="special", group_id=1))
    assert fits(848000009) and not fits(211000009)
    assert toolbox._team_color_cards(TeamColor(id=2, name="TOTY", category="special", group_id=2))(211000009)


def test_season_chemistry_alone_keeps_its_club_team_color(toolbox):  # noqa: F811
    # "21-22 롬바르디아 짜줘"처럼 케미만 오면 나머지 선수도 그 클럽 경력 카드로 (예전엔 다른 팀 선수가 섞였다)
    toolbox.team_color_info = [{"name": "19-20 아스널", "type": "relation", "description": "",
                                "levels": [{"level": 1, "players": 2, "effects": ["짧은 패스 +3"]}],
                                "players": [{"pid": 9, "name": "볼란치R"}, {"pid": 11, "name": "볼란치L"}], "players_complete": True}]  # fmt: skip
    r = run(toolbox, "recommend_squad", {"formation": "4-2-3-1", "chemistry": "19-20 아스널"})
    assert r["team_color"] == "아스널" and "아스널 팀컬러도 지킴" in r["team_color_from_chemistry"]
    assert r["chemistry"]["active"]
    toolbox.team_color_info[0]["name"] = "아스널 중원 듀오"  # 시즌 없이 클럽 이름으로 시작해도 그 클럽
    assert run(toolbox, "recommend_squad", {"formation": "4-2-3-1", "chemistry": "아스널 중원 듀오"})["team_color"] == "아스널"
    toolbox.team_color_info[0]["name"] = "아버지와 아들"  # 클럽·국가 이름이 없으면 팀컬러를 추측하지 않는다
    assert run(toolbox, "recommend_squad", {"formation": "4-2-3-1", "chemistry": "아버지와 아들"})["team_color"] == "전체 랭커"


def test_usage_is_rebuilt_once_when_roles_change(db, monkeypatch):  # noqa: F811
    import json as _json

    import fco_meta.analytics.usage as usage

    store = usage.UsageStore(db.conn)
    calls = []
    monkeypatch.setattr(store, "build_all", lambda *a: calls.append(a) or [])
    assert store.rebuild_if_roles_changed() and not store.rebuild_if_roles_changed()  # 처음 한 번만 (지난 스냅샷 포함 전부)
    db.conn.execute("UPDATE usage_meta SET value = ? WHERE key = 'roles'", (_json.dumps({"CAM": [17, 18, 19]}),))
    assert store.rebuild_if_roles_changed() and calls == [(), ()]  # 역할 구분이 바뀌면 다시


def test_recommend_squad_includes_requested_players(toolbox):  # noqa: F811
    add_salaries(toolbox.conn)
    # 급여 합 30이면 원래는 볼란치R(S300, 15)+...; 볼란치L(급여 30)을 꼭 넣으라면 넣고 나머지를 다시 고른다
    r = run(toolbox, "recommend_squad", {"team_color": "아스널", "slots": "DM", "include": "볼란치 L"})
    assert [s["player"] for s in r["lineup"]] == ["볼란치L"] and r["include"] == {"볼란치L": "볼란치L"}
    assert toolbox.run("recommend_squad", {"team_color": "아스널", "slots": "DM", "include": "없는선수"})[1]  # 모르는 이름은 오류
    # '이름:시즌'이면 그 시즌 카드로, 그 시즌 카드가 없으면 넣지 못한다 (자리와 함께 써도 된다)
    for season in ("S250", "S300"):
        r = run(toolbox, "recommend_squad", {"team_color": "아스널", "slots": "DM", "include": f"볼란치R:DM:{season}"})
        assert r["lineup"][0]["player"] == "볼란치R" and r["lineup"][0]["season"] == season
    r = run(toolbox, "recommend_squad", {"team_color": "아스널", "slots": "DM", "include": "볼란치R:ICON"})  # 있는 시즌이지만 그 선수 카드가 없음
    assert r["include"] == {"볼란치R": None} and "ICON 카드를 넣지 못함" in r["note"]
    # 시즌·자리·강화 어느 것도 아닌 값은 조용히 시즌으로 받지 않고 형식을 알려 주는 오류
    content, is_error = toolbox.run("recommend_squad", {"team_color": "아스널", "slots": "DM", "include": "볼란치R:S999"})
    assert is_error and "[{player, role, seasons, grades}]" in content
    # 목록 형식: 시즌을 여럿 주면 그중 한도에 맞는 카드 (급여 15 이하면 S300 10, 넉넉하면 둘 중 랭커가 더 쓴 카드)
    many = [{"player": "볼란치R", "role": "DM", "seasons": ["S250", "S300"]}]
    r = run(toolbox, "recommend_squad", {"team_color": "아스널", "slots": "DM", "include": many, "max_total_salary": 15})
    assert (r["lineup"][0]["player"], r["lineup"][0]["season"]) == ("볼란치R", "S300")
    r = run(toolbox, "recommend_squad", {"team_color": "아스널", "slots": "DM", "include": many})
    assert r["lineup"][0]["player"] == "볼란치R" and r["lineup"][0]["season"] in ("S250", "S300")
    assert toolbox.run("recommend_squad", {"team_color": "아스널", "slots": "DM", "include": [{"player": "볼란치R", "seasons": ["S999"]}]})[1]
    assert toolbox.run("recommend_squad", {"team_color": "아스널", "slots": "DM", "include": [{"player": "볼란치R", "role": "중원"}]})[1]
    content, is_error = toolbox.run("recommend_squad", {"team_color": "아스널", "exclude": "없는선수"})
    assert is_error and "없는선수" in content  # 없는 선수를 뺐다고 하지 않는다


def test_unknown_player_names_say_how_to_call_again(toolbox):  # noqa: F811
    toolbox.conn.execute("INSERT INTO meta_spid VALUES (300000078, '새선수'), (300000079, 'M. 고츠')")
    base = {"team_color": "아스널", "slots": "DM"}

    def err(**kw):
        content, is_error = toolbox.run("recommend_squad", {**base, **kw})
        assert is_error, content
        return content

    for name in ("새선수 S300", "새선수S300", [{"player": "새선수 S300"}]):  # 띄어 쓰든 붙이든 같은 안내
        assert "seasons ['S300']" in err(include=name) and "player '새선수'" in err(include=name)
    assert "grades [11]" in err(include="새선수 11강")
    assert "grades [11]" in err(include="새선수11")
    assert "이름 확인" in err(exclude="새선스") and "사용자에게 선수 이름" in err(exclude="새선스")
    assert "seasons ['S300']" in err(exclude="새선수 S300")
    content, is_error = toolbox.run("recommend_squad", {**base, "include": "M. 고츠"})  # 영문이 든 실제 이름은 오류 아님
    assert "찾지 못함" not in content


def test_judge_tools_show_candidates_and_check_the_models_picks(toolbox):  # noqa: F811
    from fco_meta.chatbot.prompt import JUDGE_PROMPT, judges
    from fco_meta.chatbot.tools import tools_for

    toolbox.conn.executemany(
        "INSERT INTO card (spid, pid, season_id, name, salary, updated_at) VALUES (?, ?, ?, ?, ?, 'x')",
        [(250000009, 9, 250, "볼란치R", 200), (300000009, 9, 300, "볼란치R", 100), (101000011, 11, 101, "볼란치L", 150)],
    )
    toolbox.conn.commit()
    args = {"team_color": "아스널", "slots": "DM,DM", "max_total_salary": 310}
    c = run(toolbox, "squad_candidates", args)
    assert [p["player"] for p in c["candidates"]["DM"]] == ["볼란치L", "볼란치R"] and "lineup" not in c  # 가장 많이 쓰인 카드 순, 조합은 숨김
    assert [(card["season"], card["rankers"]) for card in c["candidates"]["DM"][1]["cards"]] == [("S250", 1), ("S300", 1)]  # 카드마다 사용 수

    def check(*picks):
        return run(toolbox, "check_squad", {**args, "picks": [{"role": r, "player": n, "season": s} for r, n, s in picks]})

    r = check(("DM", "볼란치R", "S250"), ("DM", "볼란치L", None))
    assert not r["ok"] and r["problems"] == ["총 급여 350 > 상한 310"]
    r = check(("DM", "볼란치R", "S300"), ("DM", "볼란치L", None))
    assert r["ok"] and r["total_salary"] == 250 and "alternatives" not in r
    assert "같은 선수를 두 자리에: 볼란치R" in check(("DM", "볼란치R", "S300"), ("DM", "볼란치R", "S300"))["problems"]
    problems = check(("ST", "볼란치R", None), ("DM", "볼란치L", "S999"))["problems"]
    assert "자리가 아님" in problems[0] and "'S999' 카드는" in problems[1] and problems[2] == "DM 2자리가 비었음"
    assert toolbox.run("check_squad", {**args, "picks": "볼란치R"})[1] is True

    # 큰 모델만 직접 고른다: 도구와 지시문이 갈린다
    names = lambda judge: {t["name"] for t in tools_for(judge)}  # noqa: E731
    assert names(True) - names(False) == {"squad_candidates", "check_squad"} and "recommend_squad" in names(True)
    assert judges("openai/gpt-6-luna") and judges("deepseek/deepseek-v4.1-flash-eco") and not judges("example/model-lite")
    assert "초안" in JUDGE_PROMPT and "check_squad" in JUDGE_PROMPT


def test_squad_draft_shows_leftover_upgrades_and_owned_cards(toolbox):  # noqa: F811
    toolbox.conn.executemany(
        "INSERT INTO card (spid, pid, season_id, name, salary, updated_at) VALUES (?, ?, ?, ?, ?, 'x')",
        [(250000009, 9, 250, "볼란치R", 20), (300000009, 9, 300, "볼란치R", 10), (101000011, 11, 101, "볼란치L", 15)],
    )
    # 볼란치L ICON은 6·7·8강 시세도 있다 (5강 9억 → 6강 +3억, 7강 +10억, 8강 +30억)
    toolbox.conn.executemany(
        "INSERT INTO card_price (spid, grade, price, fetched_at) VALUES (101000011, ?, ?, '2026-09-28T12:00:00+00:00')",
        [(6, 1_200_000_000), (7, 1_900_000_000), (8, 3_900_000_000)],
    )
    toolbox.conn.commit()
    args = {"team_color": "아스널", "slots": "DM,DM", "max_total_price_bp": 3_000_000_000}
    # 남은 예산을 쓰면: 사용률 높은 자리부터 한 단계씩 (볼란치L 5→6→7강, 8강은 +20억이라 못 감)
    r = run(toolbox, "recommend_squad", args)
    assert r["total_price_bp"] == 2_200_000_000 and r["leftover"]["price"] == "8억"
    assert [(u["player"], u["from"], u["to"]) for u in r["upgraded"]] == [("볼란치L", "ICON 5강", "ICON 7강")]
    # spend=false면 초안 그대로, 대신 올릴 수 있는 선택지를 보여 준다
    r = run(toolbox, "recommend_squad", {**args, "spend": False})
    assert r["total_price_bp"] == 1_200_000_000 and r["leftover"]["price"] == "18억"  # 남은 예산
    # 남은 18억으로 올릴 수 있는 강화만 (8강은 +30억이라 빠짐)
    assert r["upgrades"]["DM 볼란치L"]["grade_up"] == [
        {"grade": 6, "price": "12억", "extra": "3억"}, {"grade": 7, "price": "19억", "extra": "10억"},
    ]  # fmt: skip
    # 예산이 없으면 업그레이드 선택지도 없다 (토큰 절약)
    assert "upgrades" not in run(toolbox, "recommend_squad", {"team_color": "아스널", "slots": "DM,DM"})

    # 이미 가진 카드는 총액에서 뺀다
    picks = [{"role": "DM", "player": "볼란치R", "season": "S250", "owned": True}, {"role": "DM", "player": "볼란치L"}]
    c = run(toolbox, "check_squad", {**args, "picks": picks, "spend": False})
    assert c["ok"] and c["owned"]["players"] == ["볼란치R"] and c["total_price_bp"] < r["total_price_bp"]
    # 구단가치(total_value)는 가진 카드 시세까지: 추천 스쿼드 패널의 총 금액은 이 값 (총액은 살 카드만)
    assert c["total_value_bp"] == r["total_price_bp"] and "total_value" not in r
    picks[1]["grade"] = 6
    c = run(toolbox, "check_squad", {**args, "picks": picks})
    assert c["ok"] and c["lineup"][1]["card"]["most_used_grade"] == 6
    assert c["total_price_bp"] == 1_200_000_000 and c["leftover"]["price"] == "18억"


def test_choose_keeps_the_card_most_rankers_use():
    def option(pid, usage, share, price, salary=10):
        score = usage * (1 + share) / 2  # _squad_setup이 매기는 점수: 선수 사용률 × 시즌 카드 비중
        return {"entry": {"pid": pid, "usage_rate": usage}, "score": score, "price": price, "salary": salary, "tags": set()}

    meta, rare = option(1, 0.5, 1.0, 10), option(1, 0.5, 0.2, 5)  # 같은 선수: 많이 쓰는 카드(비쌈)와 드문 카드(쌈)
    star, backup = option(2, 0.5, 1.0, 10), option(3, 0.45, 1.0, 3)
    # 예산 15: 같은 선수의 드문 카드로 내리는 것(공짜가 아님)보다 사용률이 조금 낮은 다른 선수가 낫다
    assert _choose([("ST", [meta, rare]), ("CAM", [star, backup])], {"price": 15}) == [meta, backup]


def test_squad_options_score_the_card_rankers_use_more(toolbox):  # noqa: F811
    # 점수는 그 시즌 카드를 쓴 랭커 비율: S300을 2명, S250을 1명이 쓰면 (표본 3명... 이 경우 4명) 2:1
    toolbox.conn.execute("UPDATE usage_stats SET ranker_count = 2 WHERE sp_id = 300000009")
    toolbox.conn.commit()
    sq = toolbox._squad_setup("아스널", None, False, 10**10, None, "DM,DM", None, None)
    cards = {o["card"]["season"]: o for o in sq.slot_options[0][1] if o["entry"]["name"] == "볼란치R"}
    sample = sq.first.sample_size
    assert cards["S300"]["score"] == pytest.approx(2 / sample, abs=1e-4) and cards["S250"]["score"] == pytest.approx(1 / sample, abs=1e-4)


def test_budget_sets_the_grade_never_below_8(toolbox):  # noqa: F811
    # 볼란치L ICON: 랭커들은 10강(20억)을 쓴다. 7강 2억, 8강 4억, 9강 8억
    toolbox.conn.execute("""UPDATE usage_stats SET grade_dist = '{"10": 2}' WHERE sp_id = 101000011""")
    toolbox.conn.executemany(
        "INSERT INTO card_price (spid, grade, price, fetched_at) VALUES (101000011, ?, ?, '2026-09-28T12:00:00+00:00')",
        [(6, 100_000_000), (7, 200_000_000), (8, 400_000_000), (9, 800_000_000), (10, 2_000_000_000)],
    )
    toolbox.conn.commit()

    def squad(budget):
        r = run(toolbox, "recommend_squad", {"team_color": "아스널", "slots": "DM,DM", "max_total_price_bp": budget})
        left = next(s for s in r["lineup"] if s["player"] == "볼란치L")
        return r, (left["player"], left["card"]["season"], left["card"]["most_used_grade"])

    # 10억: 다른 카드로 바꾸지 않고 강화를 낮춘다 — 8강(4억)에서 시작하고, 9강은 +4억이라 넘어서 그대로
    r, left = squad(1_000_000_000)
    assert left == ("볼란치L", "ICON", 8) and r["budget"]["within_budget"] and r["total_price_bp"] == 700_000_000
    assert [(x["player"], x["from"], x["to"]) for x in r["lowered"]] == [("볼란치L", "ICON 10강", "ICON 8강")]
    assert "upgraded" not in r
    # 30억: 랭커들이 쓰는 10강까지 — 낮춘 것도 올린 것도 없다
    r, left = squad(3_000_000_000)
    assert left == ("볼란치L", "ICON", 10) and "lowered" not in r and "upgraded" not in r
    # 3억: 8강(4억)이 안 되지만 그 아래 7강(2억)으로는 내리지 않는다 — 예산을 못 맞췄다고 알린다
    r, left = squad(300_000_000)
    assert left == ("볼란치L", "ICON", 8) and not r["budget"]["within_budget"]
    # 예산이 없으면 랭커들이 쓰는 강화 그대로
    r = run(toolbox, "recommend_squad", {"team_color": "아스널", "slots": "DM,DM"})
    assert next(s for s in r["lineup"] if s["player"] == "볼란치L")["card"]["most_used_grade"] == 10 and "lowered" not in r


def test_budget_changes_only_when_resubmitted(toolbox):  # noqa: F811
    # 볼란치R: S250(3억)을 셋이 쓰고 S300(5,000만)은 하나만 쓴다 → 싼 카드로 내리면 점수가 크게 깎인다
    toolbox.conn.execute("UPDATE usage_stats SET ranker_count = 3 WHERE sp_id = 250000009")
    toolbox.conn.commit()

    def squad(budget):
        r = run(toolbox, "recommend_squad", {"team_color": "아스널", "slots": "DM,DM", "max_total_price_bp": budget})
        return r, [s["card"]["season"] for s in r["lineup"]]

    r, seasons = squad("11억 5천만")
    assert seasons == ["S300", "ICON"] and r["budget"]["within_budget"]
    assert "over_budget_alternative" not in r["budget"]
    r, seasons = squad("12억")
    assert seasons == ["S250", "ICON"] and r["budget"]["within_budget"]


def test_squad_shows_where_salary_differs_from_rankers(toolbox):  # noqa: F811
    toolbox.conn.executemany(
        "INSERT INTO card (spid, pid, season_id, name, salary, updated_at) VALUES (?, ?, ?, ?, ?, 'x')",
        [(250000009, 9, 250, "볼란치R", 24), (300000009, 9, 300, "볼란치R", 10), (101000011, 11, 101, "볼란치L", 16)],
    )
    toolbox.conn.commit()
    r = run(toolbox, "recommend_squad", {"team_color": "아스널", "slots": "DM,DM"})
    # 랭커들의 DM 급여 평균(사용 수로 가중)은 16.5, 이 스쿼드의 DM은 24·16 → 평균 20
    assert r["salary_vs_rankers"] == [{"role": "DM", "rankers_avg": 16.5, "squad_avg": 20.0}]
    # 차이가 2 미만이면 알리지 않는다
    toolbox.conn.execute("UPDATE card SET salary = 17 WHERE spid = 250000009")
    toolbox.conn.commit()
    assert "salary_vs_rankers" not in run(toolbox, "recommend_squad", {"team_color": "아스널", "slots": "DM,DM"})


def test_squad_never_uses_grades_above_11(toolbox):  # noqa: F811
    # 볼란치L ICON: 랭커들이 13강을 쓴다 — 12·13강은 돈으로 살 수 있는 카드가 아니라 11강으로 셈
    toolbox.conn.execute("""UPDATE usage_stats SET grade_dist = '{"13": 2}' WHERE sp_id = 101000011""")
    toolbox.conn.executemany(
        "INSERT INTO card_price (spid, grade, price, fetched_at) VALUES (101000011, ?, ?, '2026-09-28T12:00:00+00:00')",
        [(8, 400_000_000), (9, 800_000_000), (10, 2_000_000_000), (11, 5_000_000_000), (12, 20_000_000_000), (13, 90_000_000_000)],
    )
    toolbox.conn.commit()

    def grade(args):
        r = run(toolbox, "recommend_squad", {"team_color": "아스널", "slots": "DM,DM", **args})
        return r, next(s for s in r["lineup"] if s["player"] == "볼란치L")["card"]["most_used_grade"]

    r, g = grade({})
    assert g == 11 and next(s for s in r["lineup"] if s["player"] == "볼란치L")["card"]["price_at_most_used_grade"]["price_bp"] == 5_000_000_000
    # 예산이 넉넉해도 11강 위로는 올리지 않고, 업그레이드 선택지에도 12·13강은 없다
    r, g = grade({"max_total_price_bp": 1_000_000_000_000})
    assert g == 11 and "lowered" not in r
    r, g = grade({"max_total_price_bp": 1_000_000_000_000, "spend": False})
    assert all(u["grade"] <= 11 for v in r.get("upgrades", {}).values() if isinstance(v, dict) for u in v.get("grade_up", []))


def test_squad_skips_rarely_used_cards_unless_it_must():
    from fco_meta.chatbot.tools import _card_floor

    def option(pid, rankers, salary, tags=()):
        return {"entry": {"pid": pid, "rankers": rankers, "usage_rate": rankers / 100}, "card": {"rankers": rankers},
                "price": 0, "salary": salary, "tags": set(tags)}

    dehea, romero, kept = option(1, 13, 23), option(2, 1, 9), option(3, 1, 9, ("include:x",))
    # 하한: 4명 이상 그리고 그 자리 1위(13명)의 10% 이상 — 1명이 쓴 로메로는 빠지고, 꼭 넣을 선수(tags)는 남는다
    assert _card_floor([("GK", [dehea, romero, kept])]) == [("GK", [dehea, kept])]
    # 어느 카드도 하한을 못 넘는 자리는 그대로 둔다 (랭커가 적은 팀컬러)
    assert _card_floor([("GK", [romero])]) == [("GK", [romero])]

    from fco_meta.chatbot.tools import _choose_floored

    st, cheap = option(4, 40, 30), option(5, 5, 10)
    slots = [("GK", [dehea, romero]), ("ST", [st, cheap])]
    # 급여 40: 하한 안에서 맞출 수 있다 (데헤아 23 + 싼 ST 10) — 점수가 더 높은 로메로+1위 ST(39)보다 랭커가 쓰는 카드로
    assert _choose_floored(slots, {"salary": 40}, {}) == ([dehea, cheap], 0)
    # 급여 32: 하한 안에서는 못 맞춘다 → 하한 없이 다시 (로메로 9 + 싼 ST 10), 하한을 풀었다고 알린다
    assert _choose_floored(slots, {"salary": 32}, {}) == ([romero, cheap], 2)

    # 시즌 단일의 카드도 4명 이상이 쓴 것만: LB에 1명이 쓴 시즌 카드 대신 다른 자리의 시즌 카드로 인원을 채운다
    rare, back = option(6, 1, 31, ("season",)), option(7, 199, 20)
    kaka, garrincha = option(8, 48, 30, ("season",)), option(9, 108, 32)
    slots = [("LB", [back, rare]), ("RM", [garrincha, kaka])]
    assert _choose_floored(slots, {}, {"season": 1}) == ([back, kaka], 0)
    # 그 카드가 있어야만 인원이 차면 넣되 알린다
    assert _choose_floored(slots, {}, {"season": 2}) == ([rare, kaka], 1)


def test_ovr_follows_the_slot_not_the_cards_main_position(toolbox):  # noqa: F811
    """LW 카드 아자르가 LB에서도 LW의 OVR로 보여 문제를 못 알아채던 것. 능력치·자리별 OVR은 넥슨 선수 상세(아자르 26FSL 1강)의 값."""
    from fco_meta.analytics.training import position_ovrs
    from fco_meta.web.squad_maker import format_squad_state_for_model

    stats = {
        "속력": 120, "가속력": 126, "골 결정력": 120, "슛 파워": 120, "중거리 슛": 112, "위치 선정": 114, "발리슛": 110, "페널티 킥": 123, "짧은 패스": 115,
        "시야": 122, "크로스": 123, "긴 패스": 122, "프리킥": 115, "커브": 123, "드리블": 128, "볼 컨트롤": 117, "민첩성": 126, "밸런스": 128, "반응 속도": 122,
        "대인 수비": 59, "태클": 62, "가로채기": 60, "헤더": 101, "슬라이딩 태클": 57, "몸싸움": 104, "스태미너": 122, "적극성": 89, "점프": 99, "침착성": 128,
        "GK 다이빙": 25, "GK 핸들링": 24, "GK 킥": 23, "GK 반응속도": 23, "GK 위치 선정": 23,
    }  # fmt: skip
    official = {"ST": 116, "LW": 120, "CF": 119, "RW": 120, "CAM": 119, "LM": 120, "CM": 113, "RM": 120, "CDM": 93, "LWB": 97, "CB": 80,
                "RWB": 97, "LB": 92, "SW": 80, "RB": 92, "GK": 34}  # fmt: skip
    assert position_ovrs(stats) == official and position_ovrs({}) == {}

    _name_twins(toolbox.conn)
    toolbox.conn.execute("UPDATE card_detail SET stats = ?, positions = ? WHERE spid = 845000005", (json.dumps(stats), json.dumps({"LW": 120})))
    toolbox.conn.execute("UPDATE card SET main_position = 'LW', ovr = 120 WHERE spid = 845000005")
    assert [toolbox._ovr(845000005, role, 8) for role in ("LW", "LB", "DM", "LAM")] == [135, 107, 108, 134]
    assert toolbox._off_position(845000005, "LB") == "주 포지션 LW보다 OVR 28 낮음 (ovr에 반영됨)"
    assert toolbox._off_position(845000005, "LAM") is None
    # 캔버스도 같은 수치, 모델이 읽는 캔버스 글에도
    tools = _live_canvas(toolbox, LB=("조 콜", "CH"))
    assert next(s["player"]["ovr"] for s in tools.state["slots"] if s["slot"] == "LB") == 107
    assert "주 포지션 LW보다 28 낮음" in format_squad_state_for_model(tools.state)


def test_squad_knobs_turn_wishes_into_the_search(toolbox):  # noqa: F811
    toolbox.conn.executemany(
        "INSERT INTO card_price (spid, grade, price, fetched_at) VALUES (?, ?, ?, '2026-09-28T12:00:00+00:00')",
        [(101000011, 8, 2_000_000_000), (250000009, 8, 600_000_000)],
    )
    toolbox.conn.commit()
    args = {"team_color": "아스널", "slots": "DM,DM"}
    base = run(toolbox, "recommend_squad", args)
    assert sorted(s["player"] for s in base["lineup"]) == ["볼란치L", "볼란치R"]
    # 뺄 선수: 그 자리를 다른 선수로
    r = run(toolbox, "recommend_squad", {**args, "exclude": "볼란치R"})
    assert "볼란치R" not in [s["player"] for s in r["lineup"]] and r["applied"]["exclude"] == ["볼란치R"]
    # 가진 카드: 그 카드로 고정, 시세는 0
    r = run(toolbox, "recommend_squad", {**args, "owned": "볼란치L:ICON:5"})
    mine = next(s for s in r["lineup"] if s.get("owned"))
    assert mine["player"] == "볼란치L" and r["total_price_bp"] == base["total_price_bp"] - 900_000_000
    # 강화 하한: 덜 강화해 쓴 카드는 그 강화 시세로
    r = run(toolbox, "recommend_squad", {**args, "min_grade": 8})
    assert {s["card"]["most_used_grade"] for s in r["lineup"]} == {8}
    # 모르는 능력치는 도구 오류 (모델이 고쳐 다시 부른다)
    assert toolbox.run("recommend_squad", {**args, "prefer": "DM:없는능력치"})[1] is True


def test_high_salary_knob_picks_the_higher_salary_card_not_the_pricier_one(toolbox):  # noqa: F811
    # "고급여 키퍼"는 돈(invest)이 아니라 카드 급여: 볼란치L ICON(급여 15, 많이 씀) 대신 볼란치R(급여 20)
    toolbox.conn.executemany(
        "INSERT INTO card (spid, pid, season_id, name, salary, updated_at) VALUES (?, ?, ?, ?, ?, 'x')",
        [(250000009, 9, 250, "볼란치R", 20), (101000011, 11, 101, "볼란치L", 15)],
    )
    toolbox.conn.commit()
    args = {"team_color": "아스널", "slots": "DM"}
    pick = lambda r: (r["lineup"][0]["player"], r["lineup"][0]["card"]["salary"])  # noqa: E731
    assert pick(run(toolbox, "recommend_squad", args)) == ("볼란치L", 15)
    r = run(toolbox, "recommend_squad", {**args, "high_salary": ["DM"]})
    assert pick(r) == ("볼란치R", 20) and r["applied"]["high_salary"] == ["DM"]
    r = run(toolbox, "recommend_squad", {**args, "min_salary": [{"role": "DM", "min_salary": 18}],
                                       "prefer": [{"role": "DM", "stat": "키"}]})
    assert pick(r) == ("볼란치R", 20)
    r = run(toolbox, "recommend_squad", {**args, "min_salary": [{"role": "DM", "min_salary": 30}],
                                       "include": [{"player": "볼란치R"}]})
    assert r["lineup"][0]["player"] is None and r["include"]["볼란치R"] is None and r["problems"]
    assert toolbox.run("recommend_squad", {**args, "high_salary": "DM:많이"})[1] is True  # 형식 오류는 도구 오류


def test_min_weak_foot_keeps_only_cards_at_or_above_it(toolbox):  # noqa: F811
    # "양발 볼란치": 많이 쓰는 볼란치L ICON(약발 4) 대신 약발 5인 볼란치R
    for sp_id, left in ((101000011, 4), (250000009, 5)):
        toolbox.conn.execute("UPDATE card_detail SET left_foot = ?, right_foot = 5 WHERE spid = ?", (left, sp_id))
        assert toolbox.conn.execute("SELECT changes()").fetchone()[0] == 1
    toolbox.conn.commit()
    args = {"team_color": "아스널", "slots": ["DM"]}
    pick = lambda n: run(toolbox, "recommend_squad", {**args, "min_weak_foot": [{"role": "볼란치", "min_weak_foot": n}]})["lineup"][0]  # noqa: E731
    assert (pick(4)["player"], pick(4)["card"]["weak_foot"]) == ("볼란치L", 4)  # 4 이상이면 많이 쓰는 카드 그대로
    assert (pick(5)["player"], pick(5)["card"]["weak_foot"]) == ("볼란치R", 5)
    for shorthand in ("볼란치:5", {"볼란치": 5}):
        assert run(toolbox, "recommend_squad", {**args, "min_weak_foot": shorthand})["lineup"][0]["player"] == "볼란치R"
    assert "weak_foot" not in run(toolbox, "recommend_squad", args)["lineup"][0]["card"]
    toolbox.conn.execute("UPDATE card_detail SET left_foot = NULL")  # 상세가 없으면 양발이라고 하지 않는다
    toolbox.conn.commit()
    assert pick(5)["player"] is None
    assert toolbox.run("recommend_squad", {**args, "min_weak_foot": [{"role": "DM", "min_weak_foot": 6}]})[1] is True
    err, failed = toolbox.run("recommend_squad", {**args, "min_weak_foot": [{"role": "DM"}]})
    assert failed and "형식" in err and "KeyError" not in err


def test_invest_pins_a_dearer_card_within_the_ceiling_and_rebuilds_the_rest(toolbox):  # noqa: F811
    # 볼란치L ICON 5강 9억(많이 씀, 더 높은 강화 시세 없음) / 볼란치R S250 5강 3억, 8강 10억 5천만
    from fco_meta.chatbot.tools import INVEST_CEILING, INVEST_FIRST_GAP

    assert [round(INVEST_CEILING - INVEST_FIRST_GAP * 0.5 ** (n - 1), 3) for n in (1, 2, 3, 4)] == [0.5, 0.7, 0.8, 0.85]
    toolbox.conn.execute("INSERT INTO card_price (spid, grade, price, fetched_at) VALUES (250000009, 8, 1050000000, '2026-09-28T12:00:00+00:00')")
    toolbox.conn.commit()
    args = {"team_color": "아스널", "slots": "DM", "max_total_price_bp": 2_100_000_000}
    base = run(toolbox, "recommend_squad", args)
    assert (base["lineup"][0]["player"], base["total_price_bp"]) == ("볼란치L", 900_000_000) and "invest" not in base
    # DM 한 자리: 한도 50% = 10억 5천만 → 지금(9억)보다 비싸고 한도 안인 카드 (볼란치R 8강)로 고정
    r = run(toolbox, "recommend_squad", {**args, "invest": "DM"})
    assert r["invest"]["ceiling"] == "10억 5,000만" and len(r["invest"]["changed"]) == 1
    assert (r["lineup"][0]["player"], r["lineup"][0]["card"]["most_used_grade"], r["total_price_bp"]) == ("볼란치R", 8, 1_050_000_000)
    # 한도 안에 더 비싼 카드가 없으면 그대로 두고 알린다
    r = run(toolbox, "recommend_squad", {**args, "max_total_price_bp": 1_200_000_000, "invest": "DM"})
    assert not r["invest"]["changed"] and "이미 투자 자리에 예산의 75%" in r["invest"]["note"]  # 기본이 이미 한도(6억) 넘게 씀
    # 두 자리면 한도 70%를 투자 자리 합계로 본다: 21억 → 14억 7천만. R을 8강(10억 5천만)으로 올리면 L 9억과 합쳐 19억 5천만이라 안 됨
    two = run(toolbox, "recommend_squad", {**args, "slots": "DM,DM", "invest": "DM"})
    assert two["invest"]["ceiling"] == "14억 7,000만" and not two["invest"]["changed"] and two["invest"]["spent"].endswith("예산의 57%")
    assert len({p["player"] for p in two["lineup"]}) == 2
    # 예산이 없으면 기본 스쿼드 총액을 기준으로 옮긴다 (답에 예산을 쓰지 말라는 안내와 함께)
    r = run(toolbox, "recommend_squad", {"team_color": "아스널", "slots": "DM", "invest": "DM"})
    assert "기본 스쿼드 총액" in r["invest"]["budget_from_base"]


def test_min_total_salary_raises_the_salary_with_the_smallest_usage_loss(toolbox):  # noqa: F811
    # 볼란치L ICON 급여 15(많이 씀) / 볼란치R 급여 20. 기본은 L, 하한 18이면 R로 (L로는 못 맞춤), 30이면 못 맞췄다고 알린다
    toolbox.conn.executemany(
        "INSERT INTO card (spid, pid, season_id, name, salary, updated_at) VALUES (?, ?, ?, ?, ?, 'x')",
        [(250000009, 9, 250, "볼란치R", 20), (101000011, 11, 101, "볼란치L", 15)],
    )
    toolbox.conn.commit()
    args = {"team_color": "아스널", "slots": "DM"}
    assert run(toolbox, "recommend_squad", args)["total_salary"] == 15
    r = run(toolbox, "recommend_squad", {**args, "min_total_salary": 18})
    assert (r["lineup"][0]["player"], r["total_salary"]) == ("볼란치R", 20) and r["salary_floor"] == {"target": 18, "met": True, "automatic": False}
    r = run(toolbox, "recommend_squad", {**args, "min_total_salary": 30})
    assert r["total_salary"] == 20 and r["salary_floor"] == {"target": 30, "met": False, "automatic": False}
    assert any("하한 30" in problem for problem in r["problems"])
    # 급여 상한이 하한보다 낮으면 상한까지만 (상한을 넘기지 않는다)
    r = run(toolbox, "recommend_squad", {**args, "max_total_salary": 17, "min_total_salary": 30})
    assert r["total_salary"] == 15


def test_full_squads_fill_the_salary_to_cap_minus_five_unless_told(toolbox, monkeypatch):  # noqa: F811
    from fco_meta.chatbot.tools import SALARY_CAP, SALARY_FILL_GAP

    floors = []
    real = toolbox._raise_salary
    monkeypatch.setattr(toolbox, "_raise_salary", lambda sq, chosen, knobs: floors.append(knobs.get("min_total_salary")) or real(sq, chosen, knobs))
    r = run(toolbox, "recommend_squad", {"team_color": "아스널", "formation": "4-2-3-1"})
    assert floors[0] == SALARY_CAP - SALARY_FILL_GAP and "min_total_salary" not in (r.get("applied") or {})  # 기본값은 사용자의 바람이 아니다
    floors.clear()
    run(toolbox, "recommend_squad", {"team_color": "아스널", "formation": "4-2-3-1", "max_total_salary": 280})
    assert floors[0] == 280 - SALARY_FILL_GAP  # 상한을 말하면 그 상한 기준
    floors.clear()
    run(toolbox, "recommend_squad", {"team_color": "아스널", "slots": "DM,DM", "max_total_salary": 40})
    assert floors[0] is None  # 두세 자리 조합에는 적용하지 않는다


def test_season_code_matches_exactly_before_any_season_containing_it():
    from fco_meta.chatbot.tools import _season_hits

    names = ["FAC (Football Association Champions)", "CH (Continental Heroes)", "25 TOTS (25 Team Of The Season)", "26 TOTS (26 Team Of The Season)"]
    assert _season_hits("ch", names, str) == ["CH (Continental Heroes)"]  # FAC의 'Champions'에 걸리지 않는다
    assert _season_hits("continentalheroes", names, str) == ["CH (Continental Heroes)"]
    assert _season_hits("tots", names, str) == names[2:]  # 정확한 시즌이 없으면 그 글자가 든 시즌들
    assert _season_hits("ch", names[:1], str, exact=True) == []  # 'CH'는 그 자체로 시즌이라 FAC로 대신하지 않는다


def test_any_trait_and_include_cards_obey_the_slots_trait_wish(toolbox):  # noqa: F811
    from fco_meta.chatbot.tools import ANY_TRAIT, parse_traits

    assert parse_traits("아무") == [ANY_TRAIT] and parse_traits("라브, 트릭") == ["라인 브레이커", "트릭스터"]
    # 볼란치L ICON만 트릭스터. "신특 있는 볼란치R"을 DM에 넣으라는데 R 카드엔 신특이 없으면 신특 없는 R을 넣지 않는다
    toolbox.conn.execute("UPDATE card_detail SET traits = '[\"트릭스터\"]' WHERE spid = 101000011")
    toolbox.conn.commit()
    r = run(toolbox, "recommend_squad", {"team_color": "아스널", "slots": "DM", "traits": "DM:아무"})
    assert [(s["player"], s["card"]["new_traits"]) for s in r["lineup"]] == [("볼란치L", ["트릭스터"])]
    r = run(toolbox, "recommend_squad", {"team_color": "아스널", "slots": "DM", "traits": "DM:아무", "include": "볼란치R:DM"})
    assert all(s["player"] != "볼란치R" for s in r["lineup"] if s.get("player"))


def test_squad_trait_knob_keeps_only_cards_with_the_traits(toolbox):  # noqa: F811
    # 볼란치L ICON만 트릭스터가 달려 있다
    toolbox.conn.execute("UPDATE card_detail SET traits = '[\"트릭스터\"]' WHERE spid = 101000011")
    toolbox.conn.execute("INSERT INTO card_price (spid, grade, price, fetched_at) VALUES (101000011, 8, 2000000000, 'x')")
    toolbox.conn.commit()
    args = {"team_color": "아스널", "slots": "DM"}
    r = run(toolbox, "recommend_squad", {**args, "traits": "DM:트릭"})
    assert [(s["player"], s["card"]["new_traits"]) for s in r["lineup"]] == [("볼란치L", ["트릭스터"])]
    # 트릭 or 라브: 트릭이 달린 L 그대로 (라브는 8강 이상이면 달 수 있다고만, 가격은 그대로), 어느 것도 없으면 그 자리를 채우지 못한다
    card = run(toolbox, "recommend_squad", {**args, "traits": "DM:트릭,라브"})["lineup"][0]["card"]
    assert card["new_traits"] == ["트릭스터"] and card["addable_trait"] == "라인 브레이커" and card["most_used_grade"] == 5
    assert run(toolbox, "recommend_squad", {**args, "traits": "DM:라브,체"})["lineup"][0]["player"] is None


def test_diagnose_team_ranks_each_starter_and_shows_who_rankers_use_more(toolbox):  # noqa: F811
    picks = [{"role": "DM", "player": "볼란치 L", "season": "S101", "grade": 8}, {"role": "DM", "player": "없는선수"}]
    r = run(toolbox, "diagnose_team", {"picks": picks, "team_color": "아스널"})
    low, missing = r["slots"]
    # 순위는 선수가 아니라 시즌 카드 기준: 사용자의 S101 카드는 랭커가 안 써서 순위가 없고, 같은 선수의 ICON 카드는 쓰였다고만 알린다
    assert "usage_rank" not in low and "이 시즌 카드를 쓴 기록이 없음" in low["note"] and "ICON 카드로 씀" in low["note"]
    assert "usage_rank" not in missing and "기록이 없음" in missing["note"]
    r = run(toolbox, "diagnose_team", {"picks": [{"role": "DM", "player": "볼란치 L", "season": "ICON"}], "team_color": "아스널"})
    assert r["slots"][0]["usage_rank"] == 1 and r["slots"][0]["rankers_card"]["season"] == "ICON" and r["slots"][0]["used_more"] == []
    # 이미 팀에 있는 선수는 '더 많이 쓰는 선수'로 권하지 않는다
    r = run(toolbox, "diagnose_team", {"picks": [*picks[:1], {"role": "DM", "player": "볼란치R"}], "team_color": "아스널"})
    assert r["slots"][0]["used_more"] == [] and r["slots"][1]["usage_rank"] == 2  # 볼란치R의 카드는 ICON 다음
    assert toolbox.run("diagnose_team", {"picks": [{"role": "윙어", "player": "x"}]})[1] is True  # 자리 여럿을 뜻하는 말은 거절


def test_amounts_in_the_question_count_as_known():
    from fco_meta.chatbot.numbers import unsupported_numbers

    block = "[사용자 팀: @예시 · 4-2-2-2 · 총 급여 309 · 총액 37억 1,778만]\nGK 골키퍼 (HG, 12강, 급여 21, 9억 1,500만)\n[/사용자 팀]\n내 팀 평가해줘"
    assert unsupported_numbers("총액 37억 1,778만, 골키퍼는 9억 1,500만입니다", [], block) == []  # 팀 블록의 값은 근거
    assert unsupported_numbers("총액 40억입니다", [], block) == ["40억"]


def test_sums_and_differences_of_real_amounts_count_as_backed():
    from fco_meta.chatbot.numbers import unsupported_numbers

    r = {"card": {"sp_id": 283192448, "price_at_most_used_grade": {"price_bp": 915000000, "price": "9억 1,500만"}},
         "upgrade": {"price": "12억 2,000만"}, "win": 0.528, "other": 0.505}  # fmt: skip
    assert unsupported_numbers("올리는 데 3억 500만 더, 약 3.1억, 승률 2.3%p 높아요", [r]) == []  # 차이
    assert unsupported_numbers("둘이 21억 3,500만", [r]) == []  # 합
    assert unsupported_numbers("5억 3,370만입니다", [r]) == ["5억 3,370만"]  # 카드 id끼리의 합·차로는 맞추지 않는다
    assert unsupported_numbers("TOP 10,000명 기준", [r]) == []  # 시스템 프롬프트의 사실


def test_check_squad_takes_the_users_own_card_and_candidates_take_exclude(toolbox):  # noqa: F811
    toolbox.conn.execute("INSERT OR IGNORE INTO meta_season (season_id, class_name) VALUES (777, 'S777 (Rare)')")
    toolbox.conn.execute("INSERT INTO card (spid, pid, season_id, name, salary, updated_at) VALUES (777000009, 9, 777, '볼란치R', 12, 'x')")
    toolbox.conn.execute("INSERT INTO card_detail (spid, grade, positions, traits, summary, stats, clubs, fetched_at, nation)"
                         " VALUES (777000009, 1, '{}', '[]', '{}', '{}', '[{\"club\": \"아스널\"}]', 'x', '잉글랜드')")  # 아스널 경력 카드
    toolbox.conn.commit()
    args = {"team_color": "아스널", "slots": "DM,DM"}
    picks = [{"role": "DM", "player": "볼란치R", "season": "S777"}, {"role": "DM", "player": "볼란치L"}]
    r = run(toolbox, "check_squad", {**args, "picks": picks})
    assert not r["ok"] and "owned: true" in r["problems"][0]  # 랭커가 이 자리에 안 쓴 시즌
    picks[0]["owned"] = True  # 사용자가 가진 카드면 받아 준다 (시세는 총액에서 뺌)
    r = run(toolbox, "check_squad", {**args, "picks": picks})
    assert r["ok"] and r["owned"]["players"] == ["볼란치R"]
    c = run(toolbox, "squad_candidates", {**args, "exclude": "볼란치R"})
    assert "볼란치R" not in [p["player"] for p in c["candidates"]["DM"]] and c["candidates"]["DM"]


def test_include_alone_picks_the_players_club(toolbox):  # noqa: F811
    # "볼란치R 포함 스쿼드"처럼 팀컬러 없이 선수만 오면 그 선수 클럽 경력 중 랭커가 그 선수를 쓴 클럽 (예전엔 레알·전체 랭커로 짰다)
    r = run(toolbox, "recommend_squad", {"formation": "4-2-3-1", "include": "볼란치R"})
    assert r["team_color"] == "아스널" and r["team_color_from_include"]["team_color"] == "아스널"
    assert r["include"] == {"볼란치R": "볼란치R"} and "11명 모두" in r["team_color_rule"]
    # 팀컬러를 말했으면 그대로 (include로 바꾸지 않음)
    assert "team_color_from_include" not in run(toolbox, "recommend_squad", {"team_color": "아스널", "formation": "4-2-3-1", "include": "볼란치R"})


def test_unknown_team_color_says_ask_back(toolbox):  # noqa: F811
    content, is_error = toolbox.run("recommend_squad", {"team_color": "첨시", "formation": "4-1-2-3"})
    assert is_error and "되물을 것" in json.loads(content)["error"]


def test_include_without_shared_club_falls_back_to_nation(toolbox):  # noqa: F811
    from fco_meta.crawler.models import TeamColor

    # 함께 뛴 클럽이 없으면 같은 국적 팀컬러 (픽스처 카드는 모두 잉글랜드)
    toolbox.conn.execute("UPDATE card_detail SET clubs = '[{\"club\": \"첼시\"}]' WHERE spid = 101000011")
    toolbox.catalog.entries.append(TeamColor(id=1004, name="잉글랜드", category="nationality", group_id=9))
    toolbox.catalog.entries[:] = [t for t in toolbox.catalog.entries if not (t.id == 1004 and t.category == "club")]
    clubs = toolbox._include_clubs(["볼란치R", "볼란치L"])
    assert [(t.name, t.category) for t in clubs] == [("잉글랜드", "nationality")]


def test_player_detail_forgives_a_one_letter_typo(toolbox):  # noqa: F811
    from fco_meta.chatbot.tools import _typo_close

    assert _typo_close("손흥미", "손흥민") and _typo_close("반페르쉬", "반페르시") and _typo_close("베켄바우어", "베켄바워")
    assert _typo_close("룸바르디이", "롬바르디아") and _typo_close("챌시", "첼시")
    assert not _typo_close("손흥민", "손흥민") and not _typo_close("첨시", "첼시") and not _typo_close("메시", "메시아스")
    r = run(toolbox, "get_player_detail", {"name": "볼란치", "team_color": "4231아스날"})  # 팀컬러 오타·붙여 쓴 포메이션은 고쳐 찾는다
    assert {p["name"] for p in r["players"]} == {"볼란치L", "볼란치R"}
    r = run(toolbox, "get_player_detail", {"name": "볼란추R"})  # 볼란치L·볼란치R 둘 다 비슷하고 사용 차이가 작으면 고치지 않는다
    assert r["usage"] == [] and "typo" not in r


def test_player_detail_season_card_even_if_rankers_never_used_it(toolbox, monkeypatch):
    from fco_meta.chatbot import player_search
    from fco_meta.chatbot.tools import for_model
    from fco_meta.market.models import Card, CardDetail

    card = Card(210000009, "볼란치R", "GR", "CDM", 90, 14, None, None, {11: 12345})
    detail = CardDetail(card.spid, 1, {"CDM": 90}, None, None, None, None, None, 5, 4, None,
                        traits=["스피드스터"], stats={"가속력": 99})
    monkeypatch.setattr(player_search, "season_cards", lambda n, s: [card] if s.lower() == "gr" else [])
    monkeypatch.setattr(player_search, "card_preview", lambda spid: detail)
    r = run(toolbox, "get_player_detail", {"name": "볼란치R", "season": "gr"})
    assert (r["season_card"]["season"], r["season_card"]["salary"], r["season_card"]["ovr"]) == ("GR", 14, 90)
    assert "찾지 못함" in run(toolbox, "get_player_detail", {"name": "볼란치R", "season": "TOTY"})["season_card"]["note"]
    assert r["season_card"]["new_traits"] == ["스피드스터"]
    assert run(toolbox, "get_player_detail", {"name": "볼란치R", "season": "gr", "fields": []}) == r
    def selected(fields):
        return for_model("get_player_detail", run(toolbox, "get_player_detail",
                         {"name": "볼란치R", "season": "gr", "fields": fields}))
    stats = selected(["stats"])
    assert set(stats) == {"season_card"} and stats["season_card"]["stats"] == {"가속력": 99}
    assert "prices" not in stats["season_card"] and "traits" not in stats["season_card"]
    monkeypatch.setattr(player_search, "card_preview", lambda _: pytest.fail("unexpected preview"))
    assert selected(["prices"])["season_card"]["prices"]["11강"] == "1만 2,345"
    monkeypatch.setattr(player_search, "season_cards", lambda *_: pytest.fail("unexpected live search"))
    assert "season_card" not in selected(["usage"])



def test_recommended_cards_show_their_new_traits(toolbox):  # noqa: F811
    toolbox.conn.execute("UPDATE card_detail SET traits = '[\"트릭스터\", \"테크니컬 드리블러\"]' WHERE spid = 101000011")
    toolbox.conn.commit()
    r = run(toolbox, "recommend_players", {"team_color": "아스널", "role": "DM"})
    cards = {c["sp_id"]: c for p in r["players"] for c in p["cards"]}
    assert cards[101000011]["new_traits"] == ["트릭스터"]  # 신규특성만, 조건 없이도


def test_leftover_after_11_swaps_to_better_cards_then_ranker_owned_top_grades_in_order(toolbox):  # noqa: F811
    from types import SimpleNamespace

    def opt(pid, sp, grade, price, usage, salary=25):
        return {"entry": {"pid": pid, "name": f"p{pid}", "usage_rate": usage}, "card": {"sp_id": sp, "most_used_grade": grade},
                "price": price, "salary": salary, "tags": set()}  # fmt: skip

    prices = {(1, 11): 10, (2, 11): 50, (3, 11): 10, (3, 12): 30, (3, 13): 60, (4, 11): 10, (4, 12): 20, (4, 13): 25}
    ovr = {1: 150, 2: 160, 3: 140, 4: 140}
    toolbox._price = lambda sp, g: {"grade": g, "price_bp": prices[(sp, g)]} if (sp, g) in prices else None
    toolbox._ovr = lambda sp, role, g: ovr[sp] + g
    st_now, st_better, rb, gk = opt(1, 1, 11, 10, 0.5), opt(2, 2, 11, 50, 0.5, salary=20), opt(3, 3, 11, 10, 0.4), opt(4, 4, 11, 10, 0.4)
    sq = SimpleNamespace(slot_options=[("ST", [st_now, st_better]), ("RB", [rb]), ("GK", [gk])], limits={"price": 125, "salary": 315}, reqs={}, targets={})
    assert toolbox._better_cards(sq, [st_now, rb, gk], {"min_total_salary": 72})[0] is st_now
    st_better["score"] = 0.4
    assert toolbox._better_cards(sq, [st_now, rb, gk], {})[0] is st_now
    st_better["score"] = 0.5
    chosen = toolbox._better_cards(sq, [st_now, rb, gk], {})  # 같은 순위 점수와 더 높은 OVR
    assert [(c["entry"]["pid"], c["card"]["most_used_grade"]) for c in chosen] == [(2, 11), (3, 11), (4, 11)]
    # 남은 55: 키퍼 먼저 — 13강은 아무도 안 써서 12강(+10, 랭커 4명) → 풀백 13강(+50)은 안 돼 12강(+20, 랭커 2명)
    toolbox._ranker_top_grades = lambda: {(4, 12): 4, (3, 12): 2, (3, 13): 2}
    chosen = toolbox._top_grades(sq, chosen, {})
    assert [c["card"]["most_used_grade"] for c in chosen] == [11, 12, 12] and chosen[2]["top_grade_rankers"] == 4
    toolbox._ranker_top_grades = lambda: {(4, 12): 1, (3, 12): 1}  # 랭커 1명뿐인 12·13강은 매물이 거의 없어 올리지 않는다
    assert [c["card"]["most_used_grade"] for c in toolbox._top_grades(sq, [st_better, rb, gk], {})] == [11, 11, 11]
    toolbox._ranker_top_grades = lambda: {}  # 그 강화로 쓰는 랭커가 없으면 올리지 않는다
    assert [c["card"]["most_used_grade"] for c in toolbox._top_grades(sq, [st_better, rb, gk], {})] == [11, 11, 11]
    lower = {**st_now, "card": {"sp_id": 1, "most_used_grade": 10}}
    prices[(1, 11)] = 1000  # 11강이 너무 비싸 못 올린 카드가 있을 때
    tight = SimpleNamespace(slot_options=sq.slot_options, limits={"price": 31}, reqs={}, targets={})  # 남은 돈 1 (예산의 10% 미만): 카드를 바꾸지 않는다
    assert toolbox._better_cards(tight, [lower, rb, gk], {})[0] is lower
    roomy = SimpleNamespace(slot_options=sq.slot_options, limits={"price": 125, "salary": 315}, reqs={}, targets={})  # 많이 남으면 다른 자리는 더 좋게
    assert toolbox._better_cards(roomy, [lower, rb, gk], {})[0]["entry"]["pid"] == 2
    assert toolbox._not_raised(tight, [lower, rb, gk], {})[0]["card"] == "p1  10강"


def _squad_state(targets, slot_options, price, **kw):
    from fco_meta.chatbot.tools import _Squad

    base = {"tc": None, "tc_name": "", "fits": None, "season_rule": False, "usage_id": 0, "chem": None, "derived": None, "include_clubs": None,
            "must": [], "formation": None, "source": "", "layout": {}, "layout_squads": None, "slots": None, "strict": False, "first": None}  # fmt: skip
    return _Squad(**{**base, "reqs": {}, "limits": {"price": price, "salary": 315}, "slot_options": slot_options, "targets": targets, **kw})


def _squad_option(pid, prices, usage=0.5, grade=8, **kw):
    return {"entry": {"pid": pid, "name": f"p{pid}", "usage_rate": usage}, "card": {"sp_id": pid, "most_used_grade": grade, "rankers": 10, "season": "S"},
            "price": prices[grade], "salary": 20, "tags": set(), **kw}  # fmt: skip


def test_spend_shares_pool_alike_positions_and_thin_value_bands(db):  # noqa: F811
    from fco_meta.analytics import UsageStore
    from fco_meta.analytics.usage import spend_shares

    conn, as_of = db.conn, "2027-01-01T00:00:00+09:00"
    assert UsageStore(conn).build_spend_shares() == 0 and spend_shares(conn, 10**9) == {}  # 시세가 있는 스쿼드가 없다

    def squads(first, n, total, wings, wing_share, priced=True):
        """n명: 윙 두 자리(wings)가 wing_share씩, 나머지 9자리가 남은 돈을 똑같이."""
        for rank in range(first, first + n):
            conn.execute("INSERT INTO ranker_squad VALUES (?, '1vs1', ?, 0, ?, ?, NULL, 1, 1, 1)", (as_of, rank, f"o{rank}", f"m{rank}"))
            for i, pos in enumerate((0, 3, 4, 6, 7, 9, 11, 18, 25, *wings)):
                sp, share = rank * 100 + i, wing_share if pos in wings else (1 - 2 * wing_share) / 9
                conn.execute("INSERT INTO match_player (match_id, ouid, sp_id, season_id, pid, sp_position, sp_grade, starter)"
                             " VALUES (?, ?, ?, 1, ?, ?, 8, 1)", (f"m{rank}", f"o{rank}", sp, sp, pos))  # fmt: skip
                if priced or i:
                    conn.execute("INSERT INTO card_price (spid, grade, price, fetched_at) VALUES (?, 8, ?, 'x')", (sp, round(total * share)))

    squads(1, 38, 2_000_000_000, (12, 16), 0.10)  # RM·LM 38명
    squads(101, 2, 2_000_000_000, (23, 27), 0.30)  # RW·LW는 2명뿐: 그 두 명의 30%가 아니라 윙 전체 평균
    squads(201, 2, 100_000_000_000, (12, 16), 0.40)  # 1000억대도 2명뿐: 전체 금액대 평균
    squads(301, 5, 2_000_000_000, (12, 16), 0.45, priced=False)  # 시세를 모르는 카드가 있으면 세지 않는다
    assert UsageStore(conn).build_spend_shares() > 0
    low, high = spend_shares(conn, 2_000_000_000), spend_shares(conn, 100_000_000_000)
    assert low["RW"] == low["LM"] == low["RAM"] == pytest.approx((38 * 0.10 + 2 * 0.30) / 40)
    assert high["RW"] == pytest.approx((38 * 0.10 + 2 * 0.30 + 2 * 0.40) / 42)
    assert "CM" not in low and spend_shares(conn, 2_000_000_000, "manager") == {}  # 없는 자리·모드는 빈 값
    conn.execute("DELETE FROM ranker_squad WHERE data_as_of = ? AND rank > 5", (as_of,))
    assert UsageStore(conn).build_spend_shares() == 0 and spend_shares(conn, 2_000_000_000) == low  # 수집이 적은 날은 앞서 만든 값을 둔다


def test_budget_targets_follow_ranker_shares(toolbox, monkeypatch):  # noqa: F811
    from fco_meta.chatbot import tools

    monkeypatch.setattr(tools, "spend_shares", lambda conn, total, mode: {"ST": 0.3, "GK": 0.1})
    p = {8: 1}
    slots = [("ST", [_squad_option(1, p)]), ("GK", [_squad_option(2, p)])]
    assert toolbox._spend_targets(_squad_state({}, slots, 1000)) == pytest.approx({"ST": 750, "GK": 250})  # 자리들의 합이 예산이 되게
    owned = [("ST", [_squad_option(1, p, owned=True)]), slots[1]]
    assert toolbox._spend_targets(_squad_state({}, owned, 1000)) == pytest.approx({"GK": 1000})  # 가진 카드에는 돈이 들지 않는다
    assert toolbox._spend_targets(_squad_state({}, slots, 1000, slots=["ST", "GK"])) == {}  # 몇 자리만 짤 때
    assert toolbox._spend_targets(_squad_state({}, [*slots, ("CM", slots[0][1])], 1000)) == {}  # 비율을 모르는 자리가 있을 때


def test_recommend_squad_uses_the_shares_only_with_a_budget_to_spend(toolbox, monkeypatch):  # noqa: F811
    from fco_meta.chatbot import tools
    from fco_meta.market.roles import ROLES

    monkeypatch.setattr(tools, "spend_shares", lambda conn, total, mode: dict.fromkeys(ROLES, 0.1))
    seen, original = [], toolbox._share_options
    monkeypatch.setattr(toolbox, "_share_options", lambda sq, knobs: seen.append(sq.targets) or original(sq, knobs))
    args = {"team_color": "아스널", "formation": "4-2-3-1"}
    for extra in ({"max_total_price": 11_000_000_000}, {"max_total_price": 11_000_000_000, "spend": False}, {}):
        run(toolbox, "recommend_squad", {**args, **extra})
    assert seen[0] and all(v == pytest.approx(1_000_000_000) for v in seen[0].values()) and seen[1:] == [{}, {}]  # 시세를 모르는 카드가 있으면 기준 총액도 없다


def test_without_a_budget_the_usual_total_is_split_by_the_shares(toolbox, monkeypatch):  # noqa: F811
    """금액을 말하지 않으면 볼란치 두 장에 37%가 쏠리던 문제. 총액은 비슷하게 두고 자리별로만 나눈다."""
    from fco_meta.chatbot import tools
    from fco_meta.market.roles import ROLES

    conn, eok = toolbox.conn, 100_000_000
    conn.execute("DELETE FROM card_price")
    for (sp,) in conn.execute("SELECT DISTINCT sp_id FROM usage_stats").fetchall():
        conn.executemany("INSERT INTO card_price (spid, grade, price, fetched_at) VALUES (?, ?, ?, 'x')", [(sp, g, g * eok) for g in range(1, 14)])
    seen, original = [], Toolbox._share_options
    monkeypatch.setattr(Toolbox, "_share_options", lambda self, sq, knobs: seen.append((sq.limits.get("price"), sq.targets)) or original(self, sq, knobs))
    args = {"team_color": "아스널", "formation": "4-2-3-1"}

    usual = run(toolbox, "recommend_squad", args)
    assert seen.pop() == (None, {}) and "split_from_base" not in usual  # 비율이 아직 수집되지 않았으면 전과 같다

    monkeypatch.setattr(tools, "spend_shares", lambda conn, total, mode: dict.fromkeys(ROLES, 0.1))
    tb = Toolbox(conn)  # 앞 결과가 캐시되지 않은 새 도구
    r = run(tb, "recommend_squad", args)
    total, targets = seen.pop()
    assert total == usual["total_price_bp"] == pytest.approx(11 * next(iter(targets.values()))) and r["total_price_bp"] <= total
    assert "쓰지 말 것" in r["split_from_base"] and r["budget"]["max_total_price"] is None and r["leftover"]["price"] is None  # 말하지 않은 예산은 싣지 않는다
    assert "not_raised" not in r["budget"] and "raise_options" not in r["budget"]
    top = []
    monkeypatch.setattr(Toolbox, "_top_grades", lambda self, sq, chosen, knobs: top.append(1) or chosen)
    run(Toolbox(conn), "recommend_squad", args)
    assert not top and seen.pop()[1]  # 구하기 어려운 12·13강은 금액을 말했을 때만
    run(Toolbox(conn), "recommend_squad", {**args, "max_total_price": "55억"})
    assert top and seen.pop()[1]

    again = run(tb, "recommend_squad", {**args, "exclude": ["볼란치L"]})
    assert seen.pop()[0] == total and "볼란치L" not in [p["player"] for p in again["lineup"]]  # 한 명을 빼도 나머지 자리의 몫은 그대로
    for extra in ({"spend": False}, {"slots": ["DM", "DM"]}):  # 아끼라고 했거나 몇 자리만 짤 때는 나누지 않는다
        assert "split_from_base" not in run(tb, "recommend_squad", {**args, **extra}) and seen.pop() == (None, {})


def test_leftover_goes_to_slots_below_the_ranker_share_first(toolbox):  # noqa: F811
    prices = {1: {8: 10, 9: 40, 10: 90, 11: 200}, 2: {8: 1, 9: 5, 10: 12, 11: 40}}  # 1 = ST, 2 = GK (OVR이 훨씬 싸게 오른다)
    toolbox._price = lambda sp, g: {"grade": g, "price_bp": prices[sp][g]} if g in prices[sp] else None
    toolbox._ranker_top_grades = lambda: {}
    toolbox._ovr = lambda sp, role, g: 100 + g
    st, gk = _squad_option(1, prices[1]), _squad_option(2, prices[2])
    slots = [("ST", [st]), ("GK", [gk])]

    def grades(targets, budget, knobs=None, step=toolbox._spend):
        return [c["card"]["most_used_grade"] for c in step(_squad_state(targets, slots, budget), [st, gk], knobs or {})]

    assert grades({}, 101) == [9, 11]  # 비율이 없으면 OVR이 싸게 오르는 자리부터
    assert grades({"ST": 90, "GK": 10}, 101) == [10, 9]  # 톱이 먼저 몫(90)을 채우고, 키퍼는 남은 11로
    assert grades({"ST": 90, "GK": 10}, 135) == [10, 10]  # 톱 200·키퍼 40은 몫의 1.5배를 넘는다
    assert grades({"ST": 90, "GK": 10}, 135, {"invest": {"GK"}}) == [10, 11]  # 투자하라고 한 자리는 한도가 없다
    assert grades({"ST": 90, "GK": 10}, 135, step=toolbox._use_leftover) == [10, 10]  # 돈이 남아도 키퍼는 몫의 2배까지
    assert grades({"ST": 90, "GK": 20}, 135, step=toolbox._use_leftover) == [10, 11]  # 1.5배는 넘고 2배는 안 넘는다
    assert grades({"ST": 70, "GK": 10}, 500) == [10, 10] and grades({"ST": 70, "GK": 10}, 500, step=toolbox._use_leftover) == [11, 10]  # 다른 자리는 3배까지
    assert grades({"ST": 60, "GK": 10}, 500, step=toolbox._use_leftover) == [10, 10]
    assert grades({"ST": 70, "GK": 10}, 44) == [9, 8]  # 몫의 몇 %가 찼는지가 아니라 모자란 금액이 큰 자리부터 (키퍼부터 올리면 톱을 못 올린다)


def test_cards_that_do_not_suit_the_slot_share_are_tried_last(toolbox):  # noqa: F811
    prices = {1: {8: 1, 11: 5}, 2: {8: 10, 11: 80}, 3: {8: 200, 11: 900}, 4: {8: 1, 11: 5}, 5: {8: 2, 11: 12}}
    toolbox._price = lambda sp, g: {"grade": g, "price_bp": prices[sp][g]} if g in prices[sp] else None
    o = {i: _squad_option(i, p) for i, p in prices.items()}
    targets = {"ST": 100, "GK": 10}

    def tries(slots, knobs=None):
        return [[[c["entry"]["pid"] for c in options] for _, options in t] for t in toolbox._share_options(_squad_state(targets, slots, 500), knobs or {})]

    slots = [("ST", [o[1], o[2], o[3]]), ("GK", [o[4], o[5]])]
    # 11강도 몫의 70%에 못 미치는 1·4, 8강부터 몫의 1.5배를 넘는 3은 뺀다 → 안 되면 몫이 작은 키퍼부터 → 전체
    assert tries(slots) == [[[2], [5]], [[2], [4, 5]], [[1, 2, 3], [4, 5]]]
    assert tries(slots, {"save": {"ST"}}) == [[[1, 2, 3], [5]], [[1, 2, 3], [4, 5]]]  # 아끼라고 한 자리는 그대로
    assert tries([slots[0], slots[0]]) == [[[1, 2, 3], [1, 2, 3]]]  # 두 자리에 맞는 선수가 한 명뿐이면 거르지 않는다
    pinned = {**o[1], "entry": o[2]["entry"], "tags": {"include:p2"}}  # 넣을 선수의 싼 카드와 몫에 맞는 카드: 맞는 카드 먼저
    slots = [("ST", [pinned, {**o[2], "tags": {"include:p2"}}]), ("ST", [o[1], o[3]])]
    first = toolbox._share_options(_squad_state(targets, slots, 500), {})[0]
    assert [c["card"]["sp_id"] for c in first[0][1]] == [2] and len(first[1][1]) == 2


def test_the_cap_is_lifted_below_the_share_when_a_tenth_is_left_but_never_for_the_keeper(toolbox):  # noqa: F811
    prices = {1: {8: 12, 9: 40}, 2: {8: 12, 9: 40}, 3: {8: 14, 9: 45}, 4: {8: 300}}  # 다음 강화는 모두 몫(13)의 3배를 넘는다
    toolbox._price = lambda sp, g: {"grade": g, "price_bp": prices[sp][g]} if g in prices[sp] else None
    toolbox._ranker_top_grades = lambda: {}
    toolbox._ovr = lambda sp, role, g: 100 + g
    cards = {i: _squad_option(i, p) for i, p in prices.items()}

    def grades(budget, *slots, knobs=None):
        state = _squad_state({"RB": 13, "GK": 13, "ST": 300}, [(role, [cards[i]]) for role, i in slots], budget)
        return [c["card"]["most_used_grade"] for c in toolbox._use_leftover(state, [cards[i] for _, i in slots], knobs or {})]

    assert grades(350, ("RB", 1), ("ST", 4)) == [9, 8]  # 38 남음 (10% 이상)
    assert grades(345, ("RB", 1), ("ST", 4)) == [8, 8]  # 33 남음: 살 수는 있어도 10%가 안 된다
    assert grades(500, ("GK", 2), ("ST", 4)) == [8, 8]  # 키퍼는 잠근다
    assert grades(500, ("RB", 3), ("ST", 4)) == [8, 8]  # 이미 몫(13)을 채운 자리는 올리지 않는다
    assert grades(500, ("RB", 1), ("ST", 4), knobs={"save": {"RB"}}) == [8, 8]


def test_raise_options_offer_cards_near_the_share_for_lacking_slots(toolbox):  # noqa: F811
    prices = {1: {8: 10, 11: 20}, 2: {8: 40, 9: 90, 10: 120, 11: 400}, 3: {8: 100}, 4: {8: 95}, 5: {8: 1, 11: 2}, 6: {8: 10}, 7: {8: 100}, 8: {8: 5}}
    ovr = {1: 100, 2: 110, 3: 90, 4: 105, 5: 100, 6: 120, 7: 105, 8: 80}
    toolbox._price = lambda sp, g: {"grade": g, "price": str(prices[sp][g]), "price_bp": prices[sp][g]} if g in prices[sp] else None
    toolbox._ovr = lambda sp, role, g: ovr[sp] + g
    o = {i: _squad_option(i, p) for i, p in prices.items()}
    for i, used in enumerate((10, 6, 8, 4, 10, 10, 2, 1), start=1):
        o[i]["entry"] = {**o[i]["entry"], "rankers": 10}
        o[i]["card"] = {**o[i]["card"], "rankers": used}
    slots = [("DM", [o[1], o[2], o[3], o[4], o[6], o[7]]), ("GK", [o[5], o[2]]), ("CB", [o[6]])]
    targets = {"DM": 100, "GK": 50, "CB": 12}

    def offers(budget, chosen=(1, 5, 6), knobs=None, slots=slots):
        picked = toolbox._raise_options(_squad_state(targets, slots, budget), [o[i] for i in chosen], knobs or {})
        return [(i, [(c["entry"]["pid"], c["card"]["most_used_grade"], c["price"]) for c in cards]) for i, cards in picked]

    # 키퍼(1/50)와 몫을 거의 채운 센터백은 빼고. 3은 OVR이 더 낮고 6은 다른 자리에 있다. 많이 쓰는 카드 먼저 두 장, 강화는 몫의 1.5배 안에서 가장 높게
    assert offers(200) == [(0, [(2, 10, 120), (4, 8, 95)])]
    assert offers(120) == [(0, [(2, 9, 90), (4, 8, 95)])]  # 남은 돈 99로 살 수 있는 것만
    pair = [slots[0], ("DM", [o[3], o[8]]), *slots[1:]]
    assert [i for i, _ in offers(400, (1, 8, 5, 6), slots=pair)] == [1]  # 같은 역할의 두 자리가 다 모자라면 덜 쓰는 카드(8) 자리만
    locked = _squad_state({"GK": 50}, [("GK", [o[2]])], 500)
    assert [g["grade"] for g in toolbox._upgrades(locked, [o[2]], 400, None)["GK p2"]["grade_up"]] == [9]  # 남은 돈으로 살 수 있어도 키퍼는 몫의 2배까지만 알린다
    assert [g["grade"] for g in toolbox._upgrades(_squad_state({"DM": 50}, [("DM", [o[2]])], 500), [o[2]], 400, None)["DM p2"]["grade_up"]] == [9, 10]
    assert offers(22) == [] and offers(200, knobs={"save": {"DM"}}) == []  # 10%가 안 남았거나 아끼라고 한 자리
    assert toolbox._raise_options(_squad_state({}, slots, 200), [o[1], o[5], o[6]], {}) == []  # 비율이 없을 때
    view = toolbox._raise_view(_squad_state(targets, slots, 200), 0, o[1], {**o[2], "price": 120, "card": {**o[2]["card"], "most_used_grade": 10}})
    assert (view["raise_to"], view["from"], view["to"], view["usage_rate"], view["ovr_change"]) == ("DM:p2:S:10", "p1 S 8강", "p2 S 10강", "50.0% → 30.0%", "+12")


def test_raise_to_swaps_only_the_chosen_slot(toolbox, monkeypatch):  # noqa: F811
    """include로 다시 짜면 같은 역할의 다른 카드가 밀려났다 (첼시 10억: 에시앙 대신 리스 제임스가 빠져 돈이 그대로 남음)."""
    from fco_meta.chatbot import tools
    from fco_meta.market.roles import ROLES

    conn, eok = toolbox.conn, 100_000_000
    conn.execute("DELETE FROM card_price")
    for (sp,) in conn.execute("SELECT DISTINCT sp_id FROM usage_stats").fetchall():
        conn.executemany("INSERT INTO card_price (spid, grade, price, fetched_at) VALUES (?, ?, ?, 'x')", [(sp, g, g * eok) for g in range(1, 14)])
    monkeypatch.setattr(tools, "spend_shares", lambda conn, total, mode: dict.fromkeys(ROLES, 0.1))

    def pick(self, sq, chosen, knobs):
        """아직 안 쓴 후보가 있는 첫 자리를 그 후보로."""
        used = {c["entry"]["pid"] for c in chosen}
        i = next(i for i, (_, options) in enumerate(sq.slot_options) if any(o["entry"]["pid"] not in used for o in options))
        return [(i, [next(o for o in sq.slot_options[i][1] if o["entry"]["pid"] not in used)])]

    monkeypatch.setattr(Toolbox, "_raise_options", pick)
    args = {"team_color": "아스널", "formation": "4-2-3-1", "max_total_price": "200억"}
    first = run(Toolbox(conn), "recommend_squad", args)
    ((option,),) = first["budget"]["raise_options"]["slots"]
    r = run(Toolbox(conn), "recommend_squad", {**args, "raise_to": [option["raise_to"]]})
    before, after = ([s["pid"] for s in x["lineup"]] for x in (first, r))
    assert sum(a != b for a, b in zip(before, after)) == 1 and r["budget"]["within_budget"]
    assert r["raised"]["cards"] == [option] and "raise_options" not in r["budget"]  # 남은 돈을 이어서 써도 고른 카드 그대로, 다시 고르게 하지 않는다
    other = run(Toolbox(conn), "recommend_squad", {**args, "raise_to": ["DM:없는 선수:S:9"]})
    assert other["raised"]["cards"] == [] and [s["pid"] for s in other["lineup"]] == before
    assert "raised" not in first


def test_st_and_cam_cards_need_a_grade_near_the_slot_share(toolbox):  # noqa: F811
    """목표 92억인 톱에 펠레 WG(10강 29억, 11강 180억)를 골라 29억에서 멈추던 문제."""
    prices = {1: {8: 10, 9: 20, 10: 29, 11: 180}, 2: {8: 10, 9: 40, 10: 90, 11: 400}, 3: {8: 20, 9: 50, 10: 110, 11: 500}}
    toolbox._price = lambda sp, g: {"grade": g, "price_bp": prices[sp][g]} if g in prices[sp] else None
    gap, near, near2 = (_squad_option(i, p) for i, p in prices.items())

    def first(role, options, knobs=None, n=1):
        state = _squad_state({role: 92}, [(role, options)] * n, 500)
        return [o["entry"]["pid"] for o in toolbox._share_options(state, knobs or {})[0][0][1]]

    assert first("ST", [gap, near]) == first("CF", [gap, near]) == first("CAM", [gap, near]) == [2]
    assert first("CB", [gap, near]) == [1, 2]  # 싼 자리는 남은 돈으로 다음 강화를 살 수 있어 거르지 않는다
    assert first("ST", [gap, near], {"invest": {"ST"}}) == [1, 2]  # 투자할 자리는 비싸도 된다
    assert first("ST", [{**gap, "owned": True, "price": 0}, near]) == [1, 2]  # 가진 카드는 그대로
    assert first("ST", [{**gap, "tags": {"include:p1"}}, near]) == [1, 2]  # 넣어 달라는 선수: 거르면 랭커가 안 쓴 다른 시즌 카드가 들어간다
    cheap = _squad_option(4, {8: 1})
    prices[4] = {8: 1, 11: 5}
    assert first("ST", [gap, near, cheap], n=2) == [1, 2]  # 두 자리를 채울 만큼 없으면 예전 조건(너무 싼 카드만 빼기)으로
    assert first("ST", [gap, near, near2, cheap], n=2) == [2, 3]


def test_invest_reports_changes_from_the_first_squad(toolbox):  # noqa: F811
    """첫 자리를 고정하고 나머지를 다시 짜면 뺀 선수가 옆자리로 오고, 거기서 또 빠져 '드로그바 두 장을 뺐다'고 적히던 문제."""
    prices = {1: {8: 50}, 2: {8: 10}, 3: {8: 70}, 4: {8: 60}}
    toolbox._price = lambda sp, g: {"grade": g, "price_bp": prices[sp][g], "price": str(prices[sp][g])} if g in prices[sp] else None
    options = [{**_squad_option(i, p, usage), "score": usage} for (i, p), usage in zip(prices.items(), (0.5, 0.4, 0.3, 0.2))]
    for o in options:
        o["entry"]["rankers"] = 10
        o["card"]["price_at_most_used_grade"] = toolbox._price(o["card"]["sp_id"], 8)
    sq = _squad_state({}, [("ST", options)] * 2, 200)
    _, chosen, note = toolbox._invest(sq, options[:2], {"invest": {"ST"}})
    assert [c["entry"]["pid"] for c in chosen] == [3, 4]
    assert [c.split(" S ")[0] for c in note["changed"]] == ["ST p1 50 BP → p3", "ST p2 10 BP → p4"]


def test_include_can_fix_a_players_grade(toolbox):  # noqa: F811
    toolbox.conn.executemany(
        "INSERT INTO card_price (spid, grade, price, fetched_at) VALUES (101000011, ?, ?, '2026-09-28T12:00:00+00:00')",
        [(6, 1_200_000_000), (7, 1_900_000_000), (8, 3_900_000_000)],
    )
    toolbox.conn.commit()
    args = {"team_color": "아스널", "slots": "DM,DM", "max_total_price_bp": "30억"}
    assert run(toolbox, "recommend_squad", args)["lineup"][1]["card"]["most_used_grade"] == 7  # 남은 돈으로 7강까지 올린다
    r = run(toolbox, "recommend_squad", {**args, "include": "볼란치L:6강"})  # "볼란치L 6카": 그 강화 그대로 (올리지도 내리지도 않음)
    mine = next(s for s in r["lineup"] if s["player"] == "볼란치L")
    assert mine["card"]["most_used_grade"] == 6 and r["include"] == {"볼란치L": "볼란치L"}
    usual = next(s for s in run(toolbox, "recommend_squad", {"team_color": "아스널", "slots": "DM,DM"})["lineup"] if s["player"] == "볼란치L")["card"]
    assert "ranker_grade" not in usual and mine["card"]["ranker_grade"] == usual["most_used_grade"] != 6  # 넣은 강화를 랭커들이 가장 많이 쓴 강화로 읽지 않게


def test_include_a_player_rankers_did_not_use_there(toolbox):  # noqa: F811
    # "호날두를 톱에": 랭커가 그 자리에 쓴 기록이 없어도 그 선수의 카드(시세가 있는 것)로 넣고, 기록이 없다고 알린다
    toolbox.conn.execute("INSERT INTO card (spid, pid, season_id, name, salary, ovr, updated_at) VALUES (300000077, 77, 300, '새선수', 20, 90, 'x')")
    toolbox.conn.execute("INSERT INTO card_price (spid, grade, price, fetched_at) VALUES (300000077, 8, 50000000, '2026-09-28T12:00:00+00:00')")
    toolbox.conn.execute("INSERT INTO card_detail (spid, grade, positions, traits, summary, stats, clubs, fetched_at, nation)"
                         " VALUES (300000077, 1, '{}', '[]', '{}', '{}', '[{\"club\": \"아스널\"}]', 'x', '잉글랜드')")  # 아스널 경력 카드
    toolbox.conn.commit()
    r = run(toolbox, "recommend_squad", {"team_color": "아스널", "slots": "DM", "include": "새선수:DM", "max_total_price_bp": "10억"})
    assert [s["player"] for s in r["lineup"]] == ["새선수"] and r["include"] == {"새선수": "새선수"}
    assert r["include_without_ranker_data"]["players"] == ["새선수 S300"]
    r = run(toolbox, "recommend_squad", {"team_color": "아스널", "slots": "DM", "include": "볼란치L", "max_total_price_bp": "10억"})
    assert "include_without_ranker_data" not in r  # 랭커가 쓴 카드가 맞으면 그 카드
    assert "와일드 태클러" in __import__("fco_meta.chatbot.tools", fromlist=["x"]).NEW_TRAITS  # 블랑 26FSL의 신규특성이 표에서 빠졌다

    args = {"team_color": "아스널", "slots": ["DM"], "include": [{"player": "새선수", "role": "DM"}]}
    candidates = run(toolbox, "squad_candidates", args)
    assert any(row["player"] == "새선수" for row in candidates["candidates"]["DM"])
    toolbox.conn.execute("INSERT INTO meta_spid VALUES (300000077, '새선수')")
    excluded = run(toolbox, "recommend_squad", {**args, "exclude": ["새선수"]})
    assert excluded["include"]["새선수"] is None and all(row["player"] != "새선수" for row in excluded["lineup"])


def _add_card(tb, spid, pid, name, positions, club):
    tb.conn.execute("INSERT INTO card (spid, pid, season_id, name, salary, ovr, updated_at) VALUES (?, ?, 300, ?, 20, 90, 'x')", (spid, pid, name))
    tb.conn.execute("INSERT INTO card_price (spid, grade, price, fetched_at) VALUES (?, 8, 50000000, '2026-09-28T12:00:00+00:00')", (spid,))
    tb.conn.execute("INSERT INTO card_detail (spid, grade, positions, traits, summary, stats, clubs, fetched_at, nation)"
                    " VALUES (?, 1, ?, '[]', '{}', '{}', ?, 'x', '잉글랜드')", (spid, positions, f'[{{"club": "{club}"}}]'))
    tb.conn.commit()


def test_include_without_a_role_goes_to_the_cards_main_position(toolbox):  # noqa: F811
    # 랭커가 어느 자리에도 안 쓴 선수: 자리를 안 줘도 카드의 주 포지션(CAM) 자리에 넣고 알린다
    _add_card(toolbox, 300000077, 77, "새선수", '{"CAM": 107, "LW": 100}', "아스널")
    r = run(toolbox, "recommend_squad", {"team_color": "아스널", "formation": "4231", "include": [{"player": "새선수"}]})
    assert r["include"] == {"새선수": "새선수"}
    assert next(s["role"] for s in r["lineup"] if s["player"] == "새선수") == "CAM"
    assert r["include_placed_by_card"]["새선수"].startswith("CAM에 넣음") and r["include_without_ranker_data"]["players"] == ["새선수 S300"]
    # 그 팀컬러 카드가 없으면 실제 이유를 적는다
    _add_card(toolbox, 300000078, 78, "타팀선수", '{"CAM": 107}', "첼시")
    r = run(toolbox, "recommend_squad", {"team_color": "아스널", "formation": "4231", "include": [{"player": "타팀선수"}]})
    assert r["include"] == {"타팀선수": None} and "그 선수의 아스널 카드가 없음" in r["note"]


def test_an_include_name_that_fits_several_players_is_an_error_unless_the_team_color_narrows_it(toolbox):  # noqa: F811
    _add_card(toolbox, 300000081, 81, "쌍둥이가", '{"CAM": 100}', "아스널")
    _add_card(toolbox, 300000082, 82, "쌍둥이나", '{"CAM": 100}', "첼시")
    content, is_error = toolbox.run("recommend_squad", {"formation": "4231", "include": [{"player": "쌍둥이"}]})
    assert is_error and "여러 선수" in content and "쌍둥이가" in content and "쌍둥이나" in content
    r = run(toolbox, "recommend_squad", {"team_color": "아스널", "formation": "4231", "include": [{"player": "쌍둥이"}]})  # 아스널 카드는 한 명
    assert r["include"] == {"쌍둥이가": "쌍둥이가"} and r["include_resolved"]["쌍둥이"] == "쌍둥이가"  # 랭커 기록 없어도 아스널 소속은 한 명
    _add_card(toolbox, 300000083, 83, "쌍둥이", '{"CAM": 100}', "아스널")  # 정확히 같은 이름이 있으면 그 선수
    assert not toolbox.run("recommend_squad", {"formation": "4231", "include": [{"player": "쌍둥이"}]})[1]


def test_an_include_name_on_several_players_goes_by_who_this_scope_rankers_used(toolbox):  # noqa: F811
    # 같은 아스널 선수 둘(실바가·실바나): 둘 다 쓰임 → 오류, 둘 다 안 쓰임 → 오류, 하나만 쓰임 → 그 선수로 (다른 선수 카드는 안 낌)
    _add_card(toolbox, 300000091, 91, "실바가", '{"CAM": 100}', "아스널")
    _add_card(toolbox, 300000092, 92, "실바나", '{"CAM": 100}', "아스널")
    tc = toolbox._scope("아스널")[0]
    as_of = toolbox.conn.execute("SELECT MAX(data_as_of) FROM usage_sample WHERE team_color_id = ?", (tc,)).fetchone()[0]

    def use(spid, pid):
        toolbox.conn.execute(
            "INSERT INTO usage_stats VALUES (?, '1vs1', ?, ?, 0, 'CAM', ?, ?, 300, 1, 3, 0.3, NULL, NULL, 8, '{}', NULL, NULL, 'x')",
            (as_of, tc, ALL_FORMATIONS, spid, pid),
        )

    args = {"team_color": "아스널", "formation": "4231", "include": [{"player": "실바"}]}
    content, is_error = toolbox.run("recommend_squad", args)
    assert is_error and "여러 선수" in content  # 둘 다 안 쓰임
    use(300000091, 91)
    r = run(toolbox, "recommend_squad", args)  # 하나만 쓰임
    assert r["include"] == {"실바가": "실바가"} and r["include_resolved"]["실바"] == "실바가"
    assert not any(s["player"] == "실바나" for s in r["lineup"])
    use(300000092, 92)
    content, is_error = toolbox.run("recommend_squad", args)
    assert is_error and "실바가" in content and "실바나" in content  # 둘 다 비슷하게 쓰임
    toolbox.conn.execute("UPDATE usage_stats SET ranker_count = 5 WHERE pid = 91")  # 한쪽이 압도적(5배 이상) → 그 선수
    r = run(toolbox, "recommend_squad", args)
    assert r["include_resolved"]["실바"] == "실바가"


def test_over_the_cap_with_owned_cards_comes_with_fixes():
    from fco_meta.chatbot.tools import Toolbox

    def opt(pid, name, salary, usage, owned=False):
        return {"entry": {"pid": pid, "name": name, "usage_rate": usage, "rankers": 10}, "salary": salary, "price": 0 if owned else 1,
                "card": {"season": "TK (Top Korea)", "rankers": 10, "price_at_most_used_grade": {"price": "1억"}}, **({"owned": True} if owned else {})}  # fmt: skip

    park, hong, ki = opt(1, "박지성", 31, 0.14), opt(2, "홍명보", 32, 0.3, True), opt(3, "기성용", 31, 0.2, True)
    kim, ko = opt(4, "김정우", 30, 0.25), opt(5, "고승범", 28, 0.24)
    slots = [("LM", [park]), ("DM", [hong, kim, ko]), ("DM", [ki, kim, ko])]
    fixes = Toolbox._owned_fixes(slots, [park, hong, ki], {"salary": 93})  # 31+32+31 = 94, 한도 93
    assert [(f["from"], f["to"], f["total_salary_after"]) for f in fixes] == [
        ("홍명보 TK (급여 32)", "김정우 TK (급여 30)", 92), ("기성용 TK (급여 31)", "김정우 TK (급여 30)", 93), ("홍명보 TK (급여 32)", "고승범 TK (급여 28)", 90),
    ]  # 사용률 높은 카드로 바꾸는 안부터, 넣고 싶은 박지성은 그대로
    assert Toolbox._owned_fixes(slots, [park, hong, ki], {"salary": 80}) == []  # 한 자리로는 안 맞으면 없음


def test_included_players_get_a_slot_of_their_own():
    # 넣을 선수는 한 자리를 그 선수 카드로 고정한다: 한 번에 한 자리씩 바꾸는 탐색이 비싼 다른 자리를 싸게 바꾸는 대신 그 선수를 빼지 않게
    from fco_meta.chatbot.tools import _pin_includes

    def opt(pid, usage, tags=()):
        return {"entry": {"pid": pid, "usage_rate": usage, "rankers": 1}, "card": {"rankers": 1}, "tags": set(tags), "salary": 0, "price": 0}

    ron, ron_lm, other, other2 = opt(1, 0.1, ["include:호나우두"]), opt(1, 0.3, ["include:호나우두"]), opt(2, 0.5), opt(3, 0.4)
    st = [ron, other, other2]
    slots = [("ST", st), ("ST", st), ("LM", [ron_lm, other])]
    out = _pin_includes(slots, ["호나우두", "없는선수"])
    assert out == [("ST", [other, other2]), ("ST", [other, other2]), ("LM", [ron_lm])]  # 가장 잘 쓰이는 자리 하나만, 다른 자리에서는 빠진다
    out = _pin_includes([("ST", st), ("ST", st)], ["호나우두"])
    assert out == [("ST", [ron]), ("ST", [other, other2])]  # 같은 역할의 두 자리 중 앞 자리 (먼저 고르는 자리가 가져가 이 자리가 비지 않게)


def test_prefer_moves_to_the_formations_role_and_shows_the_stat(toolbox):  # noqa: F811
    # "RW:크로스"인데 그 포메이션에 RW가 없으면 조용히 버리지 않는다: 없는 자리는 note로, 반영한 자리는 그 능력치 값을 함께
    r = run(toolbox, "recommend_squad", {"team_color": "아스널", "slots": "DM", "prefer": "ST:키,DM:키"})
    assert "prefer의 ST는 이 포메이션에 없는 자리" in r["note"] and "키" in r["lineup"][0]["preferred_stat"]
    from fco_meta.chatbot.tools import PREFER_FAMILIES

    assert ("RW", "RM", "RAM") in PREFER_FAMILIES  # 4-2-2-2의 윙은 RM, 4-2-3-1은 RAM


def _canvas_tools(toolbox, price, total, *, others=(), sp_id=1):
    """Squad maker canvas with one LDM worth `price` in a squad worth `total`; `others` = pids already starting elsewhere."""
    import threading

    from fco_meta.web.app import _LockedTools, _SquadMakerTools

    slots = [{"index": 0, "slot": "LDM", "code": 11, "player": {"name": "나갈선수", "pid": 77, "sp_id": sp_id, "price_bp": price}}, {"index": 1, "slot": "ST", "code": 25}]
    slots += [{"index": 2, "slot": "CAM", "code": 18, "player": {"name": "x", "pid": p, "sp_id": p, "price_bp": 1}} for p in others]
    return _SquadMakerTools(_LockedTools(toolbox, threading.Lock()), {"slots": slots, "totals": {"starter_price_bp": total}})


def test_replacing_a_canvas_card_stays_in_the_squads_price_range(toolbox):  # noqa: F811
    """금액을 말하지 않은 교체가 사용률만 보고 200억 자리에 10억, 20억 팀에 수백억 카드를 권하던 문제."""
    eok = 100_000_000
    # 아스널 DM 카드: 볼란치L 9억(2명), 볼란치R S250 3억(1명), 볼란치R S300 5,000만(1명)
    def ask(tools, **args):
        out, failed = tools.run("recommend_players", {"team_color": "아스널", "roles": ["DM"], "replace_slot": "LDM", **args})
        assert not failed, out
        r = json.loads(out)
        return [(p["name"], p["season"]) for p in r["players"]], r

    L, R250, R300 = ("볼란치L", "ICON"), ("볼란치R", "S250"), ("볼란치R", "S300")
    names, r = ask(_canvas_tools(toolbox, 4 * eok, 20 * eok))
    assert names == [R250] and r["price_range"]["range"] == "2억 8,000만 ~ 7억"  # 4억의 70% ~ 4억 + 20억의 15%
    rich = _canvas_tools(toolbox, 4 * eok, 40 * eok)
    assert ask(rich)[0] == [R250, L]  # 더 쓰이는 9억 카드도 범위 안이지만 총액이 덜 늘어나는 카드가 먼저
    assert ask(rich, price_change="upgrade")[0] == [L]  # 업그레이드는 지금 카드보다 싸지 않고 한도까지
    assert set(ask(rich, price_change="cheaper")[0]) == {R250, R300}
    assert ask(rich, max_price="5000만")[0] == [R300]  # 사용자가 말한 금액이 먼저
    assert ask(_canvas_tools(toolbox, 4 * eok, 40 * eok, others=[9]))[0] == [L]  # 이미 선발인 선수(pid 9 = 볼란치R)는 뺀다

    names, r = ask(_canvas_tools(toolbox, 200 * eok, 1000 * eok))
    assert next(iter(r)) == "price_range" and "order" not in r["price_range"]
    assert names[0] == L and "가장 가까운" in r["price_range"]["note"]  # 범위에 없으면 가까운 가격부터, 그렇다고 알린다
    toolbox.conn.execute("INSERT INTO card_price (spid, grade, price, fetched_at) VALUES (300000009, 8, 15000000000, 'x')")
    names, r = ask(_canvas_tools(toolbox, 200 * eok, 1000 * eok))
    card = r["players"][0]["cards"][0]
    assert names == [R300] and (card["most_used_grade"], card["ranker_grade"]) == (8, 5)  # 강화를 올려 금액대에 맞춘다

    out, _ = rich.run("recommend_players", {"team_color": "아스널", "roles": ["DM"], "replace_slot": "ST"})
    assert "price_range" not in json.loads(out) and json.loads(out)["players"][0]["name"] == "볼란치L"  # 빈 자리는 기준 카드가 없어 전과 같다


def test_replacing_a_wide_card_uses_the_same_side_like_the_squad_does(toolbox):  # noqa: F811
    """RM 자리 교체: 랭커들이 RAM으로 쓴 선수(pid 17)도 후보. 교체가 아닌 RM 추천은 RM 기록만."""
    tools = _canvas_tools(toolbox, 100_000_000, 2_000_000_000)
    tools.state["slots"][0].update(slot="RM", code=12)
    ask = lambda **args: json.loads(tools.run("recommend_players", {"team_color": "아스널", "roles": ["RM"], **args})[0])  # noqa: E731
    pids = lambda r: {c["sp_id"] % 1_000_000 for p in r["players"] for c in p["cards"]}  # noqa: E731
    toolbox.conn.executemany("INSERT INTO card_price (spid, grade, price, fetched_at) VALUES (?, 5, 100000000, 'x')", [(101000012,), (101000017,)])
    swap, plain = ask(replace_slot="RM"), ask()
    assert pids(swap) == {12, 17} and "합친 값" in swap["definitions"]["usage_rate"] and swap["role"] == "RM"
    assert pids(plain) == {12} and "합친 값" not in plain["definitions"]["usage_rate"]


def _name_twins(conn):
    """이름이 겹치는 카드들: (선수, 시즌, 자리별 OVR, 8강 시세)."""
    conn.execute("INSERT OR REPLACE INTO meta_season (season_id, class_name) VALUES (110, 'ICON TM(제한) (ICON The Moment Bound)')")
    eok = 100_000_000
    for sp, name, code, pos, ovr, price in (
        (845000001, "에미 마르티네스", "CH", "GK", 119, eok), (845000002, "L. 마르티네스", "CH", "CB", 117, 9 * eok),
        (845000003, "폴 스콜스", "CH", "CM", 125, eok), (845000004, "애슐리 콜", "CH", "LB", 118, eok), (845000005, "조 콜", "CH", "RW", 121, eok),
        (845000006, "조브 벨링엄", "CH", "CM", 120, eok), (845000007, "주드 벨링엄", "CH", "CM", 119, eok),
        (845000008, "퍼디난드", "CH", "CB", 116, 10 * eok), (845000009, "비디치", "CH", "CB", 116, 3 * eok), (845000010, "톱", "CH", "ST", 120, 100 * eok),
        (100000011, "지단", "ICONTM", "CAM", 124, eok), (110000011, "지단", "ICONTM_B", "CAM", 126, eok),
    ):
        conn.execute("INSERT INTO card (spid, pid, name, season_id, season_code, main_position, ovr, salary, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 20, 'x')",
                     (sp, sp % 1_000_000, name, sp // 1_000_000, code, pos, ovr))
        conn.execute("INSERT INTO card_price (spid, grade, price, fetched_at) VALUES (?, 8, ?, 'x')", (sp, price))
        conn.execute("INSERT INTO card_detail (spid, grade, positions, height, weight, body_type, skill_moves, left_foot, right_foot, reputation, traits,"
                     " summary, stats, clubs, fetched_at) VALUES (?, 1, ?, 180, 75, 'x', 3, 5, 5, 'x', '[]', '{}', '{}', '[]', 'x')", (sp, json.dumps({pos: ovr})))


def _live_canvas(toolbox, **starters):
    """Squad maker tools on a real 4-2-3-1 canvas, starters given as LCB=("퍼디난드", "CH")."""
    import threading

    from fco_meta.web.app import _LockedTools, _SquadMakerTools
    from fco_meta.web.squad_maker import normalize_squad_state

    tools = _SquadMakerTools(_LockedTools(toolbox, threading.Lock()), normalize_squad_state(toolbox.conn, {"formation": "4-2-3-1", "mode": "official"}))
    for slot, (name, season) in starters.items():
        out, failed = tools.run("edit_squad_maker", {"action": "set_player", "slot": slot, "player_name": name, "season": season, "grade": 8})
        assert not failed, out
    return tools


def test_ambiguous_names_put_the_right_player_on_the_canvas(toolbox):  # noqa: F811
    """센터백으로 L. 마르티네스를 추천하고 모델이 "마르티네스"라고만 부르자 골키퍼 에미 마르티네스가 들어가던 문제."""
    _name_twins(toolbox.conn)
    tools = _live_canvas(toolbox)

    def put(slot, name, season="CH", **kw):
        args = {"action": "set_player", "slot": slot, "player_name": name, "season": season}
        if kw.get("batch"):
            args = {"action": "batch", "changes": [{k: v for k, v in args.items() if k != "action"}]}
        out, failed = tools.run("edit_squad_maker", args)
        return out if failed else next(s["player"]["name"] for s in tools.state["slots"] if s["slot"] == slot)

    assert put("LCB", "마르티네스") == put("LCB", "마르티네스", batch=True) == "L. 마르티네스"
    assert put("GK", "마르티네스") == "에미 마르티네스"
    assert put("LB", "콜") == "애슐리 콜" and put("RAM", "콜") == "조 콜"  # 이름의 한 단어가 먼저, 그다음 그 자리의 OVR
    assert put("LCB", "에미 마르티네스") == "에미 마르티네스"  # 이름을 다 말하면 자리가 안 맞아도 그 선수
    assert put("LDM", "벨링엄") == "조브 벨링엄"
    tools.offered = {845000007}
    assert put("LDM", "벨링엄") == "주드 벨링엄"  # 방금 추천한 카드가 먼저
    assert put("CAM", "지단", "ICONTM") == "지단"
    for season in ("ICON TM(제한)", "ICONTM 제한", "ICONTM_B"):
        assert "후보로만" in put("CAM", "지단", season)


def test_recommended_cards_are_remembered_for_the_next_edit(toolbox):  # noqa: F811
    tools = _canvas_tools(toolbox, 400_000_000, 4_000_000_000)
    out, _ = tools.run("recommend_players", {"team_color": "아스널", "roles": ["DM"], "replace_slot": "LDM"})
    assert tools.offered == {c["sp_id"] for p in json.loads(out)["players"] for c in p["cards"]} != set()


def test_edit_result_tells_the_model_about_a_big_price_change(toolbox):  # noqa: F811
    """23억 키퍼를 3억 카드로 바꾸고도 값이 크게 떨어졌다는 말이 없던 문제."""
    _name_twins(toolbox.conn)

    def swap(slot, name, **edit):
        tools = _live_canvas(toolbox, LCB=("퍼디난드", "CH"), RCB=("비디치", "CH"), ST=("톱", "CH"))  # 총액 113억
        out, failed = tools.run("edit_squad_maker", {"action": "set_player", "slot": slot, "player_name": name, "season": "CH", "grade": 8, **edit})
        assert not failed, out
        return json.loads(out).get("price_note")

    assert swap("LCB", "L. 마르티네스") is None  # 10억 → 9억
    note = swap("LCB", "주드 벨링엄")
    assert "LCB 10억 → 1억" in note and "꼭 쓰고" in note
    assert swap("CAM", "조 콜") is None  # 빈 자리에 넣기
    assert swap("LCB", "", action="swap_slots", slot_a="LCB", slot_b="ST") is None  # 있던 카드끼리 자리만 바꾸기
    assert swap("LCB", "", action="remove_player") is None


def test_partial_squad_does_not_take_starters_from_other_slots(toolbox):  # noqa: F811
    """볼란치 조합을 짜면서 센터백으로 뛰는 선수를 데려가 수비 자리가 비던 문제."""
    def dm(args, **player):
        tools = _canvas_tools(toolbox, 1, 1, others=[9])
        tools.state["slots"][2]["player"]["name"] = "볼란치R"  # CAM에서 뛰는 중
        out, failed = tools.run("recommend_squad", {"team_color": "아스널", "slots": ["DM"], **args})
        assert not failed, out
        return json.loads(out)["lineup"][0]["player"]

    assert run(toolbox, "recommend_squad", {"team_color": "아스널", "slots": ["DM"], "exclude": ["볼란치L"]})["lineup"][0]["player"] == "볼란치R"
    assert dm({"exclude": ["볼란치L"]}) is None and dm({}) == "볼란치L"
    assert dm({"include": [{"player": "볼란치R", "role": "DM"}]}) == "볼란치R"  # 사용자가 넣어 달라고 한 선수는 옮길 수 있다


def test_every_role_has_a_swap_cap():
    from fco_meta.chatbot.tools import SWAP_CAP
    from fco_meta.market.roles import ROLES

    assert SWAP_CAP.keys() == ROLES.keys()


def test_diagnose_team_suggests_only_cards_in_the_teams_price_range(toolbox):  # noqa: F811
    for spid, pid, code, name, grade, price in ((300000009, 9, "S300", "볼란치R", 5, 50_000_000), (250000099, 99, "S250", "비싼톱", 8, 10_000_000_000)):
        toolbox.conn.execute(
            "INSERT INTO card (spid, pid, season_id, season_code, name, main_position, ovr, salary, rating, rating_count, updated_at)"
            " VALUES (?, ?, ?, ?, ?, 'CDM', 110, 24, 4.5, 10, 'x')", (spid, pid, spid // 1_000_000, code, name))  # fmt: skip
        toolbox.conn.execute("INSERT OR REPLACE INTO card_price (spid, grade, price, fetched_at) VALUES (?, ?, ?, 'y')", (spid, grade, price))
    low = {"role": "DM", "player": "볼란치R", "season": "S300", "grade": 5}
    more = lambda picks: [c["player"] for c in run(toolbox, "diagnose_team", {"picks": picks, "team_color": "아스널"})["slots"][0]["used_more"]]  # noqa: E731
    assert more([low]) == []  # 5,000만짜리 팀에 9억 카드는 권하지 않는다
    assert more([low, {"role": "ST", "player": "비싼톱", "season": "S250", "grade": 8}]) == ["볼란치L"]  # 100억 팀이면 권한다


def test_diagnose_team_lists_swaps_that_free_salary(toolbox):  # noqa: F811
    picks = [{"role": "ST", "player": "공격수A", "season": "ICON"}, {"role": "DM", "player": "볼란치L", "season": "ICON"}]
    r = run(toolbox, "diagnose_team", {"picks": picks, "team_color": "아스널", "free_salary": 1})
    slots = {s["role"]: s for s in r["slots"]}
    for s in r["salary_savers"]:
        assert s["saves"] >= 1 and s["salary"] == slots[s["role"]]["rankers_card"]["salary"] - s["saves"]
    assert "salary_savers" not in run(toolbox, "diagnose_team", {"picks": picks, "team_color": "아스널"})



def test_player_detail_keeps_scope_definitions_in_model_view(toolbox, monkeypatch):
    monkeypatch.setattr("fco_meta.chatbot.player_search.season_cards", lambda *_: [])
    from fco_meta.chatbot.tools import for_model

    result = run(toolbox, "get_player_detail", {"name": "볼란치R", "team_color": "아스널"})
    visible = for_model("get_player_detail", result)
    assert visible["players"][0]["scope"] == for_model("scope", result["players"][0]["scope"])
    assert {"season_card", "players_scope", "usage_scope"} <= visible["definitions"].keys()
    missing = run(toolbox, "get_player_detail", {"name": "없는선수xyz", "season": "없는시즌"})
    assert "usage_scope" in missing["definitions"] and not missing["usage"]


def test_diagnose_team_reuses_role_candidates_without_duplicate_cards(toolbox, monkeypatch):  # noqa: F811
    from collections import Counter

    sq = toolbox._squad_setup("아스널", None, False, None, None, "DM,DM", None, None)
    options = sq.slot_options[0][1]
    options.extend(list(options))  # 같은 카드 후보가 여러 경로로 들어와도 순위는 한 번만 센다.
    fits, calls = sq.fits, Counter()

    def counted(sp_id):
        calls[sp_id] += 1
        return fits(sp_id)

    sq.fits = counted
    monkeypatch.setattr(toolbox, "_squad_setup", lambda *args, **kwargs: sq)
    pick = {"role": "DM", "player": "볼란치L", "season": "ICON"}
    single = toolbox.diagnose_team([pick], team_color="아스널")
    assert single["slots"][0]["usage_rank"] == 1
    expected_calls = calls.copy()
    calls.clear()
    double = toolbox.diagnose_team([pick, pick], team_color="아스널")
    assert double["slots"] == single["slots"] * 2
    assert calls == expected_calls and all(n == 1 for n in calls.values())


def test_owned_grade_keeps_market_price_but_costs_nothing(toolbox):  # noqa: F811
    result = run(toolbox, "recommend_squad", {"team_color": "아스널", "slots": "DM,DM", "owned": "볼란치L:ICON:5"})
    owned = next(p for p in result["lineup"] if p["player"] == "볼란치L")
    assert owned["card"]["most_used_grade"] == 5
    assert owned["card"]["price_at_most_used_grade"]["price_bp"] == 900_000_000
    assert result["total_price_bp"] == 300_000_000  # 보유 카드의 시세는 남기되 구매 비용에는 나머지 카드만.


def test_structured_args_match_the_old_text_forms(toolbox):  # noqa: F811
    same = [({"slots": ["DM", "DM"], "exclude": ["볼란치R"]}, {"slots": "DM,DM", "exclude": "볼란치R"}),
            ({"slots": ["DM"], "trait_rules": [{"roles": ["DM"], "traits": ["아무"]}]}, {"slots": "DM", "traits": "DM:아무"})]
    for new, old in same:
        a, b = (run(toolbox, "recommend_squad", {"team_color": "아스널", **x}) for x in (new, old))
        assert a == b


def test_conflicting_ranking_preferences_are_rejected_after_role_mapping(toolbox):  # noqa: F811
    args = {"team_color": "아스널", "slots": ["RAM"],
            "prefer": [{"role": "RW", "stat": "속력"}], "save": ["RAM"]}
    content, is_error = toolbox.run("recommend_squad", args)
    assert is_error and "RAM" in json.loads(content)["error"]


def test_check_squad_validates_the_same_hard_rules(toolbox):  # noqa: F811
    toolbox.conn.execute("INSERT INTO card (spid, pid, season_id, name, salary, updated_at) VALUES (101000011, 11, 101, '볼란치L', 15, 'x')")
    toolbox.conn.execute("UPDATE card_detail SET traits = '[]' WHERE spid = 101000011")
    args = {"team_color": "아스널", "slots": ["DM"], "max_total_price": "20억",
            "picks": [{"role": "DM", "player": "볼란치L", "season": "ICON", "grade": 5}]}
    assert run(toolbox, "check_squad", {**args, "prefer": [{"role": "DM", "stat": "키"}]})["ok"]
    for condition in (
        {"exclude": ["볼란치L"]},
        {"min_grade": 6},
        {"min_salary": [{"role": "DM", "min_salary": 16}]},
        {"min_total_salary": 16},
        {"min_weak_foot": [{"role": "DM", "min_weak_foot": 5}]},
        {"trait_rules": [{"roles": ["DM"], "traits": ["아무"]}]},
        {"include": [{"player": "볼란치L", "seasons": ["S250"]}]},
        {"include": [{"player": "볼란치L", "grades": [6]}]},
    ):
        result = run(toolbox, "check_squad", {**args, **condition})
        assert not result["ok"] and result["problems"], condition
    fixed = {"owned": [{"player": "볼란치L", "season": "ICON", "grade": 6}]}
    result = run(toolbox, "check_squad", {**args, **fixed, "picks": [{**args["picks"][0], "owned": True}]})
    assert not result["ok"] and any("강화와 다름" in problem for problem in result["problems"])


def test_check_squad_enforces_moved_side_rule_on_owned_card(toolbox):  # noqa: F811
    ram_p = next(s for s in run(toolbox, "recommend_squad", {"team_color": "아스널", "formation": "4231"})["lineup"] if s["role"] == "RAM")
    sp = 250_000_000 + ram_p["pid"]
    toolbox.conn.execute("INSERT OR IGNORE INTO card (spid, pid, season_id, name, salary, updated_at) VALUES (?, ?, 250, ?, 15, 'x')", (sp, ram_p["pid"], ram_p["player"]))
    toolbox.conn.execute(
        "INSERT OR REPLACE INTO card_detail (spid, grade, positions, traits, summary, stats, clubs, fetched_at, left_foot, right_foot)"
        " VALUES (?, 1, '{}', '[]', '{}', '{}', '[]', 'x', 4, 5)", (sp,),
    )
    toolbox.conn.commit()
    r = run(toolbox, "check_squad", {
        "team_color": "아스널", "slots": ["RAM"],
        "min_weak_foot": [{"role": "RW", "min_weak_foot": 5}],
        "picks": [{"role": "RAM", "player": ram_p["player"], "season": "S250", "grade": 5, "owned": True}],
    })
    assert not r["ok"] and r["problems"]


def test_include_accepts_long_season_name_and_card_season_code(toolbox):  # noqa: F811
    # 도구 결과의 긴 표기('ICON (…)')와 캔버스의 카드 코드(EVO_CU처럼 시즌 이름과 다른 코드)를 그대로 넘겨도 그 시즌으로 넣는다
    toolbox.conn.execute("INSERT INTO card (spid, pid, season_id, name, season_code, salary, updated_at) VALUES (101000011, 11, 101, '볼란치L', 'ICON_X', 15, 'x')")
    toolbox.conn.execute("UPDATE card_detail SET traits = '[]' WHERE spid = 101000011")
    long_name = toolbox.conn.execute("SELECT class_name FROM meta_season WHERE season_id = 101").fetchone()[0]
    args = {"team_color": "아스널", "slots": ["DM"], "max_total_price": "20억",
            "picks": [{"role": "DM", "player": "볼란치L", "season": "ICON", "grade": 5}]}
    for season in (long_name, "ICON_X"):
        assert run(toolbox, "check_squad", {**args, "include": [{"player": "볼란치L", "seasons": [season]}]})["ok"], season


def test_player_detail_lists_all_collected_seasons_with_trait_coverage(toolbox):  # noqa: F811
    from fco_meta.chatbot.tools import for_model

    toolbox.conn.executemany(
        "INSERT INTO card (spid, pid, season_id, name, season_code, salary, updated_at) VALUES (?, 9, ?, '볼란치R', ?, ?, 'x')",
        [(250000009, 250, "S250", 20), (300000009, 300, "S300", 10), (101000009, 101, "ICON", 25), (999000009, 999, "NEW", None)],
    )
    toolbox.conn.execute("UPDATE card_detail SET traits = ? WHERE spid = 250000009", (json.dumps(["라인 브레이커"]),))
    raw = run(toolbox, "get_player_detail", {"player": "볼란치R", "team_color": "아스널"})
    player = for_model("get_player_detail", raw)["players"][0]
    cards = {c["season"]: c for c in player["season_cards"]}
    assert set(cards) == {"S250", "S300", "ICON", "NEW"}
    assert cards["S250"] == {"season": "S250", "salary": 20, "new_traits": ["라인 브레이커"]}
    assert cards["NEW"] == {"season": "NEW", "salary": None, "new_traits": None}
    assert {"ICON", "NEW"}.isdisjoint(c["season"] for c in player["card_profiles"])


def test_recommend_players_public_arguments_match_existing_calls(toolbox):  # noqa: F811
    new = {"roles": ["DM"], "limit": 2, "sort_by": "price", "max_price": "5억"}
    old = {"role": "DM", "top_n": 2, "sort": "price", "max_price_bp": 500_000_000}
    assert run(toolbox, "recommend_players", new) == run(toolbox, "recommend_players", old)
    assert run(toolbox, "query_squads", {"group_by": "player", "roles": ["DM", "GK"]}) == run(
        toolbox, "query_squads", {"group_by": "player", "role": "DM,GK"})


def test_owned_player_rankers_did_not_use_there_and_no_season_lets_the_cap_pick_the_season(toolbox):  # noqa: F811
    # 가진 선수(시즌 말 안 함)를 랭커가 안 쓴 자리에 role 지정 include로: 시세 없는 카드도 후보, 급여 상한에 맞는 시즌을 고른다
    for spid, season, salary in ((300000077, 300, 30), (250000077, 250, 20)):
        toolbox.conn.execute("INSERT INTO card (spid, pid, season_id, name, salary, ovr, updated_at) VALUES (?, 77, ?, '새선수', ?, 90, 'x')", (spid, season, salary))
        toolbox.conn.execute("INSERT INTO card_detail (spid, grade, positions, traits, summary, stats, clubs, fetched_at, nation)"
                             " VALUES (?, 1, '{}', '[]', '{}', '{}', '[{\"club\": \"아스널\"}]', 'x', '잉글랜드')", (spid,))
    toolbox.conn.commit()
    args = {"team_color": "아스널", "slots": "DM", "include": [{"player": "새선수", "role": "DM"}], "owned": [{"player": "새선수", "grade": 8}]}
    r = run(toolbox, "recommend_squad", {**args, "max_total_salary": 25})
    assert [s["player"] for s in r["lineup"]] == ["새선수"] and r["lineup"][0]["card"]["salary"] == 20 and r["lineup"][0]["owned"]
    assert r["include"] == {"새선수": "새선수"} and r["total_price_bp"] == 0
    assert r["owned_season_assumed"]["players"] == ["새선수"]
    r = run(toolbox, "recommend_squad", {**args, "owned": [{"player": "새선수", "season": "S300", "grade": 8}], "max_total_salary": 40})
    assert r["lineup"][0]["card"]["salary"] == 30 and "owned_season_assumed" not in r


def test_includes_competing_for_the_same_role_all_get_a_slot(toolbox):  # noqa: F811
    # 볼란치 둘을 넣어 달라는데 DM이 한 자리뿐: 한 명은 남는 CAM 자리에 들어가고 include_used_elsewhere로 알린다
    for spid, pid, name in ((250000009, 9, "볼란치R"), (101000018, 18, "볼란치L")):
        toolbox.conn.execute("INSERT INTO card (spid, pid, season_id, name, salary, ovr, updated_at) VALUES (?, ?, ?, ?, 20, 90, 'x')", (spid, pid, spid // 1000000, name))
    toolbox.conn.commit()
    r = run(toolbox, "recommend_squad", {"team_color": "아스널", "slots": "DM,CAM", "include": [{"player": "볼란치R"}, {"player": "볼란치L"}],
                                           "owned": [{"player": "볼란치R", "grade": 5}, {"player": "볼란치L", "grade": 5}]})
    assert all(r["include"].values()) and sorted(s["player"] for s in r["lineup"]) == ["볼란치L", "볼란치R"]
    assert sorted(s["role"] for s in r["lineup"]) == ["CAM", "DM"] and "problems" not in r
    assert len(r["include_used_elsewhere"]) == 2  # note 하나 + 밀려난 선수 하나


def test_evidence_skips_player_detail_entries_without_rankers(toolbox):  # noqa: F811
    # 랭커 기록이 없는 선수는 카드 정보만(scope 없음) — 출처 줄을 만들다 KeyError로 답 전체가 실패했다
    no_usage = {"name": "K. 마치다", "roles": [], "season_cards": [{"season": "PTG", "salary": 26}]}
    used = {"name": "T. 와타나베", "scope": {"team_color": "일본(국가)", "formation": "4-2-2-1-1", "sample_size": 1, "data_as_of": "2026-11-21T06:00:00+09:00"}}
    assert toolbox.evidence("get_player_detail", {"players": [no_usage]}) is None
    line = toolbox.evidence("get_player_detail", {"players": [no_usage, used]})
    assert line.startswith("T. 와타나베 — 일본(국가) 4-2-2-1-1 랭커 1명") and "마치다" not in line


def test_model_gets_top_matchups_and_one_line_for_the_rest():
    # 포메이션 상대 전적: 모델에게는 경기 많은 상대 MAX_MATCHUP_OPPONENTS개 + 나머지 합계 (화면용 원본은 그대로)
    from fco_meta.chatbot.tools import MAX_MATCHUP_OPPONENTS, for_model

    ops = [{"opponent": f"F{i}", "games": 100 - i, "wins": 1, "draws": 0, "losses": 0, "win_rate": 0.5} for i in range(MAX_MATCHUP_OPPONENTS + 5)]
    raw = {"formation": "4-2-3-1", "matchups": {"games": 999, "opponents": ops}}
    m = for_model("get_formation_overview", raw)["matchups"]
    assert len(m["opponents"]) == MAX_MATCHUP_OPPONENTS and m["opponents"][0]["opponent"] == "F0"
    assert m["other_opponents"] == {"formations": 5, "games": sum(o["games"] for o in ops[MAX_MATCHUP_OPPONENTS:])}
    assert len(raw["matchups"]["opponents"]) == MAX_MATCHUP_OPPONENTS + 5  # 원본은 건드리지 않는다


def test_player_detail_drops_mid_word_matches_when_a_whole_word_matches(toolbox):  # noqa: F811
    # '라이스'가 '브라이스 삼바'에도 걸렸다: 이름의 한 단어와 정확히 맞는 선수가 있으면 단어 중간에만 걸린 선수는 뺀다
    row = toolbox.conn.execute("SELECT * FROM usage_stats WHERE formation != '*' LIMIT 1").fetchone()
    cols = list(row.keys())
    for sp_id, pid, name in ((999000777, 777, "데클런 테스트"), (999000778, 778, "브테스트 삼바")):
        fake = {**{k: row[k] for k in cols}, "sp_id": sp_id, "pid": pid}
        toolbox.conn.execute(f"INSERT INTO usage_stats ({','.join(cols)}) VALUES ({','.join('?' * len(cols))})", [fake[k] for k in cols])
        toolbox.conn.execute("INSERT INTO meta_spid (sp_id, name) VALUES (?, ?)", (sp_id, name))
    toolbox.conn.commit()
    assert json.loads(toolbox.run("get_player_detail", {"player": "테스트"})[0])["matched_names"] == ["데클런 테스트"]
    assert json.loads(toolbox.run("get_player_detail", {"player": "브테스트"})[0])["matched_names"] == ["브테스트 삼바"]  # 그 이름으로 찾으면 나온다


@pytest.mark.parametrize(("code", "label", "sid", "name"), [
    ("WG", "WG 단일 팀", 861, "Warriors of Glory"),
    ("26UP", "26UP팀", 878, "26 Undroppable Player"),
    ("WS", "WS단일", 848, "Winning Streak"),
])
def test_season_team_lookup_and_starting_eleven(code, label, sid, name):
    from fco_meta.web.team import _team_colors

    tb = Toolbox(sqlite3.connect(":memory:"))
    tb.conn.execute("INSERT INTO meta_season (season_id, class_name) VALUES (?, ?)", (sid, f"{code} ({name})"))
    tc = tb._team_color(label)
    assert tc.name == name and tb._special_need(name) == 8
    for n in (7, 8, 11):
        xi = [{"sp_id": (sid if i < n else 100) * 1_000_000 + i,
               "season": code if i < n else "other", "season_key": name if i < n else "other"} for i in range(11)]
        assert sum(tb._team_color_cards(tc)(p["sp_id"]) for p in xi) == n
        colors = _team_colors(tb.conn, tb.catalog, tb.team_color_info, xi)
        assert (f"{name} 단일팀 {n}명" in colors) == (n >= 8)


def test_a_season_name_is_never_swapped_for_a_similar_one():
    """"26KB 단일"이 26UP으로 짜지던 문제: 시즌 약칭이 정확히 맞으면 그 시즌만 (시즌 팀컬러가 확인되지 않은 시즌이면 그렇다고)."""
    tb = Toolbox(sqlite3.connect(":memory:"))
    tb.conn.executemany("INSERT INTO meta_season (season_id, class_name) VALUES (?, ?)", list(enumerate((
        "26KB (26 K-League Best)", "26FSL (26 FCO Superchampions League)", "TK (Team Korea)", "ICON TM (ICON The Moment)", "ICON (ICON)",
        "DR (Derby Rivals)", "EVO-CU (EVO-Champions of Europe)", "COC (Competitor Of Continents)", "26UP (26 Undroppable Player)", "26 PL (26 Premium Live)", "26 LIVE (26 LIVE)", "EVO-25FSL (EVO-25 FCO Superchampions League)", "LD (Last Dance)", "99NEW (99 New)",
    ))))  # fmt: skip
    for text, name in (("26KB 단일", "26 K LEAGUE BEST"), ("26fsl단일", "26FSL"), ("TK 단일 팀", "TEAM KOREA"), ("ICON", "ICON"), ("ICON TM", "ICON The Moment"),
                       ("DR", "Derby Rivals"), ("EVO-CU", "EVO-Champions of Europe"), ("COC", "Competitors Of Continents"),
                       ("26PL 단일", "26 PL"), ("26LIVE", "26 LIVE"), ("EVO-25FSL", "EVO-25FSL"), ("LD 단일", "LD")):  # fmt: skip
        assert tb._team_color(text).name == name and tb._special_need(name) == 8
    assert not tb._team_color_cards(tb._team_color("ICON"))(3_000_001) and tb._team_color_cards(tb._team_color("ICON"))(4_000_001)
    content, failed = tb.run("recommend_squad", {"team_color": "99NEW 단일"})
    assert failed and "99NEW은(는) 아직 팀컬러 목록에 없는 새 시즌" in json.loads(content)["error"]


def test_eight_cards_of_26fsl_turn_its_team_color_on(tmp_path, fixture_html):
    """랭킹에는 "단일 팀 8명"으로 나오는 26FSL도 다른 시즌 단일처럼 8명 이상이면 발동. 절반도 안 되면 단일이라 하지 않는다."""
    storage, _, _ = setup(tmp_path, fixture_html, top=10)
    tb = Toolbox(storage.conn, min_sample=1)
    ids = [i for (i,) in tb.conn.execute("SELECT DISTINCT sp_id FROM usage_stats")]
    common = max({i // 1_000_000 for i in ids}, key=lambda s: sum(i // 1_000_000 == s for i in ids))
    tb.conn.execute("INSERT OR REPLACE INTO meta_season (season_id, class_name) VALUES (?, '26FSL (26 FCO Superchampions League)')", (common,))
    tb.conn.execute("INSERT OR REPLACE INTO meta_season (season_id, class_name) VALUES (999, 'LH (Loyal Heroes)')")
    r = run(tb, "recommend_squad", {"team_color": "26FSL 단일"})
    rule = r["season_rule"]
    assert r["team_color"] == "26FSL" and rule["players"] >= rule["need"] == 8 and rule["active"] and rule["effect"] == "전체 능력치 +3" and "problems" not in r
    assert f"해당 시즌 {rule['players']}명" in RuleBot(tb).ask("26FSL 단일 짜줘").text
    content, failed = tb.run("recommend_squad", {"team_color": "LH"})
    assert failed and "Loyal Heroes 단일은 짤 수 없음" in json.loads(content)["error"]


def test_each_starter_gets_their_own_best_team_color(toolbox):  # noqa: F811
    """시즌 8명 스쿼드의 나머지 세 명도 같은 클럽·국가·시즌 3명이면 +1 (캔버스와 같은 계산)."""
    toolbox.conn.executemany("INSERT OR REPLACE INTO meta_season (season_id, class_name) VALUES (?, ?)",
                             [(868, "26FSL (26 FCO Superchampions League)"), *((700 + i, f"X{i} (X{i})") for i in range(8, 11))])  # fmt: skip
    ids = [(868 if i < 8 else 700 + i) * 1_000_000 + i for i in range(11)]

    def bonuses(club, nation):
        toolbox.conn.execute("DELETE FROM card_detail")
        toolbox.conn.executemany("INSERT INTO card_detail (spid, clubs, nation, grade, positions, traits, summary, stats, fetched_at)"
                                 " VALUES (?, ?, ?, 1, '{}', '[]', '{}', '{}', '')",
                                 [(sp, json.dumps([{"club": club}] if i > 7 and club else []), nation if i > 7 else None) for i, sp in enumerate(ids)])  # fmt: skip
        lineup = [{"player": f"p{sp}", "card": {"sp_id": sp, "most_used_grade": 1}} for sp in ids]
        toolbox._add_bonuses(lineup, _squad_state([], [], None))
        return [p["bonus"] - 4 for p in lineup]

    assert bonuses(None, None) == [3] * 8 + [0] * 3
    assert bonuses("바이에른 뮌헨", None) == bonuses(None, "브라질") == [3] * 8 + [1] * 3


def test_season_cards_reach_their_maximum_under_the_salary_cap():
    """한 자리씩 바꾸면 막히는 급여 (26FSL 4-2-3-1이 8명 대신 7명): 가장 싼 배치에서 시작해 그 인원을 채운다."""
    from fco_meta.chatbot.tools import _cheapest_with_season, _choose

    def o(pid, usage, salary, *tags):
        return {"entry": {"pid": pid, "name": str(pid), "usage_rate": usage}, "card": {"rankers": 9}, "score": usage, "price": None,
                "salary": salary, "tags": set(tags)}  # fmt: skip

    # 1번 선수는 두 자리 모두 가장 싸지만 한 자리만 앉는다: 싼 순서로 고르면 21, 최소는 1번을 둘째 자리에 앉힌 19
    slots = [("ST", [o(1, 0.9, 9, "season"), o(2, 0.1, 10, "season")]), ("CB", [o(1, 0.5, 9, "season"), o(3, 0.9, 12, "season")]), ("GK", [o(4, 0.9, 5), o(5, 0.1, 3)])]
    cheapest = _cheapest_with_season(slots, {"salary": 22}, 2)
    assert [c["entry"]["pid"] for c in cheapest] == [2, 1, 5]
    assert _cheapest_with_season(slots, {"salary": 22}, 3) is None  # 골키퍼는 그 시즌 카드가 없다
    chosen = _choose(slots, {"salary": 22}, {"season": 2})
    assert sum("season" in c["tags"] for c in chosen) == 2 and sum(c["salary"] for c in chosen) <= 22


def test_query_by_controller(toolbox):  # noqa: F811
    """패드·키보드: 랭커마다 기준 경기의 controller로 거르고(controller) 묶는다(group_by controller). 모르는 랭커는 unknown."""
    squads = toolbox.conn.execute("SELECT rank, match_id, ouid FROM ranker_squad WHERE match_order = 0 ORDER BY rank").fetchall()
    pads = {1: "gamepad", 2: "gamepad", 3: "keyboard"}  # 4위는 모름
    for rank, match_id, ouid in squads:
        toolbox.conn.execute(
            "INSERT INTO match_team (match_id, ouid, controller) VALUES (?, ?, ?)"
            " ON CONFLICT (match_id, ouid) DO UPDATE SET controller = excluded.controller", (match_id, ouid, pads.get(rank)),
        )  # fmt: skip
    toolbox.conn.commit()
    r = run(toolbox, "query_squads", {"group_by": "controller"})
    assert {x["controller"]: x["rankers"] for x in r["rows"]} == {"gamepad": 2, "keyboard": 1, "unknown": 1}
    assert "아는 스쿼드 3개 (75%)" in r["note"]
    r = run(toolbox, "query_squads", {"group_by": "formation", "controller": "패드"})
    assert r["squads"] == 2 and "패드 랭커만" in r["scope"]["description"]
    content, is_error = toolbox.run("query_squads", {"group_by": "controller", "controller": "마우스"})
    assert is_error and "gamepad" in json.loads(content)["error"]


def test_search_players_through_toolbox(toolbox, monkeypatch):
    from fco_meta.chatbot import player_search
    import httpx

    choices = {"teamcolorid": {"밀라노fc": "1025"}, "strPosition": {"fw": "24,25,26"},
               "preferredfoot": {"왼발": "2"}, "strAbility1": {"속력": "sprintspeed"}}
    monkeypatch.setattr(player_search, "_form", lambda day: ({}, choices, {"strPosition": {"24,25,26": "FW"}}))
    sent = {}

    def post(url, *, data, timeout):
        sent.update(data)
        return httpx.Response(200, request=httpx.Request("POST", url), text='<div class="tr empty"></div>')

    monkeypatch.setattr(player_search.httpx, "post", post)
    result = run(toolbox, "search_players", {"team_color": "밀란", "roles": ["FW"], "preferred_foot": "왼발",
                                             "weak_foot": 4, "max_price": "5억",
                                             "abilities": [{"name": "속력", "min": 100}]})
    assert result == {"players": [], "stats_grade": 1, "possibly_truncated": False}
    assert (sent["teamcolorid"], sent["strPosition"], sent["preferredfoot"], sent["n1FootAblity"],
            sent["n8PlayerGrade1Max"]) == ("1025", ",24,25,26,", "2", "4", 500000)
    assert (sent["n1Ability1Min"], sent["n1Ability1Max"]) == (100, 200)
    error, failed = toolbox.run("search_players", {"roles": ["골잡이"]})
    assert failed and "허용값: FW" in error
    choices["strPosition"].update(rw="1", lw="2", rm="3", lm="4", rb="5", lb="6", cdm="7", mf="8,9,10,3,4", df="5,6,11")
    for words, codes in ((["윙어"], ",1,2,3,4,"), (["풀백", "볼란치"], ",5,6,7,"), (["FW", "RAM"], ",24,25,26,1,2,3,4,"),
                         (["미드필더"], ",8,9,10,3,4,"), (["공격수"], ",24,25,26,"), (["수비수"], ",5,6,11,")):
        run(toolbox, "search_players", {"roles": words})
        assert sent["strPosition"] == codes, words


@pytest.mark.parametrize("count,listed", [(40, True), (41, False)])
def test_search_error_lists_every_name_up_to_40(monkeypatch, count, listed):
    """능력치(37개)는 틀리면 이름을 전부 알려 주고, 시즌처럼 긴 목록은 비슷한 후보만 준다."""
    from fco_meta.chatbot import player_search

    names = {str(i): f"능력{i}" for i in range(count)}
    monkeypatch.setattr(player_search, "_form", lambda day: ({}, {"strSkill1": {v: k for k, v in names.items()}}, {"strSkill1": names}))
    with pytest.raises(ValueError) as error:
        player_search.search_players(show_stats=["슛"], bench=True)
    assert ("허용값: " + ", ".join(names.values()) in str(error.value)) is listed

@pytest.mark.parametrize("typed,official", [("EVO EP", "evo_ep"),
                                           ("EVO-EP", "evo_ep"), ("EVO-CU", "evo_cu")])
def test_datacenter_evo_season_spellings(typed, official):
    from fco_meta.chatbot.player_search import _key

    assert _key(typed, "strSeason") == _key(official, "strSeason")


def test_player_name_match_stays_inside_words():
    """'테리'가 공백을 지운 '비셴테리자라쥐'에 걸려 리자라쥐가 나오던 문제: 단어 중간에서 시작해 경계를 넘는 일치는 뺀다."""
    from fco_meta.chatbot.tools import _name_exact, _name_hit

    assert not _name_hit("테리", "비셴테 리자라쥐")
    assert _name_hit("테리", "존 테리") and _name_hit("판페르시", "로빈 판 페르시") and _name_hit("라이스", "브라이스 삼바")
    assert _name_exact("테리", "존 테리") and _name_exact("존테리", "존 테리") and not _name_exact("바페", "킬리안 음바페")


def test_player_detail_flags_names_it_is_not_sure_of(toolbox):  # noqa: F811
    r = run(toolbox, "get_player_detail", {"name": "볼란"})  # 볼란치R·볼란치L 둘 다 이름의 일부
    assert "name_check" in r and "볼란치R" in r["name_check"]
    r = run(toolbox, "get_player_detail", {"name": "볼란치R"})
    assert "name_check" not in r


def test_search_season_catalog_refreshes_on_next_day(monkeypatch):
    import httpx
    from fco_meta.chatbot import player_search

    seasons = ["AA"]

    def get(url, **kwargs):
        options = "".join(f'<input class="season_check" id="season_{s}" data-no="{i}">'
                          for i, s in enumerate(seasons, 101))
        return httpx.Response(200, request=httpx.Request("GET", url), text=f'<form id="form1">{options}</form>')

    monkeypatch.setattr(player_search.httpx, "get", get)
    assert "bb" not in player_search._form(-2)[1]["strSeason"]
    seasons.append("BB")
    assert "bb" not in player_search._form(-2)[1]["strSeason"]
    assert player_search._form(-1)[1]["strSeason"]["bb"] == "102"


def test_slot_aliases_rcb_ls_and_seasons_skip_usage(toolbox):  # noqa: F811
    toolbox.conn.execute(
        "INSERT OR REPLACE INTO card (spid, pid, season_id, season_code, name, main_position, ovr, salary, rating, rating_count, updated_at)"
        " VALUES (250000009, 9, 250, 'S250', '볼란치R', 'CDM', 110, 24, 4.5, 10, '2026-12-01T00:00:00+00:00')"
    )
    toolbox.conn.commit()
    rec_cb = run(toolbox, "recommend_players", {"team_color": "아스널", "role": "RCB"})
    assert rec_cb["role"] == "CB" and rec_cb["players"]

    diag = run(toolbox, "diagnose_team", {
        "team_color": "아스널",
        "picks": [{"role": "RCB", "player": "센터백R", "season": "S250", "grade": 5}],
    })
    assert diag["team_color"] == "아스널" and diag["slots"][0]["role"] == "CB"

    sq = run(toolbox, "recommend_squad", {
        "team_color": "아스널",
        "formation": "4-2-3-1",
        "include": [{"player": "볼란치R", "role": "LDM"}],
    })
    assert sq["team_color"] == "아스널" and sq["lineup"]

    sql_log: list[str] = []
    toolbox.conn.set_trace_callback(sql_log.append)
    try:
        detail = run(toolbox, "get_player_detail", {"name": "볼란치R", "fields": ["seasons"]})
    finally:
        toolbox.conn.set_trace_callback(None)
    assert detail["players"][0]["season_cards"]
    assert not any("usage_stats" in q for q in sql_log)


def test_get_site_guide_tool_and_dynamic_flags(toolbox, monkeypatch):  # noqa: F811
    from fco_meta.chatbot.tools import tools_for

    for opts in (
        {"judge": False},
        {"judge": True},
        {"judge": True, "squad_panel": True},
        {"judge": False, "squad_maker": True},
    ):
        assert "get_site_guide" in {t["name"] for t in tools_for(**opts)}

    monkeypatch.delenv("SCREENSHOT_PUBLIC", raising=False)
    monkeypatch.delenv("SESSIONS_PUBLIC", raising=False)
    monkeypatch.delenv("SUPABASE_URL", raising=False)

    ov = run(toolbox, "get_site_guide", {"topic": "overview"})
    assert ov["overview"]["service"] == "FCLM (fclm.kr)"
    assert "설정" in ov["overview"]["layout"]["sidebar_controls"]
    assert ov["overview"]["tour_command"] == "/help"
    assert len(ov["feature_directory"]) >= 15
    assert ov["data_and_contact"]["contact"]["email"] == "fclmdev@gmail.com"
    assert ov["pricing"]["beta"]["closed_beta_active"] is False

    pr = run(toolbox, "get_site_guide", {"topic": "pricing"})["pricing"]
    assert pr["paid_plan"]["planned_paid_features"][0]["id"] == "squad_screenshot"
    assert "관리자" in pr["paid_plan"]["planned_paid_features"][0]["current_status"]

    ft = run(toolbox, "get_site_guide", {"topic": "features"})["features"]
    ss = next(f for f in ft if f["id"] == "squad_screenshot")
    assert ss["access"] == "admin_only" and "유료" in ss["access_note"]
    sm = next(f for f in ft if f["id"] == "squad_maker")
    assert "로컬 보관함" not in sm["summary"] and all("로컬 보관함" not in line for line in sm["how_to"])

    fq = run(toolbox, "get_site_guide", {"topic": "faq"})
    assert fq["faq"] and any("스크린샷" in item["q"] for item in fq["faq"])

    dt = run(toolbox, "get_site_guide", {"topic": "data"})
    assert "https://open.kakao.com/o/s3axuDWi" == dt["data_and_contact"]["contact"]["kakao_openchat"]

    for q, expected_id in [
        ("스크린샷", "squad_screenshot"),
        ("수수료 계산기는 어디에 있어?", "fee_calculator"),
        ("약점 코칭", "record_search"),
        ("집중훈련 계산기", "training_calculator"),
        ("상점 효율", "shop_efficiency"),
        ("포스터", "squad_maker"),
        ("투어", "site_tour"),
        ("베스트 워스트", "record_search"),
        ("박스스코어", "record_search"),
        ("유저 후기 요약", "player_detail_modal"),
        ("내 구단주명", "my_squad"),
        ("오늘의 메타 커트라인", "meta_briefing"),
        ("보관함 동기화", "squad_maker"),
        ("다중 선택", "squad_maker"),
        ("수묵화", "squad_maker"),
    ]:
        res = run(toolbox, "get_site_guide", {"query": q})
        assert expected_id in [f["id"] for f in res["matched_features"]], q

    monkeypatch.setenv("SCREENSHOT_PUBLIC", "1")
    monkeypatch.setenv("SESSIONS_PUBLIC", "1")
    monkeypatch.setenv("SUPABASE_URL", "https://x.supabase.co")
    ft_pub = run(toolbox, "get_site_guide", {"query": "스크린샷 유료"})
    ss_pub = next(f for f in ft_pub["matched_features"] if f["id"] == "squad_screenshot")
    assert ss_pub["access"] == "public"
    assert ft_pub["pricing"]["beta"]["closed_beta_active"] is True
    sess_pub = run(toolbox, "get_site_guide", {"query": "세션 저장"})
    cs_pub = next(f for f in sess_pub["matched_features"] if f["id"] == "chat_sessions")
    assert cs_pub["access"] == "public"
    monkeypatch.delenv("SESSIONS_PUBLIC", raising=False)
    sess_login = run(toolbox, "get_site_guide", {"query": "세션 저장"})
    cs_login = next(f for f in sess_login["matched_features"] if f["id"] == "chat_sessions")
    assert cs_login["access"] == "login_required" and "로그인" in cs_login["access_note"]
    monkeypatch.delenv("SCREENSHOT_PUBLIC", raising=False)
    ss_login_res = run(toolbox, "get_site_guide", {"query": "스크린샷 유료"})
    ss_login = next(f for f in ss_login_res["matched_features"] if f["id"] == "squad_screenshot")
    assert ss_login["access"] == "login_required" and "로그인" in ss_login["access_note"]
    assert "로그인" in ss_login_res["pricing"]["paid_plan"]["planned_paid_features"][0]["current_status"]
    assert "로그인" in ss_login_res["matched_faq"][0]["a"]
    monkeypatch.delenv("SUPABASE_URL", raising=False)
    sess_priv = run(toolbox, "get_site_guide", {"query": "세션 저장"})
    cs_priv = next(f for f in sess_priv["matched_features"] if f["id"] == "chat_sessions")
    assert cs_priv["access"] == "admin_only" and "유료" in cs_priv["access_note"]



def test_http_only_tools_do_not_touch_the_shared_db_connection(toolbox, monkeypatch):  # noqa: F811
    # 잠금 없이 다른 도구와 동시에 도는 도구가 공유 연결로 캐시 버전을 읽다 'NoneType' object is not subscriptable이 났다
    from fco_meta.chatbot import player_search

    class NoDb:
        total_changes = 0

        def execute(self, *args):
            raise AssertionError("DB touched")

    monkeypatch.setattr(player_search, "search_players", lambda **args: {"players": []})
    monkeypatch.setattr(toolbox, "conn", NoDb())
    out, is_error = toolbox.run("search_players", {"roles": ["ST"]})
    assert not is_error, out


def test_datacenter_season_key_maps_team_of_the_season_names():
    from fco_meta.chatbot import player_search

    # 우리 DB·결과 이미지는 26TOTS, 데이터센터 검색 폼은 26TS
    assert player_search._key("26 TOTS", "strSeason") == player_search._key("26TS", "strSeason")
    assert player_search._key("25-TOTY", "strSeason") == "25ty"


def test_search_players_leaves_bench_only_cards_out_unless_asked(monkeypatch):
    """ICON TM(제한)은 싸고 OVR이 높아 선발 추천에 섞이지만 후보로만 쓸 수 있다."""
    from fco_meta.chatbot import player_search

    seasons = {"icontm": "100", "icontmb": "110", "ln": "273", "100": "100", "110": "110", "273": "273"}
    monkeypatch.setattr(player_search, "_form", lambda day: ({}, {"strSeason": seasons}, {}))
    sent = []

    class Response:
        text = '<div class="tr empty"></div>'

        def raise_for_status(self):
            pass

    monkeypatch.setattr(player_search.httpx, "post", lambda url, data, timeout: sent.append(data.get("strSeason")) or Response())
    for args in ({}, {"bench": True}, {"seasons": ["ICONTM_B"]}):
        player_search.search_players(**args)
    assert sent == [",100,273,", None, ",110,"]


def test_search_players_returns_salary_and_the_asked_stats(monkeypatch):
    """능력치가 결과에 없어 모델이 카드마다 상세를 불러 도구 한도 30번을 채웠다 (센터백 두 명 교체 124~173초)."""
    from fco_meta.chatbot import player_search

    names = {"sprintspeed": "속력", "acceleration": "가속력", "strength": "몸싸움", "stamina": "스태미너", "standingtackle": "태클", "height": "키"}
    codes = {v: k for k, v in names.items()}
    defaults = dict(zip(("strSkill1", "strSkill2", "strSkill3", "strSkill4"), names))
    monkeypatch.setattr(player_search, "_form", lambda day: (defaults, {"strSkill1": codes, "strAbility1": codes}, {"strSkill1": names}))
    sent = []

    class Response:
        def __init__(self, data):
            shown = [data[f"strSkill{i}"] for i in (1, 2, 3, 4)]
            sent.append(shown)
            cells = "".join(f'<div class="td td_ar"><span><span class="skillData_1" data-type="{c}"> {110 + i} </span></span></div>' for i, c in enumerate(shown))
            self.text = ('<div id="area_playerunit_1"><div class="info_top"><div class="season"><img src="/season/25UCL.png"></div><div class="name">코나테</div></div>'
                         f'<div class="td td_ar"><span class="pay">25</span></div>{cells}</div>')

        def raise_for_status(self):
            pass

    monkeypatch.setattr(player_search.httpx, "post", lambda url, data, timeout: Response(data))
    result = player_search.search_players(sort="속력", show_stats=["태클"], min_height=190, bench=True)
    assert result["players"][0]["salary"] == 25 and result["stats_grade"] == 1
    assert result["players"][0]["stats"] == {"속력": 110, "태클": 111, "키": 112, "가속력": 113}
    player_search.search_players(abilities=[{"name": "태클", "min": 100}], bench=True)
    player_search.search_players(bench=True)
    assert sent[1:] == [["standingtackle", "sprintspeed", "acceleration", "strength"], ["sprintspeed", "acceleration", "strength", "stamina"]]


def test_search_players_maps_canvas_roles_to_datacenter_positions(monkeypatch):
    from fco_meta.chatbot import player_search

    positions = {"cdm": "9,10,11", "cam": "17,18,19", "rw": "23", "lw": "27", "rm": "12", "lm": "16"}
    monkeypatch.setattr(player_search, "_form", lambda day: ({}, {"strPosition": positions}, {}))
    sent = []

    class Response:
        text = ""

        def raise_for_status(self):
            pass

    monkeypatch.setattr(player_search.httpx, "post", lambda url, data, timeout: sent.append(data["strPosition"]) or Response())
    for roles in (["DM"], ["LDM", "RDM"], ["CDM"], ["RAM", "LAM"]):
        player_search._search_html({"roles": roles})
    assert sent == [",9,10,11,"] * 3 + [",23,27,12,16,"]  # 원볼·투볼 모두 CDM 묶음, RAM·LAM은 CAM이 아니라 윙


def _two_striker_gap(toolbox, monkeypatch):
    """아스널 랭커들이 가장 많이 쓴 4-2-2-2는 톱이 둘 필요한데 톱으로 쓴 선수는 한 명뿐 (일본 4-2-2-2에 미나미노를 넣던 상황)."""
    tc = toolbox._scope("아스널")[0]
    as_of = toolbox.conn.execute("SELECT MAX(data_as_of) FROM usage_sample WHERE team_color_id = ?", (tc,)).fetchone()[0]
    toolbox.conn.execute("INSERT INTO usage_sample VALUES (?, '1vs1', ?, '4-2-2-2', 0, 10, 10, 'x')", (as_of, tc))
    toolbox.min_sample = 50  # 운영처럼: 표본이 적은 포메이션은 팀컬러 전체 기록으로 고른다
    toolbox.conn.execute("UPDATE usage_sample SET combo_rankers = 20, squads = 20 WHERE formation = '*'")
    toolbox.conn.execute("DELETE FROM usage_stats WHERE role = 'ST' AND pid IN (24, 26)")
    toolbox.conn.executemany("INSERT OR IGNORE INTO meta_spid VALUES (?, ?)",
                             toolbox.conn.execute("SELECT DISTINCT sp_id, 'p' || sp_id FROM usage_stats").fetchall())  # fmt: skip
    real = toolbox._role_slots
    layout = {"GK": 1, "CB": 2, "RB": 1, "LB": 1, "DM": 2, "RAM": 1, "LAM": 1, "ST": 2}
    monkeypatch.setattr(toolbox, "_role_slots", lambda fm: (layout, 100) if fm == "4-2-2-2" else real(fm))


def test_empty_slots_offer_formations_that_fill_all_eleven(toolbox, monkeypatch):  # noqa: F811
    _two_striker_gap(toolbox, monkeypatch)
    r = run(toolbox, "recommend_squad", {"team_color": "아스널", "formation": "4-2-2-2"})
    assert r["formation"] == "4-2-2-2" and [s["role"] for s in r["lineup"] if s["player"] is None] == ["ST"]
    assert r["unfilled"]["slots"] == ["ST"] and [f["formation"] for f in r["unfilled"]["formations_that_fill"]] == ["4-2-3-1"]

    r = run(toolbox, "recommend_squad", {"team_color": "아스널"})  # 포메이션을 말하지 않았으면 묻지 않고 채워지는 포메이션
    assert (r["formation"], r["formation_source"]) == ("4-2-3-1", "filled") and "4-2-2-2" in r["formation_note"]
    assert "unfilled" not in r and all(s["player"] for s in r["lineup"])

    toolbox.conn.execute("DELETE FROM usage_stats WHERE role = 'ST'")  # 어느 포메이션도 안 채워지면 비워 둔다
    r = run(toolbox, "recommend_squad", {"team_color": "아스널"})
    assert r["formation"] == "4-2-2-2" and r["unfilled"]["formations_that_fill"] == [] and "formation_note" not in r


def test_squad_maker_keeps_the_canvas_formation_unless_told(toolbox, monkeypatch):  # noqa: F811
    """포메이션을 말하지 않았는데 캔버스(4-4-2) 대신 팀컬러의 최다 포메이션으로 짜던 문제."""
    ask = {"team_color": "아스널", "apply_to_canvas": False}
    formation = lambda **args: json.loads(tools.run("recommend_squad", {**ask, **args})[0]).get("formation")  # noqa: E731
    tools = _live_canvas(toolbox)
    most_used = run(toolbox, "recommend_squad", {"team_color": "아스널"})["formation"]
    other = next(f for f in ("4-4-2", "4-2-3-1") if f != most_used)
    tools.state["formation"] = other
    assert formation() == other and formation(formation=most_used) == most_used
    tools.state["formation"] = "2-2-6"  # 손으로 옮겨 만든, 랭커 기록이 없는 배치면 전처럼 최다 포메이션
    assert formation() == most_used


def test_an_empty_canvas_asks_when_rankers_rarely_play_its_formation(toolbox, monkeypatch):  # noqa: F811
    """빈 캔버스 + 포메이션을 말하지 않음: 캔버스가 팀컬러 랭커의 4위 안이 아니면 묻고, 안이면 짠다. 선수가 있으면 캔버스 그대로."""
    from types import SimpleNamespace

    from fco_meta.web import app as web_app
    from fco_meta.web.app import _names_formation, _SquadMakerTools

    toolbox.conn.executemany("INSERT OR IGNORE INTO meta_spid VALUES (?, ?)",
                             toolbox.conn.execute("SELECT DISTINCT sp_id, 'p' || sp_id FROM usage_stats").fetchall())  # fmt: skip
    top = run(toolbox, "recommend_squad", {"team_color": "아스널"})["formation"]
    other = next(f for f in ("4-4-2", "4-2-3-1") if f != top)

    def build(canvas, message="아스널 짜줘", turns=(), starters=(), **args):
        base = _live_canvas(toolbox)
        base.state["formation"] = canvas
        session = SimpleNamespace(sm_turns=list(turns), turn_lineup=None, turn_squad=None)
        tools = _SquadMakerTools(base, base.state, session=session, message=message)
        for slot in starters:
            tools.state["slots"][slot]["player"] = {"name": "x", "pid": 1, "sp_id": 1}
        out = json.loads(tools.run("recommend_squad", {"team_color": "아스널", "apply_to_canvas": True, **args})[0])
        return out.get("terminal_reply"), [c["label"].split()[0] for t in tools.turn_choices for c in t["choices"]], len(tools.turn_updates), out["formation"]

    built = (None, [], 1)
    assert build(top) == (*built, top) and build(other) == (*built, other)  # 랭커 3명·1명: 1위와 2위
    pending = {"user": f"{other.replace('-', '')}로 짜고 싶어", "assistant": "어느 팀으로 할까요?", "applied": False}
    monkeypatch.setattr(web_app, "COMMON_FORMATIONS", 1)
    for args in ({}, {"formation": other}):  # 모델이 말하지 않은 캔버스 포메이션을 직접 넘겨도 묻는다
        reply, labels, applied, _ = build(other, **args)
        assert f"가장 많이 쓰는 건 {top}" in reply and [x.rstrip("으로") for x in labels] == [top, other] and applied == 0
    assert build(top) == (*built, top)
    assert build(other, starters=[3]) == (*built, other)
    assert build(other, message=f"{other}로 짜기", formation=other) == (*built, other)  # 선택 카드의 답: 다시 묻지 않는다
    assert build(other, turns=[pending]) == (*built, other)
    assert build(other, turns=[{**pending, "applied": True}])[2] == 0  # 이미 올린 스쿼드의 포메이션은 끝난 조건

    # 아무도 안 쓰는 포메이션 (감독모드의 4-2-2-2): 선수가 있어도 짤 수 없으니 쓰는 포메이션 중에서 고르게, 조회면 가장 많이 쓰는 것으로
    monkeypatch.setattr(web_app, "COMMON_FORMATIONS", 4)
    for starters in ((), [3]):
        reply, labels, applied, _ = build("4-2-2-2", starters=starters)
        assert "랭커 기록이 없어서 짤 수 없어요" in reply and [x.rstrip("으로") for x in labels] == [top, other] and applied == 0
    assert build("4-2-2-2", apply_to_canvas=False) == (None, [], 0, top)
    assert _names_formation("4 2 2 2로") and not _names_formation("433억으로 2026년 팀")


def test_a_small_sample_is_always_told(toolbox):  # noqa: F811
    from fco_meta.chatbot.llm import _sample_note

    r = run(toolbox, "recommend_squad", {"team_color": "아스널"})
    note = r["small_sample"]
    assert f"랭커 {r['sample_size']}명뿐" in note
    assert _sample_note("이렇게 짰어요.", [r, {"ok": True}]) == f"\n\n{note}"  # 모델이 빠뜨리면 붙인다
    assert _sample_note("표본이 4명뿐이에요.", [r]) == "" == _sample_note("짰어요.", [r, {"lineup": [1]}])  # 이미 말했거나 마지막 스쿼드는 표본이 충분
    toolbox.conn.execute("UPDATE usage_sample SET combo_rankers = 30, squads = 30")
    assert "small_sample" not in run(toolbox, "recommend_squad", {"team_color": "아스널"})


def test_a_slot_stays_empty_only_when_no_arrangement_fills_it():
    def o(pid, usage):
        return {"entry": {"pid": pid, "name": str(pid), "usage_rate": usage}, "card": {"rankers": 9}, "score": usage,
                "price": 10, "salary": 10, "tags": set()}  # fmt: skip

    # 앞자리(CB)가 1번을 먼저 가져가면 RB가 빈다 (강원 FC 4-1-4-1) → 1번을 RB로 옮기고 CB는 2번
    slots = [("CB", [o(1, .9), o(2, .1)]), ("RB", [o(1, .5)])]
    assert [c["entry"]["pid"] for c in _choose(slots, {})] == [2, 1]
    assert [c and c["entry"]["pid"] for c in _choose([("CB", [o(1, .9)]), ("RB", [o(1, .5)])], {})] == [1, None]
    # 많이 쓴 카드만으로는 한 자리가 비면, 예산을 넘더라도 랭커가 쓴 카드로 채우고 넘었다고 알린다
    rare = {**o(2, .1), "card": {"rankers": 1}}
    chosen, loose = _choose_floored([("DM", options := [o(1, .9), rare]), ("DM", options)], {"price": 5}, {})
    assert loose and [c["entry"]["pid"] for c in chosen] == [1, 2]
    # 다른 자리(CM)가 어차피 비어도 채울 수 있는 자리는 채운다 (레알 베티스 3-4-3의 LW)
    chosen, _ = _choose_floored([("LM", options), ("LW", options), ("CM", [])], {}, {})
    assert [c and c["entry"]["pid"] for c in chosen] == [1, 2, None]


def test_squad_maker_asks_instead_of_filling_slots_rankers_never_filled(toolbox, monkeypatch):  # noqa: F811
    _two_striker_gap(toolbox, monkeypatch)
    _name_twins(toolbox.conn)
    ask = {"team_color": "아스널", "formation": "4-2-2-2", "apply_to_canvas": True}
    fill = {"action": "batch", "changes": [{"slot": "ST", "player_name": "조 콜", "season": "CH"}]}

    tools = _live_canvas(toolbox)
    out = json.loads(tools.run("recommend_squad", ask)[0])
    assert "4-2-2-2 포메이션은 ST 자리에 랭커가 쓴 카드가 없어서" in out["terminal_reply"] and "표본이 20명뿐" in out["terminal_reply"]
    assert [c["label"] for c in tools.turn_choices[0]["choices"]] == ["4-2-3-1로 짜기", "4-2-2-2 그대로 빈자리도 채우기"]
    assert not tools.turn_updates and tools.state["formation"] == "4-2-3-1"  # 캔버스는 그대로
    out, failed = tools.run("edit_squad_maker", fill)
    assert failed and "임의로 선수를 넣을 수 없음" in out

    tools = _live_canvas(toolbox)  # 조회만 해도 같은 질문에서 손으로 채우지 못한다. 채워지는 스쿼드로 다시 짜면 풀린다
    assert "terminal_reply" not in json.loads(tools.run("recommend_squad", {**ask, "apply_to_canvas": False})[0]) and tools.gap_slots == ["ST"]
    assert tools.run("edit_squad_maker", fill)[1]
    tools.run("recommend_squad", {**ask, "formation": "4-2-3-1"})
    assert tools.gap_slots == [] and tools.turn_updates and not tools.turn_choices

    tools = _live_canvas(toolbox)  # 사용자가 그대로 쓰겠다고 했을 때만 빈자리를 둔 채 올리고, 채울 수 있다
    out = json.loads(tools.run("recommend_squad", {**ask, "keep_gaps": True})[0])
    empty = [s["slot"] for s in tools.state["slots"] if not s["player"]]
    assert "terminal_reply" not in out and tools.state["formation"] == "4-2-2-2" and len(empty) == 1 and not tools.turn_choices
    assert "빈자리 ST" in tools.turn_updates[0]["summary"][0]
    out, failed = tools.run("edit_squad_maker", {"action": "set_player", "slot": empty[0], "player_name": "조 콜", "season": "CH"})
    assert not failed, out

    toolbox.conn.execute("DELETE FROM usage_stats WHERE role = 'ST'")  # 채워지는 포메이션이 없으면 비운 채 올리고, 채우지는 못한다
    tools = _live_canvas(toolbox)
    assert "terminal_reply" not in json.loads(tools.run("recommend_squad", ask)[0])
    assert sum(not s["player"] for s in tools.state["slots"]) == 2 and tools.run("edit_squad_maker", fill)[1]


def test_wide_slots_use_players_rankers_recorded_on_the_same_side(toolbox, monkeypatch):  # noqa: F811
    """일본 4-2-2-2: 랭커들의 측면이 RAM·LAM으로 기록돼 있는데 RM·LM 자리를 빈자리라고 답하던 문제."""
    _two_striker_gap(toolbox, monkeypatch)
    layout = {"GK": 1, "CB": 2, "RB": 1, "LB": 1, "DM": 2, "RM": 1, "LM": 1, "CAM": 1, "ST": 1}
    monkeypatch.setattr(toolbox, "_role_slots", lambda fm: (layout, 100))
    args = {"team_color": "아스널", "formation": "4-2-2-2"}
    wide = lambda r: {s["role"]: s["pid"] for s in r["lineup"] if s["role"] in ("RM", "LM")}  # noqa: E731
    toolbox.conn.execute("UPDATE usage_stats SET ranker_count = 1 WHERE role IN ('RM', 'LM')")
    r = run(toolbox, "recommend_squad", args)  # RM·LM 기록이 있어도 같은 쪽에서 더 많이 쓰인 RAM·LAM 선수가 먼저
    assert wide(r) == {"RM": 17, "LM": 19} and "합친 값" in r["definitions"]["usage_rate"]

    toolbox.conn.execute("DELETE FROM usage_stats WHERE role IN ('RM', 'LM')")
    r = run(toolbox, "recommend_squad", args)
    assert wide(r) == {"RM": 17, "LM": 19} and "unfilled" not in r
    picks = [{"role": s["role"], "player": s["player"], "season": s["season"]} for s in r["lineup"]]
    assert run(toolbox, "check_squad", {**args, "picks": picks})["ok"]  # 검사도 같은 후보로
