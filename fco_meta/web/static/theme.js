// 라이트 모드는 잠시 꺼 둔다: 항상 다크. light-theme.css는 그대로 두었다.
// 되살리려면 index.html 헤더에 #theme-toggle 버튼(해 아이콘)을 다시 넣고 이 파일을 저장된 테마를 읽는 코드로 바꾼다.
(() => {
  const root = document.documentElement;
  root.dataset.theme = "dark";
  try { localStorage.removeItem("fclm-theme"); } catch {}

  let saved = null;
  try { saved = localStorage.getItem("fclm-lite"); } catch {}
  if (saved === "1") {
    root.setAttribute("data-lite", "");
    root.dataset.liteSource = "manual";
  } else if (saved === "auto") {
    root.setAttribute("data-lite", "");
    root.dataset.liteSource = "auto";
  } else if (saved !== "0") {
    const saveData = Boolean(navigator.connection && navigator.connection.saveData);
    const cores = Number(navigator.hardwareConcurrency) || 0;
    const mem = Number(navigator.deviceMemory) || 0;
    const desktop = !window.matchMedia || window.matchMedia("(min-width: 861px)").matches;
    if (saveData || (cores > 0 && cores <= 2) || (desktop && mem > 0 && mem <= 4)) {
      root.setAttribute("data-lite", "");
      root.dataset.liteSource = "auto";
      try { localStorage.setItem("fclm-lite", "auto"); } catch {}
      window.__fclmLiteAutoNotice = "hardware";
    }
  }
})();
