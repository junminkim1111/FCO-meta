"""화면 크기 규칙: 글자 크기·모서리는 web-ui.css 맨 위에 적힌 값만 쓴다. 새 값이 늘어나면 여기서 걸린다."""
import re
from pathlib import Path

STATIC = Path(__file__).parent.parent / "fco_meta/web/static"
FILES = ["web-ui.css", "guide.css", "trace.css", "spring-input.css", "guide.html", "changelog.html", "privacy.html"]
FONT = {11, 12, 13, 14, 15, 16, 18, 20, 24, 30}  # 34px부터는 큰 제목이라 자유
RADIUS = {0, 2, 4, 6, 8, 12, 16, 24, 999}


def _sizes(pattern: str):
    for name in FILES:
        for n, line in enumerate((STATIC / name).read_text(encoding="utf-8").splitlines(), 1):
            for m in re.finditer(pattern, line):
                yield f"{name}:{n}", m


def test_font_sizes_on_scale():
    bad = []
    for where, m in _sizes(r"(?:font-size:\s*|(?<![-\w])font:\s*(?:\d{3}\s+)?)([\d.]+)(px|rem)\b"):
        px = float(m[1]) * (16 if m[2] == "rem" else 1)
        if px < 34 and px not in FONT:
            bad.append(f"{where} {m[0]}")
    assert not bad, bad


def test_radii_on_scale():
    bad = []
    for where, m in _sizes(r"(?:border(?:-[a-z]+)*-radius|--[a-z-]*radius):\s*([^;}]+)"):
        if "calc" not in m[1] and {float(v) for v in re.findall(r"([\d.]+)px", m[1])} - RADIUS:
            bad.append(f"{where} {m[0]}")
    assert not bad, bad


def _luminance(rgb):
    c = [v / 255 / 12.92 if v / 255 <= 0.03928 else ((v / 255 + 0.055) / 1.055) ** 2.4 for v in rgb]
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]


def test_gray_text_contrast():
    """회색 글씨 두 단계는 가장 밝은 바탕(--bg-2에 진한 칸을 얹은 색)에서도 4.5:1."""
    for name in ("web-ui.css", "guide.css"):
        css = (STATIC / name).read_text(encoding="utf-8")
        color = lambda key: [int(re.search(rf"--{key}: #(\w{{6}})", css)[1][i:i + 2], 16) for i in (0, 2, 4)]
        ground = _luminance([v * 0.94 + 255 * 0.06 for v in color("bg-2")])
        for key in ("muted", "faint"):
            ratio = (_luminance(color(key)) + 0.05) / (ground + 0.05)
            assert ratio >= 4.5, (name, key, round(ratio, 2))
