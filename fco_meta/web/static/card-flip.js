// 카드 뒤집기: 사진 원이 동전처럼 옆으로 휙 돌아 이전 얼굴(cover)이 사라지고, 반대편에서 새 얼굴이 돌아 나온다.
// 돌아 나올 때 강화 등급 색으로 한 번 번쩍. Web Animations API만 사용.
// cardFlip(host, { cover, color, delay }) → 끝나면 resolve되는 Promise. host는 사진 원(.ph 등).
export function cardFlip(host, { cover = null, color = "#ffffff", delay = 0 } = {}) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return Promise.resolve();
  if (getComputedStyle(host).position === "static") host.style.position = "relative";
  const layer = document.createElement("div");
  layer.className = "card-flip__cover";
  if (cover) layer.append(cover);
  host.append(layer);

  const out = host.animate(
    [{ transform: "perspective(420px) rotateY(0deg) scale(1)" }, { transform: "perspective(420px) rotateY(90deg) scale(1.12)" }],
    { duration: 220, delay, easing: "cubic-bezier(.55, 0, .9, .4)", fill: "forwards" },
  );
  const done = (a) => new Promise((res) => { a.onfinish = res; a.oncancel = res; });
  return done(out).then(() => {
    layer.remove(); // 옆면이 보이는 순간 이전 얼굴을 치운다
    const back = host.animate(
      [{ transform: "perspective(420px) rotateY(-90deg) scale(1.12)" }, { transform: "perspective(420px) rotateY(0deg) scale(1)" }],
      { duration: 520, easing: "cubic-bezier(.2, 1.5, .4, 1)" }, // 살짝 지나쳤다 돌아오는 착지
    );
    host.animate(
      [{ boxShadow: `0 0 0 2px ${color}, 0 0 26px 6px ${color}` }, { boxShadow: `0 0 0 0 transparent, 0 0 0 0 transparent` }],
      { duration: 700, easing: "ease-out" },
    );
    out.cancel();
    return done(back);
  });
}
