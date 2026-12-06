// Motion adapted from https://designbookmark.com/motion/word-roll.
const WIDTH_SPRING = [320, 30];
const LETTER_SPRING = [420, 26];
const spring = (x) => ({ x, velocity: 0, target: x });

function step(s, dt, [stiffness, damping]) {
  s.velocity += (-stiffness * (s.x - s.target) - damping * s.velocity) * dt;
  s.x += s.velocity * dt;
}

export function mountWordRoll(button, topics) {
  const slot = button.querySelector(".roll-slot");
  const suffix = slot.nextElementSibling.textContent;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const lastIndex = topics.length - 1;
  let current = { node: slot.firstElementChild, letters: [] };
  const width = spring(current.node.getBoundingClientRect().width);
  let outgoing = [], index = 0, timer, frame = 0, last, elapsed;

  const measure = () => {
    width.target = current.node.getBoundingClientRect().width;
    if (!frame) width.x = width.target;
    slot.style.width = `${width.x}px`;
  };
  const observer = new ResizeObserver(measure);
  observer.observe(current.node);
  measure();

  function setTopic(node) {
    const { text, color } = topics[index];
    node.textContent = text;
    node.style.setProperty("--roll-color", color);
  }

  function settle() {
    cancelAnimationFrame(frame);
    frame = 0;
    for (const word of outgoing) word.node.remove();
    outgoing = [];
    setTopic(current.node);
    current.letters = [];
    width.velocity = 0;
    measure();
  }

  function tick(now) {
    const dt = Math.min((now - last) / 1000, 1 / 30);
    last = now;
    elapsed += dt;
    if (elapsed >= 1) {
      settle();
      return;
    }
    for (const word of [...outgoing, current]) {
      const exiting = word.exitAt !== undefined;
      word.letters.forEach(({ node, position }, i) => {
        if (exiting ? now >= word.exitAt + i * 22 : elapsed >= .06 + i * .028) {
          position.target = exiting ? -1 : 0;
        }
        for (let sub = 0; sub < 4; sub++) step(position, dt / 4, LETTER_SPRING);
        node.style.transform = `translateY(${position.x * 105}%)`;
        node.style.opacity = Math.max(0, 1 - Math.abs(position.x) * .9);
      });
    }
    for (let sub = 0; sub < 4; sub++) step(width, dt / 4, WIDTH_SPRING);
    slot.style.width = `${width.x}px`;
    frame = requestAnimationFrame(tick);
  }

  function split(word, start) {
    word.letters = [...word.node.textContent].map((letter) => {
      const node = document.createElement("span");
      node.textContent = letter;
      if (start) node.style.transform = "translateY(105%)";
      return { node, position: spring(start) };
    });
    word.node.replaceChildren(...word.letters.map(({ node }) => node));
  }

  function schedule() {
    clearTimeout(timer);
    if (!reduced.matches && index < lastIndex) timer = setTimeout(next, 2000);
  }

  function next() {
    index++;
    const label = `${topics[index].text} ${suffix}`;
    if (index === lastIndex) {
      button.setAttribute("aria-label", label);
      button.setAttribute("aria-disabled", "true");
      button.tabIndex = -1;
      button.removeEventListener("click", next);
    } else {
      button.setAttribute("aria-label", `${label} 다음 주제 보기`);
    }
    if (reduced.matches) {
      settle();
    } else {
      observer.unobserve(current.node);
      if (!current.letters.length) split(current, 0);
      current.exitAt = performance.now();
      current.node.classList.add("outgoing");
      outgoing.push(current);
      // A rapid series of clicks only needs the two most recent words.
      if (outgoing.length > 1) outgoing.shift().node.remove();
      const node = document.createElement("span");
      node.className = "roll-word";
      setTopic(node);
      current = { node, letters: [] };
      split(current, 1);
      slot.append(node);
      observer.observe(node);
      width.target = node.getBoundingClientRect().width;
      elapsed = 0;
      if (!frame) {
        last = performance.now();
        frame = requestAnimationFrame(tick);
      }
    }
    schedule();
  }

  function motionChanged() {
    settle();
    schedule();
  }
  button.addEventListener("click", next);
  reduced.addEventListener("change", motionChanged);
  schedule();

  return () => {
    clearTimeout(timer);
    settle();
    observer.disconnect();
    button.removeEventListener("click", next);
    reduced.removeEventListener("change", motionChanged);
  };
}
