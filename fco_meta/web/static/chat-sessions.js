// Conversation session store: localStorage, plus an optional `remote` ({ save(session), remove(id) }) that mirrors every change
// (로그인한 회원은 Supabase로 — auth.js remoteSessions). replaceAll() fills the local copy from the remote list.

export function formatRelativeTime(ts, now = Date.now()) {
  if (!ts || !Number.isFinite(ts)) return "";
  const diffSec = Math.max(0, Math.floor((now - ts) / 1000));
  if (diffSec < 60) return "방금";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}분 전`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}시간 전`;
  const day = (t) => { const d = new Date(t); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
  const diffDay = Math.round((day(now) - day(ts)) / 86_400_000);  // 달력 날짜 차이 — sessionDateBucket 묶음과 맞춘다
  if (diffDay === 1) return "어제";
  if (diffDay < 7) return `${diffDay}일 전`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}월 ${d.getDate()}일`;
}

export function sessionDateBucket(ts, now = Date.now()) {
  if (!ts || !Number.isFinite(ts)) return "이전";
  const d = new Date(now);
  const startOfToday = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  if (ts >= startOfToday) return "오늘";
  if (ts >= startOfToday - 86_400_000) return "어제";
  if (ts >= startOfToday - 7 * 86_400_000) return "최근 7일";
  return "이전";
}

export function sessionPreview(session) {
  const turns = Array.isArray(session?.turns) ? session.turns : [];
  if (!turns.length) return "";
  const last = turns[turns.length - 1];
  let raw = String(last?.a || last?.q || "");
  raw = raw
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[`#*_~>]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return raw.length > 72 ? raw.slice(0, 72).trimEnd() + "…" : raw;
}

function stripHeavySnapshots(session) {
  return {
    ...session,
    turns: (session.turns || []).map((t) => {
      const { squad, views, comparison, teamView, ...rest } = t;
      return rest;
    }),
  };
}

export function createSessionStore(namespace = "main", { maxSessions = 30, remote = null } = {}) {
  const listKey = `fclm-sessions-${namespace}-v1`;
  const activeKey = `fclm-sessions-${namespace}-active-v1`;

  const readAll = () => {
    try {
      const raw = JSON.parse(localStorage.getItem(listKey) || "[]");
      if (!Array.isArray(raw)) return [];
      return raw
        .filter((s) => s && typeof s.id === "string" && Array.isArray(s.turns))
        .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    } catch {
      return [];
    }
  };

  const writeAll = (items) => {
    const sorted = [...items]
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      .slice(0, maxSessions);
    try {
      localStorage.setItem(listKey, JSON.stringify(sorted));
      return true;
    } catch {
      // Storage full: strip heavy card/squad snapshots from oldest sessions first, then drop oldest.
      const trimmed = sorted.map((s) => ({ ...s }));
      for (let i = trimmed.length - 1; i >= 0; i--) {
        trimmed[i] = stripHeavySnapshots(trimmed[i]);
        try {
          localStorage.setItem(listKey, JSON.stringify(trimmed));
          return true;
        } catch {}
      }
      while (trimmed.length > 1) {
        trimmed.pop();
        try {
          localStorage.setItem(listKey, JSON.stringify(trimmed));
          return true;
        } catch {}
      }
      return false;
    }
  };

  return {
    list() {
      return readAll();
    },

    get(id) {
      if (!id) return null;
      return readAll().find((s) => s.id === id) || null;
    },

    save(session) {
      if (!session || typeof session.id !== "string") return false;
      const items = readAll().filter((s) => s.id !== session.id);
      items.unshift(session);
      remote?.save(session);
      return writeAll(items);
    },

    replaceAll(items) {
      writeAll(items.filter((s) => s && typeof s.id === "string" && Array.isArray(s.turns)));
    },

    rename(id, newTitle) {
      const title = String(newTitle || "").replace(/\s+/g, " ").trim().slice(0, 60);
      if (!id || !title) return null;
      const items = readAll();
      const target = items.find((s) => s.id === id);
      if (!target) return null;
      target.title = title;
      target.customTitle = true;
      target.updatedAt = Date.now();
      writeAll(items);
      remote?.save(target);
      return target;
    },

    remove(id) {
      if (!id) return;
      this.removeMany([id]);
    },

    removeMany(ids) {
      const validIds = [...new Set((Array.isArray(ids) ? ids : []).filter((id) => typeof id === "string" && id))];
      if (!validIds.length) return;
      const drop = new Set(validIds);
      const next = readAll().filter((s) => !drop.has(s.id));
      writeAll(next);
      if (remote?.removeMany) remote.removeMany(validIds);
      else validIds.forEach((id) => remote?.remove(id));
      if (drop.has(this.getActiveId())) this.setActiveId(null);
    },

    getActiveId() {
      try {
        return localStorage.getItem(activeKey) || null;
      } catch {
        return null;
      }
    },

    setActiveId(id) {
      try {
        if (id) localStorage.setItem(activeKey, String(id));
        else localStorage.removeItem(activeKey);
      } catch {}
    },

    makeAutoTitle(text) {
      let clean = String(text || "").replace(/\s+/g, " ").trim();
      if (!clean) return "새 대화";
      if (clean.length > 34) clean = clean.slice(0, 34).trimEnd() + "…";
      return clean;
    },

    buildRestoreHistory(session, maxTurns = 14) {
      if (!session || !Array.isArray(session.turns)) return [];
      const out = [];
      for (const t of session.turns) {
        const rawQ = String(t?.q || "").trim();
        const rawA = String(t?.a || "").trim();
        if (!rawQ || !rawA) continue;
        const prefix = t?.mention ? `${t.mention} ` : "";
        out.push({
          q: (prefix + rawQ).slice(0, 1800),
          a: rawA.slice(0, 6000),
        });
      }
      return out.slice(-maxTurns);
    },
  };
}
