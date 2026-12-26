import sqlite3
from datetime import datetime

from fco_meta.config import KST
from fco_meta.official import collect, lookup, source_url

NOW = datetime(2026, 12, 5, 1, tzinfo=KST)
EVENTS = """<div class="list_wrap"><div class="tbody">
<div class="tr"><a href="https://events.fconline.nexon.com/261126/s/RTTF?utm_source=pc">
  <span class="tit">로드 투 더 파이널</span><span class="date">2026-11-26 ~ 2026-12-24</span><span class="state">진행</span></a></div>
<div class="tr"><a href="https://evil.example.com/x"><span class="tit">외부</span></a></div>
</div></div><div class="pagination"><a onclick="Article.ArticleList(this,1,'#d','','','0','1','/news/events');">1</a></div>"""
RTTF = """<html><head><meta name="description" content="12월 24일 08:59 종료. 점검 후 시작">
<script type="application/ld+json">{"description": "상자 1단계: 공식경기 3승 보상 수령은 12월 31일까지"}</script></head></html>"""
NOTICE = """<div class="list_wrap"><div class="tbody"><div class="tr"><a href="/news/notice/view?n4ArticleSN=1">
<span class="tit">점검 안내</span><span class="date">12.03(목)</span></a></div></div></div>"""
NOTICE_VIEW = """<div class="view_header"><span class="date">2026.12.03</span></div><div class="content_body">
<p>점검 시간: 오전 6시 ~ 10시</p><table><tr><th>항목</th><th>내용</th></tr><tr><td>크로스</td><td>정확도 조정</td></tr></table></div>"""
PAGES = {
    "https://fconline.nexon.com/news/events/list": EVENTS,
    "https://events.fconline.nexon.com/261126/s/RTTF": RTTF,
    "https://fconline.nexon.com/news/notice/list": NOTICE,
    "https://fconline.nexon.com/news/notice/view?n4articlesn=1": NOTICE_VIEW,
}


def get(url):
    if url not in PAGES:
        raise ValueError(f"no page {url}")  # update board: collection of one board fails, the others go on
    return PAGES[url]


def test_collect_then_lookup_returns_compact_sourced_items(monkeypatch):
    class Clock(datetime):  # active_only compares with today: pin it, or the test expires with the event
        @classmethod
        def now(cls, tz=None):
            return NOW

    monkeypatch.setattr("fco_meta.official.datetime", Clock)
    conn = sqlite3.connect(":memory:")
    collect(conn, get, NOW)
    collect(conn, get, NOW)  # same day: no duplicate rows, no refetch needed

    events = lookup(conn, "이벤트", active_only=True)
    assert events["total"] == 1  # foreign host dropped, utm stripped
    item = events["items"][0]
    assert item["url"] == "https://events.fconline.nexon.com/261126/s/RTTF"
    assert item["period"] == "2026-11-26 ~ 2026-12-24" and "excerpt" not in item

    found = lookup(conn, "이벤트", "수령")["items"][0]
    assert "12월 31일" in found["excerpt"]  # structured-data rules kept, not only the visible list
    assert "08:59" in lookup(conn, "이벤트", "08:59")["items"][0]["excerpt"]

    notice = lookup(conn, "공지", "크로스")["items"][0]
    assert "항목: 크로스 | 내용: 정확도 조정" in notice["excerpt"]  # table rows keep their headers
    assert notice["period"] == "2026.12.03"
    assert lookup(conn, "패치")["items"] == []
    assert lookup(conn, "공지", "없는말")["total"] == 0


def test_lookup_before_collection_says_so():
    assert lookup(sqlite3.connect(":memory:"), "공지")["note"] == "공식 자료 미수집"


def test_coach_traits_compact_and_scoped():
    from fco_meta.official import coach_traits
    calls = []
    rows = [{"rank": 1, "ratio": 0.4916, "count": 412, "id": "52", "name": "라인 브레이커"}]

    def get(path, data):
        calls.append((path, data))
        out = {"TraitList_5": [], "TraitList_8": rows, "TraitList_11": rows, "updatedate": "2026-12-05T10:00:00+09:00"}
        if path.endswith("ForPlayer"):
            return {**out, "PlayerInfo": {"body": "보통"}}
        return {**out, "GroupList": [{"ratio": 0.324, "ids": [{"name": "A"}, {"name": "B"}]}], "SingleList": rows}

    card = coach_traits("st", 866200104, get)
    assert calls[-1] == ("CoachHelperRecommendCoachListForPlayer", {"n8SpId": 866200104, "n4PositionNo": 25})
    assert card["trait_8"] == ["라인 브레이커 49% (412건)"] and "coach_combos" not in card
    assert "전체 이용자" in card["scope"]
    pos = coach_traits("GK", get=get)
    assert calls[-1][1] == {"n4PositionNo": 0} and pos["coach_combos"] == ["A + B 32%"]
    import pytest
    with pytest.raises(ValueError):
        coach_traits("윙어", get=get)


