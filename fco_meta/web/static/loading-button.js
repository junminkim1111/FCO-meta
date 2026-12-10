// Loading to success — DesignBookmark Motion (designbookmark.com/motion/loading-success).
// 누르면 글자가 떨어지고 알약이 원으로 오므라들며 스피너가 돈다. 일이 끝나면 원이 초록 알약으로 열리면서 체크가 그려지고,
// 잠시 뒤 원래 버튼으로 돌아온다.
// FCLM: 원본은 직접 만든 스프링 엔진으로 폭·투명도를 계산하지만, 여기서는 CSS transition(스프링 느낌의 cubic-bezier)으로 옮겼다.
//       실패도 보여줘야 해서 붉은 알약 상태를 하나 더 뒀다. 스타일은 web-ui.css 의 `.lb` 블록.
// 쓰는 곳: 랭커 팀 첨부 — 전적검색 헤더의 "@팀 불러오기" 버튼, 랭킹 이름 메뉴(전적검색·스쿼드 첨부 두 줄이 통째로 하나의 원이 된다)
//       (web-ui.js attachRankerTeam)

const BACK_MS = 480; // 폭이 원래대로 돌아오는 시간(CSS 와 같게)

// 이미 있는 요소(버튼, 또는 버튼 여러 개가 든 메뉴) 하나를 감싼다. 반환: { start() → 시작했는지, done(text), fail(text) }
// circle: 오므라든 원의 지름(px). 비우면 요소의 높이(= 한 줄짜리 버튼).
export function loadingButton(btn, { circle } = {}) {
  if (btn._lb) return btn._lb;
  const label = document.createElement("span");
  label.className = "lb-txt";
  label.append(...btn.childNodes); // 글자든 버튼 여러 개든 그대로 옮겨 담는다
  const spin = document.createElement("span");
  spin.className = "lb-spin";
  spin.setAttribute("aria-hidden", "true");
  const done = document.createElement("span");
  done.className = "lb-done";
  done.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg><b></b>';
  const msg = done.querySelector("b");
  btn.classList.add("lb");
  btn.dataset.lb = "idle";
  btn.replaceChildren(label, spin, done);
  btn.setAttribute("aria-live", "polite");

  let state = "idle", w = 0, h = 0, timer = 0;
  const settle = (ok, text, hold, iconOnly) => {
    state = "done";
    btn.removeAttribute("aria-busy");
    msg.textContent = iconOnly ? "" : text;
    done.setAttribute("aria-label", text); // 글자를 안 보여줘도 스크린리더에는 알린다
    done.setAttribute("role", "img");
    // 알약 폭: 원래 폭과 (아이콘 + 글자 + 여백) 중 큰 쪽. 체크만 보여줄 땐 원 그대로
    const need = iconOnly ? (circle ?? h) : Math.ceil(msg.offsetWidth + (ok ? 24 : 0) + 28);
    btn.dataset.lb = ok ? "ok" : "fail";
    btn.style.width = `${Math.max(circle ? 0 : w, need)}px`;
    timer = setTimeout(() => {
      btn.dataset.lb = "idle";
      btn.style.width = `${w}px`;
      btn.style.height = `${h}px`;
      timer = setTimeout(() => { btn.style.width = btn.style.minWidth = btn.style.height = btn.style.minHeight = ""; btn.classList.remove("lb-on"); state = "idle"; }, BACK_MS);
    }, hold);
  };

  const api = {
    start() {
      if (state !== "idle") return false;
      state = "load";
      btn.style.width = btn.style.minWidth = btn.style.height = btn.style.minHeight = ""; // 지금 자연 크기를 잰다
      w = btn.offsetWidth; h = btn.offsetHeight;
      btn.style.minWidth = btn.style.minHeight = "0";
      btn.style.width = `${w}px`;
      btn.style.height = `${h}px`;
      void btn.offsetWidth; // 이 크기에서 출발하도록 확정
      btn.classList.add("lb-on");
      btn.dataset.lb = "load";
      btn.setAttribute("aria-busy", "true");
      const d = circle ?? h;
      btn.style.width = `${d}px`; // 원으로
      btn.style.height = `${d}px`;
      return true;
    },
    // iconOnly: 글자 없이 체크 표시만 (text 는 스크린리더용)
    done(text = "완료", { iconOnly = false } = {}) { if (state === "load") settle(true, text, 1400, iconOnly); },
    fail(text = "실패") { if (state === "load") settle(false, text, 2200, false); },
  };
  btn._lb = api;
  return api;
}
