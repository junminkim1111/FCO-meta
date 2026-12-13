const storageKey = "fclm-usage-visit";
let visit;


export function recordFeature(event) {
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
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ event, visit_id: visit.id, step: visit.step }),
    keepalive: true,
  }).catch(() => {});
}
