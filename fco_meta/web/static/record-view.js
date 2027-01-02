import { recordFeature } from "/static/feature-usage.js";
// Coach match & ranker lookup view (전적검색) for the left column.
import { rubberSegment } from "/static/rubber-segment.js";
import { glideSelect } from "/static/glide-select.js";

export function mountRecordView(container, deps) {
  const {
    api, el, pct, toEok, plain, tile, pitch, photo,
    renderSparkline, attachRankerTeam, sendToSquadMaker, requestCoachCoaching, rankerMenu, TIER_SHORT,
    onViewChange, setRoute, goUp,
  } = deps;

  const PAGE_SIZE = 12;
  const PASS_ORDER = ["짧은 패스", "스루 패스", "로빙 스루 패스", "긴 패스", "땅볼 패스", "로빙 패스"];
  
  const state = {
    query: "",
    mode: "official",
    sort: "rank:asc",
    tier: "",
    page: 1,
    activeCoach: null, // searched nickname when in coach detail mode
    coachData: null,
    loadingSeq: 0,
  };

  function getViewContext() {
    return {
      mode: state.mode,
      coach: state.coachData?.nickname || state.activeCoach || null,
    };
  }

  function emitView() {
    onViewChange?.(getViewContext());
  }

  const sectionHead = (title) => el("h3", { text: title });

  function highlightSection(sectionKey) {
    if (!sectionKey) return;
    const target = body.querySelector(`[data-section="${sectionKey}"]`);
    if (!target) return;
    if (target.tagName === "DETAILS") target.open = true;
    target.classList.remove("ui-flash");
    void target.offsetWidth;
    target.classList.add("ui-flash");
    target.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "nearest" });
  }

  // --- Shared header + search bar ---
  const searchInput = el("input", {
    type: "search",
    class: "rec-input",
    placeholder: "구단주명을 입력하세요",
    ariaLabel: "구단주명 검색",
    autocomplete: "off",
    maxLength: 30,
  });
  const searchBtn = el("button", { type: "submit", class: "rec-submit", text: "검색" });
  const backBtn = el("button", { type: "button", class: "rec-back", text: "랭커 목록", hidden: true });
  const form = el("form", { class: "rec-search-bar" }, backBtn, searchInput, searchBtn);

  const head = el("div", { class: "rec-head" },
    el("div", { class: "rec-title-wrap" },
      el("h2", { text: "전적검색" })),
    form);

  const body = el("div", { class: "rec-body" });
  container.replaceChildren(head, body);

  function tierEmblem(url, label, { size = 44, cls = "" } = {}) {
    if (url) {
      const img = el("img", {
        src: url,
        alt: label || "티어",
        class: `rec-tier-img ${cls}`.trim(),
        width: size,
        height: size,
        loading: "lazy",
      });
      img.addEventListener("error", () => {
        img.replaceWith(el("span", { class: "rec-tier-fallback", text: (label || "-").slice(0, 2) }));
      });
      return img;
    }
    return el("span", { class: "rec-tier-fallback", text: label ? label.slice(0, 2) : "-" });
  }

  function renderModeToggle(currentMode, onPick) {
    return rubberSegment({
      ariaLabel: "경기 모드 선택",
      value: currentMode,
      items: [{ value: "official", label: "공식경기" }, { value: "manager", label: "감독모드" }],
      onChange: (v) => onPick(v),
    });
  }

  const coachRoute = (coach, mode) => ({ coach, mode: mode === "manager" ? "manager" : "" });

  // --- Directory mode (TOP 10,000 before search) ---
  async function loadDirectory({ replace = false } = {}) {
    setRoute({}, { replace });
    state.activeCoach = null;
    state.coachData = null;
    backBtn.hidden = true;
    emitView();
    const seq = ++state.loadingSeq;

    const modeSeg = renderModeToggle(state.mode, (m) => {
      state.mode = m;
      state.page = 1;
      loadDirectory();
    });

    const sortSel = glideSelect({
      ariaLabel: "정렬",
      align: "right",
      value: state.sort,
      options: [
        { value: "rank:asc", label: "랭킹순" },
        { value: "squad_value:desc", label: "구단가치순" },
      ],
      onChange: (v) => {
        state.sort = v;
        state.page = 1;
        loadDirectory();
      },
    });

    const toolbar = el("div", { class: "rec-toolbar" },
      el("div", { class: "rec-tool-top" }, modeSeg, sortSel));

    const listBox = el("div", { class: "rec-dir-body" }, el("div", { class: "rec-loading" }, el("div", { class: "logo-loader", role: "status", ariaLabel: "불러오는 중" })));
    body.replaceChildren(toolbar, listBox);

    try {
      const [sortBy, order] = state.sort.split(":");
      const q = new URLSearchParams({
        mode: state.mode,
        page: String(state.page),
        size: String(PAGE_SIZE),
        sort_by: sortBy,
        order,
      });
      if (state.tier) q.set("tier", state.tier);
      const d = await api("/api/rankers?" + q.toString());
      if (seq !== state.loadingSeq || state.activeCoach) return;

      const rows = d.rankers || [];
      if (!rows.length) {
        listBox.replaceChildren(el("p", { class: "stat", text: "조건에 맞는 랭커가 없어요." }));
        return;
      }

      const list = el("div", { class: "rec-ranker-list" },
        el("div", { class: "rec-ranker-head" },
          ...[["", "순위"], ["", "등급"], ["", "구단주"], ["rk-fm", "포메이션"], ["rk-val", "구단가치"], ["rk-wr", "승률"]]
            .map(([cls, text]) => el("span", { class: cls, text }))),
        ...rows.map((r) => {
          const shortTier = TIER_SHORT[r.tier_icon] || (r.tier ? r.tier.slice(0, 2) : "-");
          const row = el("button", {
            type: "button",
            class: "rec-ranker-row" + (r.rank >= 1 && r.rank <= 3 ? ` podium p${r.rank}` : ""),
            ariaLabel: `${r.rank}위 ${r.nickname} 전적 보기`,
          },
            el("span", { class: "rk-num", text: String(r.rank) }),
            el("span", { class: "rec-rk-badge" },
              tierEmblem(r.tier_icon_url, shortTier, { size: 22, cls: "rec-rk-ico" })),
            el("span", { class: "rk-name", text: r.nickname }),
            el("span", { class: "rk-fm", text: r.formation || "-" }),
            el("span", { class: "rk-val", text: r.squad_value ? toEok(r.squad_value) : "-" }),
            el("span", { class: "rk-wr", text: r.win_rate != null ? pct(r.win_rate) : "-" }));
          row.addEventListener("click", () => {
            searchInput.value = r.nickname;
            lookupCoach(r.nickname, state.mode);
          });
          return row;
        }));

      const pagesTotal = Math.max(1, Math.ceil((d.total || 0) / PAGE_SIZE));
      const prev = el("button", { type: "button", text: "이전", disabled: state.page <= 1 });
      const next = el("button", { type: "button", text: "다음", disabled: !d.has_next });
      prev.addEventListener("click", () => { if (state.page > 1) { state.page--; loadDirectory(); } });
      next.addEventListener("click", () => { if (d.has_next) { state.page++; loadDirectory(); } });
      const pager = el("div", { class: "ranker-pager" },
        prev,
        el("span", { class: "stat", text: `${state.page} / ${pagesTotal} (${(d.total || 0).toLocaleString()}명)` }),
        next);
      listBox.replaceChildren(list, pager);
    } catch (e) {
      if (seq !== state.loadingSeq) return;
      listBox.replaceChildren(el("p", { class: "error", text: e.message }));
    }
  }

  function renderTierCard(title, data) {
    if (!data) {
      return el("div", { class: "rec-tier-card muted" },
        el("span", { class: "rec-tier-k", text: title }),
        el("div", { class: "rec-tier-main" },
          el("span", { class: "rec-tier-fallback", text: "-" }),
          el("div", { class: "rec-tier-info" },
            el("strong", { text: "랭킹 TOP 10,000 외" }))));
    }
    const label = data.tier || data.division || "-";
    const subParts = [];
    if (data.rank != null) subParts.push(`${data.rank.toLocaleString()}위`);
    if (data.elo != null) subParts.push(`ELO ${Math.round(data.elo).toLocaleString()}`);
    if (data.date) subParts.push(`달성 ${data.date}`);
    return el("div", { class: "rec-tier-card" },
      el("span", { class: "rec-tier-k", text: title }),
      el("div", { class: "rec-tier-main" },
        tierEmblem(data.tier_icon_url, label, { size: 46 }),
        el("div", { class: "rec-tier-info" },
          el("strong", { text: label }),
          subParts.length ? el("span", { class: "stat", text: subParts.join(" · ") }) : null)));
  }

  function renderRoutesSection(stats) {
    const goals = stats.goals || {};
    const route = goals["득점 경로"] || {};
    const concede = goals["실점 경로"] || {};
    // 위치(박스 안/밖)와 방식(헤더·프리킥·PK·필드골)은 서로 겹치는 분류라 따로 묶는다
    const group = (label, keys, src) => {
      const rows = keys.filter((k) => src[k] != null).map((k) => {
        const p = parseFloat(String(src[k])) || 0;
        return el("div", { class: "rec-route-row" },
          el("span", { class: "k", text: k }),
          el("div", { class: "track" }, el("span", { style: `width:${Math.min(100, p)}%` })),
          el("span", { class: "v", text: src[k] }));
      });
      return rows.length ? [el("span", { class: "stat", text: label }), ...rows] : [];
    };
    const box = (title, sectionKey, src) => {
      const rows = [...group("위치", ["박스 안", "박스 밖"], src), ...group("방식", ["헤더", "프리킥", "페널티킥", "필드골"], src)];
      return rows.length
        ? el("div", { class: "rec-subbox", "data-section": sectionKey }, sectionHead(title), el("div", { class: "rec-routes" }, ...rows))
        : null;
    };
    return [
      box("득점 경로", "score_routes", route),
      box("실점 경로", "concede_routes", concede),
    ];
  }

  function renderPassingSection(stats) {
    const kinds = (stats.passing || {})["종류별"] || {};
    const keys = PASS_ORDER.filter((k) => kinds[k]);
    if (!keys.length) return null;
    return el("div", { class: "rec-subbox", "data-section": "passing" },
      sectionHead("패스 종류별 비중 · 성공률"),
      el("div", { class: "rec-pass-grid" },
        ...keys.map((k) => {
          const item = kinds[k];
          return el("div", { class: "rec-pass-row" },
            el("span", { class: "k", text: k }),
            el("span", { class: "dots", ariaHidden: "true" }),
            el("strong", { class: "v", text: item["성공률"] || "-" }));
        })));
  }

  function renderScorersSection(stats) {
    const scorers = stats.top_scorers || [];
    if (!scorers.length) return null;
    return el("div", { class: "rec-subbox", "data-section": "scorers" },
      sectionHead("최근 최다 득점자"),
      el("ul", { class: "rec-scorer-list" },
        ...scorers.map((s) => el("li", {},
          el("span", { class: "nm", text: s.player }),
          el("span", { class: "dots", ariaHidden: "true" }),
          el("strong", { class: "gl", text: `${s.goals}골` })))));
  }

  function renderRecentMatches(stats) {
    const list = stats.recent_matches || [];
    if (!list.length) return null;

    const parseRate = (v) => (v == null ? null : Number(v));
    const statBarRow = (label, a, b, { suffix = "", higherBetter = true } = {}) => {
      if (a == null && b == null) return null;
      const na = a == null ? 0 : Number(a);
      const nb = b == null ? 0 : Number(b);
      const sum = Math.max(na + nb, 0.0001);
      const pctA = (na / sum) * 100;
      const pctB = (nb / sum) * 100;
      const winA = a != null && b != null && (higherBetter ? na > nb : na < nb);
      const winB = a != null && b != null && (higherBetter ? nb > na : nb < na);
      const fmt = (v) => (v == null ? "-" : `${Number.isInteger(v) ? v : v.toFixed(1)}${suffix}`);
      return el("div", { class: "rec-bs-row" },
        el("strong", { class: "rec-bs-val l" + (winA ? " is-lead" : ""), text: fmt(a) }),
        el("div", { class: "rec-bs-mid" },
          el("span", { class: "rec-bs-k", text: label }),
          el("div", { class: "rec-bs-bars" },
            el("div", { class: "rec-bs-half l" }, el("i", { class: winA ? "is-lead" : "", style: `width:${Math.min(100, pctA).toFixed(1)}%` })),
            el("div", { class: "rec-bs-half r" }, el("i", { class: winB ? "is-lead" : "", style: `width:${Math.min(100, pctB).toFixed(1)}%` })))),
        el("strong", { class: "rec-bs-val r" + (winB ? " is-lead" : ""), text: fmt(b) }));
    };

    const buildBoxscore = (bs) => {
      const me = bs?.me;
      const opp = bs?.opp;
      const goals = bs?.goals || [];
      const players = bs?.my_players || [];
      const wrap = el("div", { class: "rec-boxscore", hidden: true });
      const blocks = [];

      if (me || opp) {
        const barRows = [
          statBarRow("점유율", me?.possession, opp?.possession, { suffix: "%" }),
          statBarRow("슈팅", me?.shoot, opp?.shoot),
          statBarRow("유효슈팅", me?.effective_shoot, opp?.effective_shoot),
          statBarRow("패스 성공률", parseRate(me?.pass_rate), parseRate(opp?.pass_rate), { suffix: "%" }),
          statBarRow("태클 성공률", parseRate(me?.tackle_rate), parseRate(opp?.tackle_rate), { suffix: "%" }),
          statBarRow("드리블", me?.dribble, opp?.dribble),
          statBarRow("코너킥", me?.corner, opp?.corner),
          statBarRow("파울", me?.foul, opp?.foul, { higherBetter: false }),
          statBarRow("평균 평점", me?.avg_rating, opp?.avg_rating),
        ].filter(Boolean);
        if (barRows.length) blocks.push(el("div", { class: "rec-bs-grid" }, ...barRows));
      }

      if (goals.length) {
        blocks.push(
          el("div", { class: "rec-bs-sec" },
            el("span", { class: "rec-bs-subhead", text: "득점 타임라인" }),
            el("div", { class: "rec-bs-goals" },
              ...goals.map((g) => el("span", { class: `rec-goal-chip ${g.side === "me" ? "is-me" : "is-opp"}` },
                el("em", { text: g.minute || "골" }),
                el("strong", { text: g.scorer || (g.side === "me" ? "득점" : "실점") }),
                g.assist ? el("small", { text: `도움 ${g.assist}` }) : null)))));
      }

      if (players.length) {
        const maxRating = Math.max(...players.map((p) => (p.rating != null ? p.rating : -1)));
        blocks.push(
          el("div", { class: "rec-bs-sec" },
            el("span", { class: "rec-bs-subhead", text: "선수별 평점 · 스탯" }),
            el("div", { class: "rec-bs-players-wrap" },
              el("table", { class: "rec-bs-players" },
                el("thead", {}, el("tr", {},
                  el("th", { text: "포지션" }),
                  el("th", { text: "선수" }),
                  el("th", { text: "평점" }),
                  el("th", { text: "골/도움" }),
                  el("th", { text: "패스" }),
                  el("th", { text: "수비" }))),
                el("tbody", {}, ...players.map((p) => {
                  const isMom = p.rating != null && maxRating > 0 && p.rating === maxRating;
                  return el("tr", { class: p.starter ? "" : "is-sub" },
                    el("td", { class: "pos", text: p.pos || "-" }),
                    el("td", { class: "nm" },
                      el("span", { text: p.name || "-" }),
                      p.grade != null ? el("span", { class: "rec-bs-gr", text: `+${p.grade}` }) : null,
                      isMom ? el("span", { class: "rec-mom-badge", text: "MOM" }) : null),
                    el("td", { class: "rt" + (isMom ? " is-mom" : ""), text: p.rating != null ? p.rating.toFixed(1) : "-" }),
                    el("td", { text: `${p.goal || 0}/${p.assist || 0}` }),
                    el("td", { text: `${p.pass_success || 0}/${p.pass_try || 0}` }),
                    el("td", { text: String((p.tackle || 0) + (p.intercept || 0)) }));
                }))))));
      }

      if (!blocks.length) blocks.push(el("p", { class: "stat", text: "이 경기의 상세 박스스코어 데이터가 없어요." }));
      wrap.replaceChildren(...blocks);
      return wrap;
    };

    return el("details", { class: "rec-subbox rec-fold", "data-section": "recent_matches", open: true },
      el("summary", {}, sectionHead(`최근 경기 기록 (${stats.matches}경기 · ${stats.period || ""})`)),
      el("div", { class: "rec-match-list" },
        ...list.map((m) => {
          const resCls = m.result === "승" ? "is-win" : m.result === "패" ? "is-loss" : m.result === "무" ? "is-draw" : "is-err";
          const oppNode = m.opponent
            ? rankerMenu(m.opponent, `vs ${m.opponent}`, state.mode, "rec-opp-btn")
            : el("span", { class: "stat", text: "상대 정보 없음" });
          const scoreText = (m.score || "-") + (m.shootout ? ` (PK ${m.shootout})` : "");
          const hasBs = Boolean(m.boxscore && (m.boxscore.me || m.boxscore.opp || m.boxscore.my_players?.length || m.boxscore.goals?.length));
          const chev = hasBs ? el("button", { type: "button", class: "rec-match-chev", ariaExpanded: "false", ariaLabel: "상세 박스스코어 펼치기", text: "▾" }) : null;
          const row = el("div", { class: `rec-match-row ${resCls}${hasBs ? " has-bs" : ""}` },
            el("span", { class: "rec-res-pill", text: m.result }),
            el("strong", { class: "rec-score", text: scoreText }),
            el("div", { class: "rec-match-opp" }, oppNode),
            el("span", { class: "rec-match-meta", text: `${m.kind || ""} · ${m.date || ""}` }),
            chev);
          if (!hasBs) return row;

          const bsEl = buildBoxscore(m.boxscore);
          const card = el("div", { class: `rec-match-card ${resCls}` }, row, bsEl);
          const toggle = () => {
            const open = bsEl.hidden;
            bsEl.hidden = !open;
            card.classList.toggle("is-open", open);
            if (chev) {
              chev.setAttribute("aria-expanded", String(open));
              chev.setAttribute("aria-label", open ? "상세 박스스코어 접기" : "상세 박스스코어 펼치기");
            }
          };
          row.addEventListener("click", (ev) => {
            if (ev.target.closest(".who-wrap, .who-menu, .rec-opp-btn")) return;
            if (ev.target === chev) return;
            toggle();
          });
          chev?.addEventListener("click", (ev) => {
            ev.stopPropagation();
            toggle();
          });
          return card;
        })));
  }

  function renderPlayerAwards(stats) {
    const aw = stats?.player_awards;
    if (!aw?.best || !aw?.worst) return null;
    const fmtDelta = (d) => `${d >= 0 ? "+" : ""}${Number(d).toFixed(2)}`;
    const keep = (t) => t.split(" · ").map((x) => x.replace(/ /g, "\u00a0").replace(/\//g, "\u2060/\u2060")).join("\u00a0· "); // 줄은 항목 사이에서만 바뀐다
    const statLine = (p) => {
      const parts = [`${p.games}경기`];
      if (p.line === "df") {
        if (p.def_actions > 0) parts.push(`수비 ${Number(p.def_per_game).toFixed(1)}회/경기`);
        if (p.pass_rate != null) parts.push(`패스 ${p.pass_rate}%`);
        if (p.goals > 0) parts.push(`${p.goals}골`);
        else if (p.mom > 0) parts.push(`MOM ${p.mom}회`);
      } else if (p.line === "gk") {
        if (p.pass_rate != null) parts.push(`패스 ${p.pass_rate}%`);
        if (p.mom > 0) parts.push(`MOM ${p.mom}회`);
      } else {
        if (p.goals > 0 || p.assists > 0 || p.pass_rate == null) parts.push(`${p.goals}골 ${p.assists}도움`);
        else parts.push(`패스 ${p.pass_rate}%`);
        if (p.mom > 0) parts.push(`MOM ${p.mom}회`);
        else if (p.pass_rate != null && (p.goals > 0 || p.assists > 0)) parts.push(`패스 ${p.pass_rate}%`);
      }
      return parts.join(" · ");
    };
    const buildCard = (p, kind) => {
      const isBest = kind === "best";
      const hasImpact = p.impact_score != null;
      const reasons = Array.isArray(p.reasons) ? p.reasons.filter(Boolean) : [];
      return el("div", { class: `rec-award-card is-${kind}` },
        el("span", { class: `rec-aw-badge is-${kind}`, text: isBest ? "BEST" : "WORST" }),
        el("div", { class: "rec-aw-name" },
          p.season_img ? el("img", { src: p.season_img, alt: p.season || "", class: "rec-aw-ss", loading: "lazy" }) : null,
          el("strong", { text: p.name }),
          el("span", { class: `rec-aw-pos pos-${p.line}`, text: p.pos })),
        el("strong", {
          class: `rec-aw-delta is-${kind}`,
          title: hasImpact ? "포지션 평균=50점 기준 (평점 + 역할별 세부 스탯 종합)" : "포지션 평균 평점 대비 차이",
          text: hasImpact ? `기여도 ${p.impact_score}점` : fmtDelta(p.delta),
        }),
        photo({ sp_id: p.sp_id, pid: p.pid, name: p.name, grade: p.grade }),
        el("div", { class: "rec-aw-info" },
          el("div", { class: "rec-aw-rating" },
            el("span", { text: `평점 ${Number(p.avg_rating).toFixed(2)}` }),
            el("small", { text: `${p.pos} 평균 ${Number(p.pos_avg).toFixed(2)}` })),
          ...reasons.map((r) => el("mark", { class: `sm-review-hl ${isBest ? "is-pos" : "is-neg"}`, text: keep(r) })), // 선수 후기와 같은 하이라이트
          el("div", { class: "rec-aw-stats", text: keep(statLine(p)) })));
    };
    return el("div", { class: "rec-subbox rec-awards-box", "data-section": "player_awards" },
      sectionHead("베스트 · 워스트 플레이어"),
      el("div", { class: "rec-awards-grid" },
        buildCard(aw.best, "best"),
        buildCard(aw.worst, "worst")));
  }

  function renderRankerBenchmark(d) {
    const bm = d.ranker_benchmark;
    if (!bm) return null;
    const cur = d.current_tier;
    const st = d.stats;
    const parsePct = (s) => {
      if (s == null) return null;
      const num = parseFloat(String(s));
      return Number.isFinite(num) ? num : null;
    };
    const pills = [];
    if (cur?.win_rate_top_pct != null) pills.push(`승률 상위 ${(cur.win_rate_top_pct * 100).toFixed(1)}%`);
    if (cur?.squad_value_top_pct != null) pills.push(`구단가치 상위 ${(cur.squad_value_top_pct * 100).toFixed(1)}%`);

    const items = [];
    const pushItem = (label, myVal, avgVal, { fmt, deltaFmt, maxScale, unit = "", higherBetter = true }) => {
      if (myVal == null || avgVal == null || avgVal === 0) return;
      const diff = myVal - avgVal;
      const good = higherBetter ? diff >= 0 : diff <= 0;
      const scaleMax = maxScale || Math.max(myVal, avgVal) * 1.4 || 1;
      const myPct = Math.max(4, Math.min(100, (myVal / scaleMax) * 100));
      const avgPct = Math.max(4, Math.min(100, (avgVal / scaleMax) * 100));
      items.push(
        el("div", { class: "rec-bench-row" },
          el("div", { class: "rec-bench-top" },
            el("span", { class: "rec-bench-k", text: label }),
            el("span", { class: "rec-bench-vals" },
              el("strong", { text: fmt(myVal) }),
              el("small", { text: `평균 ${fmt(avgVal)}` })),
            el("span", { class: `rec-bench-delta ${Math.abs(diff) < 0.05 ? "flat" : good ? "pos" : "neg"}`, text: deltaFmt ? deltaFmt(diff) : `${diff > 0 ? "+" : ""}${diff.toFixed(1)}${unit}` })),
          el("div", { class: "rec-bench-track" },
            el("i", { class: `rec-bench-fill ${good ? "pos" : "neg"}`, style: `width:${myPct.toFixed(1)}%` }),
            el("span", { class: "rec-bench-marker", style: `left:${avgPct.toFixed(1)}%`, title: `랭커 평균 ${fmt(avgVal)}` }))));
    };

    const hasMatches = st && st.matches > 0;
    if (hasMatches) {
      const wr = parsePct(st.record?.["승률"]);
      const passR = parsePct(st.passing?.["패스 성공률"]);
      const tackleR = parsePct(st.defence?.["태클 성공률"]);
      const gf = st.goals?.["경기당 득점"];
      const poss = st.possession_avg;
      pushItem("최근 승률", wr, bm.avg_win_rate != null ? bm.avg_win_rate * 100 : null, { fmt: (v) => `${v.toFixed(1)}%`, unit: "%p", maxScale: 100 });
      pushItem("경기당 득점", gf != null ? Number(gf) : null, bm.avg_goals_for, { fmt: (v) => `${v.toFixed(2)}골`, deltaFmt: (d) => `${d > 0 ? "+" : ""}${d.toFixed(2)}골`, maxScale: Math.max(gf || 0, bm.avg_goals_for || 0, 4) * 1.3 });
      pushItem("평균 점유율", poss != null ? Number(poss) : null, bm.avg_possession, { fmt: (v) => `${v.toFixed(1)}%`, unit: "%p", maxScale: 100 });
      pushItem("패스 성공률", passR, bm.avg_pass_rate, { fmt: (v) => `${v.toFixed(1)}%`, unit: "%p", maxScale: 100 });
      pushItem("태클 성공률", tackleR, bm.avg_tackle_rate, { fmt: (v) => `${v.toFixed(1)}%`, unit: "%p", maxScale: 100 });
    }
    if (!hasMatches && cur?.win_rate != null && bm.avg_win_rate != null) {
      pushItem("시즌 승률", Number(cur.win_rate) * 100, Number(bm.avg_win_rate) * 100, { fmt: (v) => `${v.toFixed(1)}%`, unit: "%p", maxScale: 100 });
    }
    const svNum = (v) => {
      if (v == null) return null;
      if (typeof v === "number") return v;
      const s = String(v);
      let total = 0;
      const mJo = s.match(/([\d,]+)\s*조/);
      const mEok = s.match(/([\d,]+)\s*억/);
      if (mJo) total += Number(mJo[1].replace(/,/g, "")) * 1e12;
      if (mEok) total += Number(mEok[1].replace(/,/g, "")) * 1e8;
      return total > 0 ? total : null;
    };
    const mySv = svNum(cur?.squad_value);
    if (mySv && bm.avg_squad_value) {
      pushItem("구단가치", mySv / 1e8, bm.avg_squad_value / 1e8, {
        fmt: (v) => (v >= 10000 ? `${(v / 10000).toFixed(1)}조` : `${Math.round(v).toLocaleString()}억`),
        deltaFmt: (dv) => `${dv > 0 ? "+" : ""}${Math.round(dv).toLocaleString()}억`,
      });
    }

    if (!items.length && !pills.length) return null;
    const modeLabel = d.mode === "manager" ? "감독모드" : "공식경기";
    const subBits = [
      bm.covered ? `${modeLabel} TOP ${bm.covered.toLocaleString()}` : modeLabel,
      bm.match_sample ? `경기 표본 ${bm.match_sample.toLocaleString()}건` : null,
    ].filter(Boolean).join(" · ");

    return el("div", { class: "rec-subbox rec-bench-box", "data-section": "ranker_benchmark" },
      el("div", { class: "rec-bench-head" },
        sectionHead("TOP 10,000 랭커 평균 대비 내 위치"),
        el("span", { class: "stat", text: subBits })),
      pills.length ? el("div", { class: "rec-bench-pills" }, ...pills.map((t) => el("span", { class: "rec-bench-pill", text: t }))) : null,
      items.length ? el("div", { class: "rec-bench-list" }, ...items) : null);
  }

  function renderCoachData(content, d, mode, { highlight = null } = {}) {
    state.coachData = d;
    state.activeCoach = d.nickname || state.activeCoach;
    const out = [];
    if (d.note) out.push(el("div", { class: "notice", text: d.note }));

    const cur = d.current_tier;
    const metaBits = [
      d.level != null ? `Lv.${d.level}` : null,
      cur?.formation || d.squad?.formation || null,
      cur?.team_color ? plain(cur.team_color) : d.squad?.colors?.[0] ? plain(d.squad.colors[0]) : null,
    ].filter(Boolean);

    const loadBtn = el("button", { type: "button", class: "ranker-load-btn", text: "@팀 불러오기" });
    loadBtn.addEventListener("click", () => attachRankerTeam(d.nickname, mode, loadBtn));
    const makerBtn = el("button", { type: "button", class: "ranker-load-btn", text: "스쿼드메이커로 보내기" });
    makerBtn.addEventListener("click", () => sendToSquadMaker(d.nickname, mode, makerBtn));
    const aiBtn = el("button", { type: "button", class: "ranker-load-btn is-ai-coach", text: "AI 약점 코칭" });
    aiBtn.addEventListener("click", () => requestCoachCoaching?.(d.nickname, mode, aiBtn));

    out.push(el("div", { class: "fd-head ranker-head" },
      el("div", { class: "ranker-title" },
        el("h2", { text: d.nickname }),
        metaBits.length ? el("span", { class: "stat", text: metaBits.join(" · ") }) : null),
      el("div", { class: "ranker-head-actions" }, loadBtn, makerBtn, aiBtn)));

    out.push(el("div", { class: "rec-tier-grid" },
      renderTierCard(mode === "manager" ? "현재 티어 (감독모드)" : "현재 티어 (공식경기)", cur),
      renderTierCard(mode === "manager" ? "역대 최고 티어 (감독모드)" : "역대 최고 티어 (공식경기)", d.max_tier)));

    const st = d.stats;
    if (st && st.matches > 0) {
      const rec = st.record || {};
      const pass = st.passing || {};
      const def = st.defence || {};
      const goals = st.goals || {};
      out.push(el("div", { class: "tiles" },
        tile(`최근 ${st.matches}경기 승률`, rec["승률"] || "-", ""),
        tile("평균 득 / 실", `${goals["경기당 득점"] ?? "-"} / ${goals["경기당 실점"] ?? "-"}`, ""),
        tile("평균 점유율", st.possession_avg != null ? `${st.possession_avg}%` : "-", ""),
        tile("패스 · 태클 성공률", `${pass["패스 성공률"] || "-"} · ${def["태클 성공률"] || "-"}`, "")));
    } else if (cur) {
      const s30 = d.summary_30d || {};
      const eloSub = s30.elo_change != null && s30.elo_change !== 0
        ? `${s30.days}일 ${s30.elo_change > 0 ? "+" : ""}${s30.elo_change}점` : "";
      const wrSub = cur.wins != null ? `${cur.wins}승 ${cur.draws}무 ${cur.losses}패` : "";
      out.push(el("div", { class: "tiles" },
        tile("ELO", cur.elo != null ? String(Math.round(cur.elo)) : "-", eloSub),
        tile("시즌 승률", cur.win_rate != null ? pct(cur.win_rate) : "-", wrSub),
        tile("구단가치", cur.squad_value ? toEok(cur.squad_value) : "-", ""),
        tile("랭킹 순위", cur.rank != null ? `${cur.rank.toLocaleString()}위` : "-", cur.tier || "")));
    } else if (st?.note) {
      out.push(el("p", { class: "stat", text: st.note }));
    }

    if (d.squad?.players?.length) {
      const color = d.squad.colors?.[0] || ""; // "FC 바르셀로나 11명" → 이름만, 케미뿐이면 뺀다
      const sqMeta = [
        / 케미 \d+명$/.test(color) ? null : plain(color.replace(/(?: 단일팀)? \d+명$/, "")),
        d.squad.formation,
        d.squad.salary ? `급여 ${d.squad.salary}` : null,
        d.squad.price ? `구단가치 ${toEok(d.squad.price)}` : null,
      ].filter(Boolean).join(" · ");
      out.push(
        el("div", { class: "rec-subbox is-plain", "data-section": "coach_squad" },
          el("div", { class: "rec-sq-head" }, sectionHead("최근 선발 스쿼드"),
            sqMeta ? el("span", { class: "stat rec-sq-meta", text: sqMeta }) : null),
          pitch(d.squad.players, "", (p) => (p.rating != null ? ` · 평점 ${p.rating}` : ""), {
            source: "전적검색 최근 선발",
            title: `${d.nickname}님${d.squad.source ? ` (${d.squad.source})` : ""}`,
            mode: mode === "manager" || d.mode === "manager" ? "manager" : "official",
            nickname: d.nickname,
            formation: d.squad.formation || null,
            team_color: (d.squad.colors || []).join(" · ") || null,
            salary: d.squad.salary ?? null,
            price: d.squad.price ?? null,
            players: d.squad.players,
          })));
    }

    const awardsBox = renderPlayerAwards(st);
    if (awardsBox) out.push(awardsBox);

    const spk = renderSparkline(d.history_30d);
    if (spk) out.push(spk);

    const benchBox = renderRankerBenchmark(d);
    if (benchBox) out.push(benchBox);

    if (d.season_history?.length) {
      out.push(el("div", { class: "season-badges" },
        ...d.season_history.map((sh) => el("span", { class: "match-chip" },
          el("span", { class: "mk", text: sh.season }),
          el("strong", { text: `${sh.rank}위 · ${sh.tier || "-"}` })))));
    }

    if (st && st.matches > 0) {
      const cells = [...renderRoutesSection(st), renderPassingSection(st), renderScorersSection(st)].filter(Boolean);
      if (cells.length) out.push(el("div", { class: "rec-detail-grid" }, ...cells));
      const rmList = renderRecentMatches(st);
      if (rmList) out.push(rmList);
    }

    content.replaceChildren(...out);
    emitView();
    if (highlight) requestAnimationFrame(() => highlightSection(highlight));
  }

  // --- Coach profile lookup mode ---
  async function lookupCoach(nickname, mode = state.mode, { highlight = null } = {}) {
    const nick = (nickname || "").trim();
    if (!nick) {
      loadDirectory();
      return;
    }
    recordFeature("record_search");
    setRoute(coachRoute(nick, mode), { replace: state.activeCoach === nick }); // 같은 구단주의 모드만 바꾼 것은 한 단계로 친다
    state.activeCoach = nick;
    state.coachData = null;
    state.query = nick;
    state.mode = mode;
    backBtn.hidden = false;
    emitView();
    const seq = ++state.loadingSeq;

    const topSwitch = el("div", { class: "rec-coach-top" },
      renderModeToggle(state.mode, (nextM) => lookupCoach(nick, nextM)));
    const content = el("div", { class: "rec-coach-content" },
      el("div", { class: "rec-loading" }, el("div", { class: "logo-loader", role: "status", ariaLabel: "불러오는 중" })));
    body.replaceChildren(topSwitch, content);

    try {
      const q = new URLSearchParams({ nickname: nick, mode });
      const d = await api("/api/coach?" + q.toString());
      if (seq !== state.loadingSeq || state.activeCoach !== nick) return;
      recordFeature("record_result");
      renderCoachData(content, d, mode, { highlight });
    } catch (e) {
      if (seq !== state.loadingSeq) return;
      recordFeature("record_failed");
      state.coachData = null;
      emitView();
      content.replaceChildren(el("p", { class: "error", text: e.message }));
    }
  }

  function openCoachWithData(d, mode = "official", { highlight = null } = {}) {
    initialized = true;
    const nick = (d?.nickname || "").trim();
    if (!nick) {
      loadDirectory();
      return;
    }
    state.loadingSeq++;
    state.mode = mode === "manager" ? "manager" : "official";
    setRoute(coachRoute(nick, state.mode), { replace: state.activeCoach === nick });
    recordFeature("record_search");
    state.activeCoach = nick;
    state.query = nick;
    searchInput.value = nick;
    backBtn.hidden = false;
    const topSwitch = el("div", { class: "rec-coach-top" },
      renderModeToggle(state.mode, (nextM) => lookupCoach(nick, nextM)));
    const content = el("div", { class: "rec-coach-content" });
    body.replaceChildren(topSwitch, content);
    recordFeature("record_result");
    renderCoachData(content, d, state.mode, { highlight });
  }

  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const q = searchInput.value.trim();
    if (!q) {
      loadDirectory();
      return;
    }
    lookupCoach(q, state.mode);
  });

  backBtn.addEventListener("click", () => {
    if (goUp({})) return;
    searchInput.value = "";
    loadDirectory({ replace: true });
  });

  let initialized = false;
  return {
    onShow() {
      if (!initialized) {
        initialized = true;
        loadDirectory();
      }
    },
    openCoach(nickname, mode = "official", opts = {}) {
      initialized = true;
      state.mode = mode === "manager" ? "manager" : "official";
      searchInput.value = nickname || "";
      lookupCoach(nickname, state.mode, opts);
    },
    openCoachWithData,
    applyRoute(q) { // 주소(?coach=구단주명&mode=manager)대로 연다
      const coach = (q.get("coach") || "").trim().slice(0, 30), mode = q.get("mode") === "manager" ? "manager" : "official";
      if (coach) {
        if (coach !== state.activeCoach || mode !== state.mode) this.openCoach(coach, mode);
      } else if (!initialized || state.activeCoach) {
        initialized = true;
        searchInput.value = "";
        loadDirectory();
      }
    },
    getViewContext,
    highlightSection,
  };
}
