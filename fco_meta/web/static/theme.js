// 라이트 모드는 잠시 꺼 둔다: 항상 다크. light-theme.css는 그대로 두었다.
// 되살리려면 index.html 헤더에 #theme-toggle 버튼(해 아이콘)을 다시 넣고 이 파일을 저장된 테마를 읽는 코드로 바꾼다.
(() => {
  document.documentElement.dataset.theme = "dark";
  try { localStorage.removeItem("fclm-theme"); } catch {}
})();
