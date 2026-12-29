import { recordFeature, adminHeader } from "/static/feature-usage.js";
// 가이드 홈·데이터 & 문의·업데이트 내역·개인정보 처리방침 공통: 목차, 방문 통계, 꼬리말
recordFeature(location.pathname === "/changelog" ? "changelog" : "guide");
const REDUCE = matchMedia("(prefers-reduced-motion: reduce)").matches;

const html = (s) => { const t = document.createElement("template"); t.innerHTML = s.trim(); return t.content.firstElementChild; };
const json = (url) => fetch(url).then((r) => (r.ok ? r.json() : null)).catch(() => null);

// ---------- 가이드 홈: 제목 양옆의 랭커 베스트 11과 통계 카드는 지금 값으로, 챗봇 카드에는 봇 아바타 ----------
const bars = document.getElementById("gh-bars");
if (bars) {
  json("/api/formations").then((d) => {
    const rows = d?.formations?.slice(0, 5);
    if (!rows?.length) return; // 못 받으면 페이지에 적어 둔 값(2026-12-19 기준) 그대로
    const pct = (x) => (x * 100).toFixed(1);
    bars.replaceChildren(...rows.map((r) => html(`<span><em>${r.formation}</em><i style="--v: ${r.share / rows[0].share}"></i><small>${pct(r.share)}%</small></span>`)));
    document.getElementById("gh-top").replaceChildren(html(`<strong>${pct(rows[0].share)}<i>%</i></strong>`), html(`<span>${rows[0].formation}</span>`));
  });
  json("/api/formation?name=4-2-2-2").then((d) => { // 자리 순서(골키퍼 → 공격수)로 온다. 서는 곳은 guide.html의 .gh-field li:nth-child
    const eleven = d?.best_eleven?.players;
    if (eleven?.length !== 11) return;
    const IMG = "https://fco.dn.nexoncdn.co.kr/live/externalAssets/common";
    document.getElementById("gh-eleven").replaceChildren(...eleven.map((p) => {
      const li = html(`<li><img src="${IMG}/playersAction/p${p.sp_id}.png" alt=""><em><img src="${p.season_img}" alt=""></em></li>`);
      li.firstChild.onerror = (e) => { e.target.onerror = null; e.target.src = `${IMG}/players/p${p.pid}.png`; };
      li.lastChild.append(p.name);
      return li;
    }));
  });
  import("/static/dither.js").then(({ mountDither }) => {
    const stop = mountDither(document.getElementById("gh-dither"));
    let lite = false; try { lite = localStorage.getItem("fclm-lite") === "1"; } catch {}
    if (lite) stop(); // 경량 모드는 멈춘 그림 한 장만
  });
  import("/static/bot-avatar.js").then(({ botAvatar }) => {
    const bot = botAvatar({ size: 38 });
    bot.inert = true; // 카드가 링크라, 그림으로만 둔다
    document.getElementById("gh-bot").append(bot);
  });
}

// 좁은 화면의 가로 목차: 지금 페이지 칸이 보이게
const ruler = document.querySelector(".g-ruler");
const here = ruler?.querySelector('[aria-current="page"]');
if (here && matchMedia("(max-width: 860px)").matches) ruler.scrollLeft = here.offsetLeft - ruler.offsetLeft - 16;
// 넓은 화면의 눈금자 목차: 포인터에 가까운 줄일수록 --i가 1에 가깝다 (64px 밖은 0)
if (ruler && !REDUCE && matchMedia("(hover: hover) and (min-width: 861px)").matches) {
  const rows = [...ruler.querySelectorAll("a")];
  ruler.addEventListener("pointermove", (e) => rows.forEach((a) => {
    const r = a.getBoundingClientRect(), d = Math.min(1, Math.abs(e.clientY - (r.top + r.height / 2)) / 64);
    a.style.setProperty("--i", ((1 - d) ** 2).toFixed(3));
  }));
  ruler.addEventListener("pointerleave", () => rows.forEach((a) => a.style.setProperty("--i", 0)));
}
// ---------- 데이터 & 문의: 수집 범위와 시각 ----------
const scopeLine = document.getElementById("g-scope");
if (scopeLine) json("/api/meta").then((m) => {
  const s = m && m.daily_scope;
  if (s && s.data_as_of) scopeLine.textContent = `랭킹 상위 ${s.top_rankers}명 · 스쿼드 ${s.squads_collected}명 · ${s.data_as_of.slice(0, 16).replace("T", " ")} 기준 (매일 갱신)`;
});

// 방문 통계 (IP·UA는 서버가 해시로만)
{
  let token = ""; try { token = JSON.parse(localStorage.getItem("fclm-auth") || "null")?.access_token || ""; } catch {}
  fetch("/api/visit", { method: "POST", keepalive: true, headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }), ...adminHeader() }, body: JSON.stringify({ path: location.pathname, ref: document.referrer }) }).catch(() => {});
}

// ---------- 꼬리말 ----------
document.body.append(html(`<footer class="foot">
  <p>© 2026 FCLM. All rights reserved.</p>
  <p>FCLM은 FC Online 유저를 위한 비공식 랭커 데이터 통계 서비스입니다. FC Online 관련 데이터는 NEXON Open API(Data based on NEXON Open API)와
    FC온라인 데이터센터의 공개 정보를 기반으로 제공됩니다. FCLM은 NEXON 및 EA SPORTS와 공식적으로 관련이 없습니다.
    게임 관련 상표, 이미지, 선수 정보 및 저작권은 EA SPORTS 및 NEXON에 있습니다.</p>
  <p>질문은 AI 모델(DeepSeek·OpenAI)로 처리되며 서비스 개선을 위해 기록됩니다.</p>
  <p class="contact"><a href="/privacy" style="color: inherit">개인정보 처리방침</a><span aria-hidden="true">·</span>버그 / 문의사항
    <a href="https://open.kakao.com/o/s3axuDWi" target="_blank" rel="noopener noreferrer" aria-label="카카오톡 오픈채팅으로 문의하기" title="카카오톡 오픈채팅">
      <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><rect width="24" height="24" rx="6" fill="#FEE500"/>
        <path fill="#191919" d="M12 5.5c-3.9 0-7 2.4-7 5.4 0 1.9 1.3 3.6 3.2 4.6l-.7 2.5c-.1.3.2.5.4.3l3-2c.4 0 .7.1 1.1.1 3.9 0 7-2.4 7-5.5S15.9 5.5 12 5.5z"/></svg></a>
    <a href="mailto:fclmdev@gmail.com" style="color: inherit" title="이메일로 문의하기"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor"
      stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m4 7 8 6 8-6"/></svg>fclmdev@gmail.com</a></p>
</footer>`));
