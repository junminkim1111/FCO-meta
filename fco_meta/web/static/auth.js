// 로그인 (Supabase · 구글/카카오): 서버 /api/beta가 login 설정(url, anon_key)을 주면 켜진다.
// supabase-js 없이 REST 몇 개만 쓴다 — /authorize로 보내면 돌아올 때 주소 #뒤에 토큰이 붙어 온다 (implicit flow).
// 토큰은 이 기기 localStorage에 두고 서버 요청에 Authorization으로 붙인다. 권한(user_roles)은 서버와 Supabase(행 단위 보안)가 막는다.
const KEY = "fclm-auth";
let cfg = null; // { url, anon_key }
let sess = null; // { access_token, refresh_token, expires_at(초), user: { id, name, email, provider, since } }
let refreshing = null;
let initPromise = null;

function readStored() {
  try { sess = JSON.parse(localStorage.getItem(KEY) || "null"); } catch {}
  return sess;
}
readStored();
if (typeof window !== "undefined") {
  window.addEventListener("storage", (ev) => {
    if (ev.key === KEY || ev.key === null) readStored();
  });
}

const store = (s) => { sess = s; try { s ? localStorage.setItem(KEY, JSON.stringify(s)) : localStorage.removeItem(KEY); } catch {} };
const nowSec = () => Math.floor(Date.now() / 1000);

export const authUser = () => sess?.user || null;
export const authHeader = () => (sess ? { Authorization: `Bearer ${sess.access_token}` } : {});
export const loginEnabled = () => !!cfg;

async function gotrue(path, { headers, ...opts } = {}) {
  const res = await fetch(`${cfg.url}/auth/v1/${path}`, { ...opts, headers: { apikey: cfg.anon_key, "Content-Type": "application/json", ...headers } });
  if (!res.ok) throw Object.assign(new Error(`auth ${res.status}`), { status: res.status });
  return res.status === 204 ? null : res.json();
}

const userOf = (u) => {
  const m = u?.user_metadata || {};
  return { id: u.id, name: m.name || m.full_name || m.nickname || m.preferred_username || u.email || "회원",
           email: u.email || "", provider: u.app_metadata?.provider || "", since: u.created_at || "" };
};

async function doRefresh(force = false) {
  const cur = readStored();
  if (!cfg || !cur || !cur.refresh_token || (!force && cur.expires_at - 300 >= nowSec())) return;
  try {
    const d = await gotrue("token?grant_type=refresh_token", { method: "POST", body: JSON.stringify({ refresh_token: cur.refresh_token }) });
    store({ access_token: d.access_token, refresh_token: d.refresh_token, expires_at: d.expires_at || nowSec() + d.expires_in, user: userOf(d.user) });
  } catch (e) {
    if (e.status >= 400 && e.status < 500) {
      const latest = readStored();
      if (!latest || latest.refresh_token === cur.refresh_token) store(null); // 만료·취소된 로그인 → 로그아웃 (다른 탭이 먼저 갈아 끼웠으면 유지)
    }
  }
}
function refresh(force = false) {
  if (refreshing) return refreshing;
  const run = typeof navigator !== "undefined" && navigator.locks?.request
    ? navigator.locks.request("fclm-auth-refresh", () => doRefresh(force))
    : doRefresh(force);
  refreshing = Promise.resolve(run).finally(() => { refreshing = null; });
  return refreshing;
}
// 서버가 토큰을 거절했을 때(401): 만료 전이라도 새 토큰을 받아 본다. 리프레시 토큰까지 거절되면 로그아웃 (네트워크 오류면 그대로 둔다)
export async function recheckAuth() {
  await refresh(true);
  return authUser();
}
// 토큰은 1시간짜리: 만료 5분 전부터 새로 받는다 (요청 헤더는 동기라 미리 갈아 둔다)
const keepFresh = () => {
  const cur = readStored();
  if (cfg && cur && cur.expires_at - 300 < nowSec()) return refresh();
};