def test_inven_reviews_drop_ads_links_and_one_liners():
    from fco_meta.chatbot.player_search import inven_reviews

    def item(text, date):
        return f"<item><column><comment>{text}</comment></column><column><postdate>{date}</postdate></column></item>"
    xml = "<resultdata>" + "".join([
        item("wg즐라탄12카 팝니다 https://open.kakao.com/o/x", "2026-11-27"),
        item("어떰?", "2026-11-26"),
        item("이거 진짜 500억 이상 갈까요?", "2026-11-25"),
        item("9카 후기 &gt; 빠따 좋고 아크로 잘 터짐", "2026-09-29"),
        item("spt,uc 둘다 10카 써보고 느낀점 체감은 uc가 압살", "2026-11-19"),
    ]) + "</resultdata>"
    out = inven_reviews(877041236, xml=xml)
    assert out["source"] == "https://fifaonline4.inven.co.kr/dataninfo/player/?code=877041236"
    assert [r["text"] for r in out["reviews"]] == ["spt,uc 둘다 10카 써보고 느낀점 체감은 uc가 압살", "9카 후기 > 빠따 좋고 아크로 잘 터짐"]



def test_notice_identity_survives_pagination():
    path = "/news/notice/view?n4ArticleSN=6390"
    assert source_url(path + "&n4PageNo=2&emSearchType=Title") == source_url(path)


def test_coach_traits_detail_icons():
    from fco_meta.official import coach_traits_detail

    def fake_get(path, data):
        assert path == "CoachHelperRecommendCoachListForPlayer"
        assert data == {"n8SpId": 877001625, "n4PositionNo": 10}
        return {
            "PlayerInfo": {"body": "보통"},
            "updatedate": "2026-12-27T10:00:00+09:00",
            "TraitList_8": [
                {"id": "52", "name": "라인 브레이커", "ratio": 0.45, "count": 120, "desc": "라인 침투"},
                {"id": "5", "name": "예리한 감아차기", "ratio": 0.25, "count": 60, "desc": "감아차기"},
                {"id": "10", "name": "강철몸", "ratio": 0.12, "count": 30},
                {"id": "11", "name": "스피드 드리블러", "ratio": 0.035, "count": 10},
                {"id": "12", "name": "화려한 개인기", "ratio": 0.10, "count": 25},
                {"id": "13", "name": "제외될 특성", "ratio": 0.034, "count": 8},
            ],
            "TraitList_11": [
                {"id": "42", "name": "빠른 템포 공격", "ratio": 0.34, "count": 88},
                {"id": "0", "name": "근거리 슛 향상", "ratio": 0.15, "count": 40},
                {"id": "1", "name": "3퍼센트 특성", "ratio": 0.034, "count": 5},
                {"id": "2", "name": "2퍼센트 특성", "ratio": 0.02, "count": 3},
            ],
        }

    out = coach_traits_detail("DM", 877001625, get=fake_get)
    assert out["position"] == "CDM"
    assert len(out["trait_8"]) == 4
    assert all(round(t["ratio"] * 100) > 3 for t in out["trait_8"])
    assert out["trait_8"][0]["icon_url"].endswith("/traits/trait_icon_52.png")
    assert out["trait_8"][1]["icon_url"].endswith("/traits/trait_icon_05.png")
    assert len(out["trait_11"]) == 2
    assert all(round(t["ratio"] * 100) > 3 for t in out["trait_11"])
    assert out["trait_11"][0]["icon_url"].endswith("/trainingTrait/training_trait_s_icon_042.png")
    assert out["trait_11"][0]["fallback_icon_url"].endswith("/trainingTrait/training_trait_icon_042.png")
    assert out["trait_11"][1]["icon_url"].endswith("/trainingTrait/training_trait_s_icon_000.png")
