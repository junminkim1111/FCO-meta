// 챗봇 답(마크다운)을 HTML로: marked(MIT)로 변환하고 DOMPurify로 위험한 태그·속성을 걸러 낸다.
import { marked } from "./vendor/marked/marked.esm.js";
const DOMPurify = "setHTML" in Element.prototype ? null : (await import("./vendor/dompurify/purify.es.mjs")).default;

marked.setOptions({ gfm: true, breaks: true }); // 줄바꿈 한 번도 그대로
// 한국어 굵게: 표준 규칙은 "**64.3%**로"처럼 닫는 ** 앞이 문장부호이고 뒤에 글자(조사)가 붙으면 굵게 보지 않는다.
// ** 사이 글만 보고 굵게 만든다 (안쪽 글은 평소처럼 해석).
marked.use({
  tokenizer: {
    del(src) {
      // 순위 범위의 물결표는 그대로 두고, ~~로 시작할 때만 기본 취소선 규칙을 쓴다.
      if (src.startsWith("~~")) return false;
    },
  },
  extensions: [{
    name: "strongKo",
    level: "inline",
    start: (src) => src.indexOf("**"),
    tokenizer(src) {
      const m = /^\*\*(?=\S)([\s\S]*?\S)\*\*/.exec(src);
      if (m) return { type: "strong", raw: m[0], text: m[1], tokens: this.lexer.inlineTokens(m[1]) };
    },
  }],
});

// links: 이 답의 도구 결과에 있던 주소. 주면 그 밖의 링크(모델이 잘못 옮긴 주소 등)는 글자로만 남긴다
export function renderMarkdown(node, text, links = null, reviewSources = null) {
  const html = marked.parse(text);
  // 외부 이미지는 네이티브·대체 경로 모두 불러오지 않는다.
  if ("setHTML" in Element.prototype) node.setHTML(html, { sanitizer: { removeElements: ["img"] } });
  else node.innerHTML = DOMPurify.sanitize(html, { FORBID_TAGS: ["img"] });
  if (links) for (const a of node.querySelectorAll("a[href]")) {
    const href = a.getAttribute("href");
    if (reviewSources?.has(href)) {
      const block = a.closest("li, p");
      if (a.textContent === href || /^(?:커뮤니티 후기|출처|후기 원문)$/.test(a.textContent.trim())) a.remove();
      else a.replaceWith(...a.childNodes);
      if (block && /^(?:(?:출처|참고)\s*[:：]?)?$/.test(block.textContent.trim())) block.remove();
    } else if (!links.has(href)) a.replaceWith(...a.childNodes);
  }
  node.classList.add("md");
}
