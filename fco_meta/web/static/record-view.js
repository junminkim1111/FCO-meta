import { recordFeature } from "/static/feature-usage.js";
// Coach match & ranker lookup view (전적검색) for the left column.
import { rubberSegment } from "/static/rubber-segment.js";
import { glideSelect } from "/static/glide-select.js";

export function mountRecordView(container, deps) {
  const {
    api, el, pct, toEok, plain, tile, pitch,
    renderSparkline, attachRankerTeam, sendToSquadMaker, requestCoachCoaching, rankerMenu, TIER_SHORT,
    onViewChange,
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

  // --- Directory mode (TOP 10,000 before search) ---
  async function loadDirectory() {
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
    if (data.squad_value) {
      const sv = toEok(data.squad_value);
      subParts.push(sv);
    }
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
            el("strong", { class: "v", text: item["성공률"] || "-" }));
        })));
  }

  function renderScorersSection(stats) {
    const scorers = stats.top_scorers || [];
    if (!scorers.length) return null;
    return el("div", { class: "rec-subbox", "data-section": "scorers" },
      sectionHead("최근 최다 득점자"),
      el("div", { class: "rec-scorer-chips" },
        ...scorers.map((s) => el("span", { class: "match-chip" },
          el("span", { class: "mk", text: s.player }),
          el("strong", { text: `${s.goals}골` })))));
  }

  function renderRecentMatches(stats) {
    const list = stats.recent_matches || [];
    if (!list.length) return null;
    return el("div", { class: "rec-subbox", "data-section": "recent_matches" },
      sectionHead(`최근 경기 기록 (${stats.matches}경기 · ${stats.period || ""})`),
      el("div", { class: "rec-match-list" },
        ...list.map((m) => {
          const resCls = m.result === "승" ? "is-win" : m.result === "패" ? "is-loss" : m.result === "무" ? "is-draw" : "is-err";
          const oppNode = m.opponent
            ? rankerMenu(m.opponent, `vs ${m.opponent}`, state.mode, "rec-opp-btn")
            : el("span", { class: "stat", text: "상대 정보 없음" });
          const scoreText = (m.score || "-") + (m.shootout ? ` (PK ${m.shootout})` : "");
          return el("div", { class: `rec-match-row ${resCls}` },
            el("span", { class: "rec-res-pill", text: m.result }),
            el("strong", { class: "rec-score", text: scoreText }),
            el("div", { class: "rec-match-opp" }, oppNode),
            el("span", { class: "rec-match-meta", text: `${m.kind || ""} · ${m.date || ""}` }));
        })));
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
      const sqMeta = [
        d.squad.source,
        d.squad.formation,
        d.squad.salary ? `급여 ${d.squad.salary}` : null,
        d.squad.price ? toEok(d.squad.price) : null,
      ].filter(Boolean).join(" · ");
      out.push(
        el("div", { class: "rec-subbox", "data-section": "coach_squad" },
          sectionHead("최근 선발 스쿼드"),
          sqMeta ? el("span", { class: "stat rec-sq-meta", text: sqMeta }) : null,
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

    const spk = renderSparkline(d.history_30d);
    if (spk) out.push(spk);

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
    searchInput.value = "";
    loadDirectory();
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
    getViewContext,
    highlightSection,
  };
}