// 첫 화면에서 한 번: 로그인 설정을 받고, 로그인에서 막 돌아왔으면 주소의 토큰을 저장한다. /api/beta 응답을 돌려준다
export function initAuth() {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    const b = await fetch("/api/beta").then((r) => r.json()).catch(() => ({}));
    cfg = b.login || null;
    if (!cfg) return b;
    const h = new URLSearchParams(location.hash.slice(1));
    if (h.has("access_token") || h.has("error_description")) {
      history.replaceState(history.state, "", location.pathname + location.search); // 토큰이 주소창·기록에 남지 않게
      b.loginError = h.get("error_description") || "";
      const token = h.get("access_token");
      if (token) {
        try {
          const u = await gotrue("user", { headers: { Authorization: `Bearer ${token}` } });
          store({ access_token: token, refresh_token: h.get("refresh_token"), expires_at: Number(h.get("expires_at")) || nowSec() + Number(h.get("expires_in") || 3600), user: userOf(u) });
        } catch { b.loginError = "로그인을 확인하지 못했어요. 다시 해 주세요."; }
      }
    }
    await keepFresh();
    setInterval(keepFresh, 60_000);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) keepFresh(); });
    return b;
  })();
  return initPromise;
}

export function login(provider) {
  location.href = `${cfg.url}/auth/v1/authorize?provider=${provider}&redirect_to=${encodeURIComponent(location.origin + location.pathname)}`;
}

export async function logout() {
  try { await gotrue("logout", { method: "POST", headers: authHeader() }); } catch {}
  const uid = sess?.user?.id;
  const prefixes = uid
    ? [`fclm-sessions-u-${uid}`, `fclm-sm-favs-u-${uid}`, `fclm-sm-vault-u-${uid}`]
    : []; // 이 기기에 둔 계정 사본도 지운다 (같이 쓰는 기기)
  try { for (const k of Object.keys(localStorage)) if (prefixes.some((p) => k.startsWith(p))) localStorage.removeItem(k); } catch {}
  store(null);
  location.reload();
}

// 대화 기록 동기화 (Supabase chat_sessions 표). sessions 권한이 없으면 Supabase가 거절한다
async function ensureReady() {
  if (!cfg && initPromise) await initPromise;
  if (!sess) readStored();
  if (!cfg || !sess) return false;
  await keepFresh();
  return Boolean(cfg && sess);
}

const rest = (query, { headers, ...opts } = {}) =>
  fetch(`${cfg.url}/rest/v1/chat_sessions${query}`, { ...opts, headers: { apikey: cfg.anon_key, ...authHeader(), "Content-Type": "application/json", ...headers } });

async function restWithRetry(query, opts = {}) {
  if (!(await ensureReady())) return null;
  let res = await rest(query, opts);
  if (res.status === 401) {
    const user = await recheckAuth();
    if (user) res = await rest(query, opts);
  }
  return res;
}

export const remoteSessions = {
  async pull(limit) {
    const res = await restWithRetry(`?select=data&id=not.like.__meta:*&order=updated_at.desc&limit=${limit}`).catch(() => null);
    return res && res.ok ? (await res.json()).map((r) => r.data) : null;
  },
  save(s) {
    if (!s || typeof s.id !== "string") return;
    (async () => {
      if (!(await ensureReady())) return;
      const uid = sess?.user?.id;
      const row = {
        ...(uid ? { user_id: uid } : {}),
        id: s.id,
        data: s,
        updated_at: new Date(s.updatedAt || Date.now()).toISOString(),
      };
      await restWithRetry("?on_conflict=user_id,id", {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
        body: JSON.stringify(row),
      });
    })().catch(() => {});
  },
  remove(id) {
    if (!id) return;
    restWithRetry(`?id=eq.${encodeURIComponent(id)}`, { method: "DELETE" }).catch(() => {});
  },
  removeMany(ids) {
    if (!Array.isArray(ids) || !ids.length) return;
    if (ids.length === 1) {
      this.remove(ids[0]);
      return;
    }
    const list = ids.map((id) => encodeURIComponent(String(id))).join(",");
    restWithRetry(`?id=in.(${list})`, { method: "DELETE" }).catch(() => {});
  },
};

const TOMBSTONE_TTL_MS = 30 * 86_400_000;

function pruneDeleted(deleted, cutoff) {
  const out = {};
  if (!deleted || typeof deleted !== "object") return out;
  for (const [k, v] of Object.entries(deleted)) {
    const ts = Number(v) || 0;
    if (k && ts > cutoff) out[k] = ts;
  }
  return out;
}

function sigList(items, keyOf, tsOf) {
  return (Array.isArray(items) ? items : []).map((it) => `${keyOf(it)}:${tsOf(it)}`).join("|");
}

