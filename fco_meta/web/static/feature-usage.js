const storageKey = "fclm-usage-visit";
// 로그인 토큰(auth.js가 둔 것)을 같이 보낸다: 관리자 계정이면 서버가 방문·이용 흐름 통계에서 뺀다
export const adminHeader = () => { try { const t = JSON.parse(localStorage.getItem("fclm-auth") || "null")?.access_token; return t ? { Authorization: `Bearer ${t}` } : {}; } catch { return {}; } };
let visit;


export function recordFeature(event) {
  if (document.documentElement.classList.contains("touring")) return; // 구경(tour.js)이 대신 누르는 것은 이용으로 세지 않는다
  // A page restored from the back/forward cache can have an older in-memory step.
  try { visit = JSON.parse(sessionStorage.getItem(storageKey)) || visit; } catch {}
  const now = Date.now();
  if (!visit?.id || now - visit.last >= 1800000) {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    visit = { id: Array.from(bytes, b => b.toString(16).padStart(2, "0")).join(""), step: 0 };
  }
  visit.last = now;
  visit.step++;
  try { sessionStorage.setItem(storageKey, JSON.stringify(visit)); } catch {}
  fetch("/api/feature-usage", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...adminHeader() },
    body: JSON.stringify({ event, visit_id: visit.id, step: visit.step }),
    keepalive: true,
  }).catch(() => {});
}
