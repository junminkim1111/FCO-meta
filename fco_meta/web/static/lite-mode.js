// 경량 모드 상태·저장·저사양 자동 감지 (theme.js가 첫 페인트 전에 hardware 신호를 먼저 적용한다).
// fclm-lite 저장값: "1"(수동 ON) | "0"(수동 OFF, 자동 감지 안 함) | "auto"(자동 ON) | null(미결정).
export const LITE_KEY = "fclm-lite";

const SOFTWARE_GPU_RE = /swiftshader|llvmpipe|software|basic render driver|microsoft basic|warp|mesa offscreen|lavapipe/i;
const WINDOW_MS = 1500;
const MAX_WINDOWS = 3;
const SLOW_WINDOWS_REQUIRED = 2;
const OUTLIER_DT_MS = 500;

export function getSavedLite() {
  try {
    const v = localStorage.getItem(LITE_KEY);
    return v === "1" || v === "0" || v === "auto" ? v : null;
  } catch {
    return null;
  }
}

export function isLite() {
  return document.documentElement.hasAttribute("data-lite");
}

export function liteSource() {
  return document.documentElement.dataset.liteSource || "";
}

export function setLiteMode(on, { source = "manual" } = {}) {
  const next = Boolean(on);
  const root = document.documentElement;
  root.toggleAttribute("data-lite", next);
  if (next) root.dataset.liteSource = source;
  else delete root.dataset.liteSource;

  try {
    if (source === "manual") {
      localStorage.setItem(LITE_KEY, next ? "1" : "0");
    } else if (source === "auto" && next && getSavedLite() === null) {
      localStorage.setItem(LITE_KEY, "auto");
    }
  } catch {}

  window.dispatchEvent(new CustomEvent("fclm-lite", { detail: { on: next, source } }));
}

export function detectSoftwareGpu(doc = document) {
  try {
    const canvas = doc.createElement("canvas");
    const gl = canvas.getContext("webgl2", { failIfMajorPerformanceCaveat: true })
      || canvas.getContext("webgl", { failIfMajorPerformanceCaveat: true });
    if (!gl) return "gpu";
    let renderer = "";
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    if (ext) renderer = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || "");
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return SOFTWARE_GPU_RE.test(renderer) ? "gpu" : null;
  } catch {
    return null;
  }
}

// 1.5초 창 하나가 실제 렉 상태인지 판정한다.
// 건강한 60Hz(~16.7ms)나 배터리 절약 30Hz(~33.3ms)는 걸리지 않고, 20fps 이하·심한 끊김만 잡는다.
export function isSlowFrameWindow(dts, validSumMs) {
  if (!Array.isArray(dts) || dts.length < 4 || validSumMs < 1200) return false;
  const sorted = [...dts].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const slowRatio = dts.filter((dt) => dt >= 45).length / dts.length;
  return median >= 42 || slowRatio >= 0.35;
}

export function startAutoLiteMonitor({ onAutoEnable } = {}) {
  const pendingNotice = window.__fclmLiteAutoNotice;
  if (pendingNotice) {
    delete window.__fclmLiteAutoNotice;
    if (isLite()) onAutoEnable?.(pendingNotice);
    return { probeNow() {}, stop() {} };
  }
  if (getSavedLite() !== null) {
    return { probeNow() {}, stop() {} };
  }

  let stopped = false;
  let raf = 0;
  let settleTimer = 0;
  let visBound = false;
  let last = 0;
  let dts = [];
  let validSum = 0;
  let windowsDone = 0;
  let slowWindows = 0;
  const probedKeys = new Set();

  const cancelProbe = () => {
    clearTimeout(settleTimer);
    settleTimer = 0;
    if (raf) {
      cancelAnimationFrame(raf);
      raf = 0;
    }
    if (visBound) {
      document.removeEventListener("visibilitychange", onVisibility);
      visBound = false;
    }
  };

  const resetWindow = () => {
    last = 0;
    dts = [];
    validSum = 0;
  };

  const onVisibility = () => {
    if (document.hidden) {
      resetWindow();
      if (raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
    } else if (!stopped && !raf && windowsDone < MAX_WINDOWS && getSavedLite() === null) {
      last = 0;
      raf = requestAnimationFrame(tick);
    }
  };

  const onLiteChange = () => {
    stop();
  };

  const stop = () => {
    if (stopped) return;
    stopped = true;
    cancelProbe();
    window.removeEventListener("fclm-lite", onLiteChange);
  };

  const activateAuto = (reason) => {
    if (stopped || getSavedLite() !== null) return;
    stop();
    setLiteMode(true, { source: "auto" });
    onAutoEnable?.(reason);
  };

  const tick = (now) => {
    raf = 0;
    if (stopped || getSavedLite() !== null) {
      cancelProbe();
      return;
    }
    if (document.hidden) {
      resetWindow();
      return;
    }
    if (last > 0) {
      const dt = now - last;
      if (dt > 0 && dt <= OUTLIER_DT_MS) {
        dts.push(dt);
        validSum += dt;
      }
    }
    last = now;

    if (validSum >= WINDOW_MS) {
      windowsDone += 1;
      if (isSlowFrameWindow(dts, validSum)) slowWindows += 1;
      resetWindow();
      if (slowWindows >= SLOW_WINDOWS_REQUIRED) {
        activateAuto("fps");
        return;
      }
      if (windowsDone >= MAX_WINDOWS) {
        cancelProbe();
        return;
      }
    }
    raf = requestAnimationFrame(tick);
  };

  const probeNow = (key = "initial", settleMs = 1000) => {
    if (stopped || getSavedLite() !== null || probedKeys.has(key)) return;
    probedKeys.add(key);
    cancelProbe();
    windowsDone = 0;
    slowWindows = 0;
    resetWindow();
    settleTimer = setTimeout(() => {
      settleTimer = 0;
      if (stopped || getSavedLite() !== null) return;
      if (!visBound) {
        document.addEventListener("visibilitychange", onVisibility);
        visBound = true;
      }
      if (!document.hidden) {
        last = 0;
        raf = requestAnimationFrame(tick);
      }
    }, settleMs);
  };

  window.addEventListener("fclm-lite", onLiteChange);

  if (detectSoftwareGpu()) {
    activateAuto("gpu");
    return { probeNow() {}, stop };
  }

  probeNow("initial", 1000);
  return { probeNow, stop };
}