function sigDeleted(deleted) {
  return Object.entries(deleted || {})
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}:${Number(v) || 0}`)
    .join("|");
}

// 기기 간 보관함·관심 선수 병합 (삭제 툼스톤 30일 유지, 재추가 시 더 최신 타임스탬프 우선)
export function mergeSyncedCollection({
  remoteItems = [],
  remoteDeleted = {},
  remoteMissing = false,
  localItems = [],
  localDeleted = {},
  keyOf,
  tsOf,
  max = 20,
  includeLocalExtras = false,
  now = Date.now(),
}) {
  const cutoff = now - TOMBSTONE_TTL_MS;
  const rDel = pruneDeleted(remoteDeleted, cutoff);
  const lDel = pruneDeleted(localDeleted, cutoff);
  const mergedDeleted = { ...rDel };
  for (const [k, ts] of Object.entries(lDel)) {
    mergedDeleted[k] = Math.max(mergedDeleted[k] || 0, ts);
  }

  const byKey = new Map();
  for (const item of Array.isArray(remoteItems) ? remoteItems : []) {
    const k = String(keyOf(item) || "");
    if (!k) continue;
    const ts = Number(tsOf(item)) || 0;
    if ((mergedDeleted[k] || 0) >= ts) continue;
    const prev = byKey.get(k);
    if (!prev || ts > (Number(tsOf(prev)) || 0)) byKey.set(k, item);
  }

  for (const item of Array.isArray(localItems) ? localItems : []) {
    const k = String(keyOf(item) || "");
    if (!k) continue;
    const ts = Number(tsOf(item)) || 0;
    if ((mergedDeleted[k] || 0) >= ts) continue;
    const prev = byKey.get(k);
    if (!prev) {
      if (includeLocalExtras) byKey.set(k, item);
    } else if (ts > (Number(tsOf(prev)) || 0)) {
      byKey.set(k, item);
    }
  }

  for (const [k, item] of byKey.entries()) {
    const ts = Number(tsOf(item)) || 0;
    if (mergedDeleted[k] != null && ts > mergedDeleted[k]) delete mergedDeleted[k];
  }

  const items = [...byKey.entries()]
    .map(([k, item], idx) => ({ k, item, ts: Number(tsOf(item)) || 0, idx }))
    .sort((a, b) => (b.ts - a.ts) || (a.idx - b.idx))
    .slice(0, max)
    .map((x) => x.item);

  const changedRemote = remoteMissing
    ? items.length > 0 || Object.keys(mergedDeleted).length > 0
    : sigList(items, keyOf, tsOf) !== sigList(remoteItems, keyOf, tsOf) ||
      sigDeleted(mergedDeleted) !== sigDeleted(remoteDeleted);

  return { items, deleted: mergedDeleted, changedRemote };
}

// 계정별 사용자 데이터 동기화 (관심 선수·스쿼드 보관함 등). 별도 SQL 마이그레이션 없이 chat_sessions의 __meta:<key> 행을 사용한다
export const remoteUserData = {
  async pull(key) {
    if (!key) return null;
    const id = `__meta:${key}`;
    const res = await restWithRetry(`?id=eq.${encodeURIComponent(id)}&select=data`).catch(() => null);
    if (!res || !res.ok) {
      console.warn("[fclm] remoteUserData.pull failed", key, res?.status);
      return null;
    }
    const rows = await res.json().catch(() => null);
    if (!Array.isArray(rows)) return null;
    if (!rows.length) return { items: [], deleted: {}, updatedAt: 0, missing: true };
    const data = rows[0]?.data || {};
    return {
      items: Array.isArray(data.items) ? data.items : [],
      deleted: data.deleted && typeof data.deleted === "object" ? data.deleted : {},
      updatedAt: Number(data.updatedAt) || 0,
      missing: false,
    };
  },
  async save(key, items, { deleted = {} } = {}) {
    if (!key) return false;
    if (!(await ensureReady())) return false;
    const now = Date.now();
    const uid = sess?.user?.id;
    const hasDeleted = deleted && typeof deleted === "object" && Object.keys(deleted).length > 0;
    const row = {
      ...(uid ? { user_id: uid } : {}),
      id: `__meta:${key}`,
      data: {
        kind: key,
        v: 1,
        updatedAt: now,
        items: Array.isArray(items) ? items : [],
        ...(hasDeleted ? { deleted } : {}),
      },
      updated_at: new Date(now).toISOString(),
    };
    const res = await restWithRetry("?on_conflict=user_id,id", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      body: JSON.stringify(row),
    }).catch(() => null);
    if (!res || !res.ok) {
      console.warn("[fclm] remoteUserData.save failed", key, res?.status);
      return false;
    }
    return true;
  },
};
