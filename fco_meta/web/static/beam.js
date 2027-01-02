// 테두리를 도는 빛 (border-beam 1.4.1, MIT — static/vendor/border-beam)을 React 없이 붙인다.
// wrapper의 테두리를 따라 돈다 (회전형 md, 무지개색, 어두운 테마). set(true/false)로 켜고 끈다.
import { beamCss, sizePresets, sizeThemePresets } from "./vendor/border-beam/border-beam.core.js";

export function mountBeam(wrapper) {
  const id = "chat";
  const preset = sizeThemePresets.md.dark;
  const radius = parseFloat(getComputedStyle(wrapper).borderTopLeftRadius) || sizePresets.md.borderRadius;
  const style = document.createElement("style");
  style.textContent = beamCss({
    id, size: "md", colorVariant: "colorful", theme: "dark",
    borderRadius: radius, borderWidth: sizePresets.md.borderWidth, duration: 1.96, hueRange: 30, staticColors: false,
    strokeOpacity: preset.strokeOpacity, innerOpacity: preset.innerOpacity, bloomOpacity: preset.bloomOpacity,
    innerShadow: preset.innerShadow, brightness: 1.3, saturation: preset.saturation, glowSize: 1,
  });  // prettier-ignore
  document.head.append(style);
  wrapper.dataset.beam = id;
  const bloom = document.createElement("div");
  bloom.setAttribute("data-beam-bloom", "");
  wrapper.append(bloom);
  wrapper.addEventListener("animationend", (ev) => {
    if (ev.animationName.includes("fade-out")) wrapper.removeAttribute("data-fading");
  });
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const isLite = () => document.documentElement.hasAttribute("data-lite");
  window.addEventListener("fclm-lite", () => {
    if (isLite() && wrapper.hasAttribute("data-active")) {
      wrapper.removeAttribute("data-active");
      wrapper.removeAttribute("data-fading");
    }
  });
  return {
    set(on) {
      if (on && !still && !isLite()) {
        wrapper.removeAttribute("data-fading");
        wrapper.setAttribute("data-active", "");
      } else if (wrapper.hasAttribute("data-active")) { // 부드럽게 사라진다
        wrapper.removeAttribute("data-active");
        wrapper.setAttribute("data-fading", "");
      }
    },
  };
}
