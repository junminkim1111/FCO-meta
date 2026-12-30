"""상자에서 나오는 선수팩의 게임 속 사진 찾기.

상점에는 결과 팩의 이름만 있고 사진 주소가 없다. 그래서 같은 달 팩 근처 번호의 사진(playerPack/{번호}.png)을 훑어
사진에 찍힌 Top Price 숫자와 강화 배지 색을 읽고, 한 상자의 팩들은 번호가 모여 있다는 점을 이용해 이름과 맞춘다.
헷갈리면 붙이지 않는다 (틀린 사진보다 사진 없음이 낫다).
"""

from __future__ import annotations

import re
import struct
import zlib
from collections import Counter
from typing import Any

import httpx

from .shop import strip_slot_prefix

ART_URL = "https://fco.dn.nexoncdn.co.kr/live/externalAssets/shop/items/playerPack/{}.png"
_ART_ID_RE = re.compile(r"/playerPack/(\d+)\.png")
_TOP_RE = re.compile(r"Top Price (\d+).*?(\d+)강")
_SET_RE = re.compile(r"(\d+)강 \+")  # '26KB 11강 + 10억 BP': 팩과 BP 세트라 이름에 숫자가 없다

Mark = tuple[int | None, str | None]  # (Top Price 숫자, 강화 배지 색)

# 사진 오른쪽 아래 숫자의 글자 모양 (가로 8 × 세로 10칸). 2026-12 사진 59장에서 뽑았다
_COLS, _ROWS = 8, 10
_DIGITS = {
    "0": 0x3C7E664646464666663C, "1": 0x08181808080808080808, "2": 0x3C7E6606040C18307E7E, "3": 0x3C3E66061C1C0626663C, "4": 0x0C0C1C1424647E7E0404,
    "5": 0x3C2060787E060626663C, "6": 0x3C3E66607C666666663C, "7": 0x7E06040C081818181030, "8": 0x3C7E66663C3C6666663C, "9": 0x3C644646663E0626663C,
}


def _png_rows(data: bytes) -> list[bytearray] | None:
    """8비트 RGBA PNG의 픽셀 줄. 다른 형식이면 None."""
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        return None
    pos, idat, width, height = 8, b"", 0, 0
    while pos + 8 <= len(data):
        size, kind = struct.unpack(">I4s", data[pos:pos + 8])
        body = data[pos + 8:pos + 8 + size]
        if kind == b"IHDR":
            width, height, depth, color, _, _, interlace = struct.unpack(">IIBBBBB", body)
            if (depth, color, interlace) != (8, 6, 0):
                return None
        elif kind == b"IDAT":
            idat += body
        pos += 12 + size
    raw, stride = zlib.decompress(idat), width * 4
    rows: list[bytearray] = []
    prev = bytearray(stride)
    for y in range(height):
        start = y * (stride + 1)
        mode, cur = raw[start], bytearray(raw[start + 1:start + 1 + stride])
        for i in range(stride if mode else 0):
            left, up = (cur[i - 4] if i > 3 else 0), prev[i]
            if mode == 1:
                add = left
            elif mode == 2:
                add = up
            elif mode == 3:
                add = (left + up) >> 1
            else:
                corner = prev[i - 4] if i > 3 else 0
                near = left + up - corner
                a, b, c = abs(near - left), abs(near - up), abs(near - corner)
                add = left if a <= b and a <= c else up if b <= c else corner
            cur[i] = (cur[i] + add) & 255
        rows.append(cur)
        prev = cur
    return rows


def _badge(grade: int) -> str:
    """강화 단계의 배지 색. 여러 단계가 나오는 팩은 가장 높은 단계의 배지가 맨 앞에 있다."""
    return "무지개" if grade >= 11 else "금" if grade >= 8 else "은"


def _read_badge(rows: list[bytearray]) -> str | None:
    pixels = [rows[y][x * 4:x * 4 + 3] for y in range(118, 146) for x in range(158, 204)]
    gold = sum(r > 170 and g > 130 and b < 110 and r - b > 90 for r, g, b in pixels) / len(pixels)
    blue = sum(b > 200 and b - r > 25 for r, g, b in pixels) / len(pixels)
    grey = sum(max(p) - min(p) < 22 and 120 < p[0] < 235 for p in pixels) / len(pixels)
    return "금" if gold > .22 else "무지개" if blue > .12 else "은" if grey > .4 else None


def read_pack(data: bytes) -> Mark:
    """팩 사진에 찍힌 숫자와 배지. 숫자가 없거나(ALL 팩) 또렷하지 않으면 숫자는 None."""
    rows = _png_rows(data)
    if rows is None or len(rows) != 336 or len(rows[0]) != 210 * 4:
        return None, None
    return _read_number(rows), _read_badge(rows)


def _read_number(rows: list[bytearray]) -> int | None:
    def white(x: int, y: int) -> bool:
        return min(rows[y][x * 4:x * 4 + 3]) > 170

    text, run = "", []
    for x in range(130, 207):
        ys = [y for y in range(255, 288) if x < 206 and white(x, y)]
        if ys:
            run.append((x, ys[0], ys[-1]))
            continue
        if run:
            x0, x1, top, bottom = run[0][0], run[-1][0], min(r[1] for r in run), max(r[2] for r in run)
            run = []
            if bottom - top < 12:
                continue  # 잡티
            cell, bits = (bottom - top + 1) / _ROWS, 0
            x_from = x0 - (cell * _COLS - (x1 - x0 + 1)) / 2
            for r in range(_ROWS):
                for c in range(_COLS):
                    px, py = round(x_from + (c + .5) * cell - .5), min(round(top + (r + .5) * cell - .5), bottom)
                    bits = bits << 1 | (x0 <= px <= x1 and white(px, py))
            diff, digit = min(((bits ^ shape).bit_count(), d) for d, shape in _DIGITS.items())
            if diff > 14:
                return None
            text += digit
    return int(text) if text else None


def _name_mark(name: str) -> Mark | None:
    if m := _TOP_RE.search(name):
        return int(m.group(1)), _badge(int(re.findall(r"(\d+)강", name)[-1]))
    return (None, _badge(int(m.group(1)))) if (m := _SET_RE.search(name)) else None


def match_boxes(boxes: list[list[str]], marks: dict[int, Mark]) -> dict[str, int]:
    """상자별 결과 이름(적힌 순서)과 {사진 번호: 찍힌 숫자·배지}를 맞춘 {이름: 사진 번호}."""
    todo = []
    for names in boxes:
        packs = [(n, mark) for n in names if (mark := _name_mark(n))]
        tops = Counter(mark for _, mark in packs if mark[0])
        if tops:
            todo.append((packs, tops))
    found: dict[str, int] = {}
    used: set[int] = set()

    def spots(tops: Counter[Mark], width: int) -> list[range]:
        """그 상자의 숫자가 모두 들어 있고 아직 비어 있는, 폭이 width인 번호 구간들."""
        spans = [range(i, i + width) for i, mark in sorted(marks.items()) if mark in tops]
        return [r for r in spans if marks.get(r[-1]) in tops and not used & set(r) and not tops - Counter(marks.get(i) for i in r)]

    def place(packs: list[tuple[str, Mark]], span: range) -> None:
        for name, mark in packs:
            if mark[0]:
                found[name] = next(i for i in span if marks.get(i) == mark and i not in used)
                used.add(found[name])

    # 번호가 빈틈없이 이어지는 상자부터 자리를 잡는다. 숫자가 같은 옆 상자의 팩을 가져가지 않게
    waiting, unsure = sorted(todo, key=lambda t: -t[1].total()), []
    for slack in range(5):
        for box in list(waiting):
            spans = spots(box[1], box[1].total() + slack)
            if spans:
                waiting.remove(box)
                if len(spans) == 1:
                    place(box[0], spans[0])
                else:
                    unsure.append((box, slack))
    for (packs, tops), slack in unsure:  # 여러 곳이면 이미 찾은 상자들과 붙어 있는 곳
        near = sorted((min((abs(i - u) for i in r for u in used), default=99), r[0], r) for r in spots(tops, tops.total() + slack))
        if near and near[0][0] <= 10 and (len(near) == 1 or near[0][0] < near[1][0]):
            place(packs, near[0][2])
    for packs, _ in todo:  # 세트는 앞뒤 팩 사이의 남는 번호
        for k, (name, mark) in enumerate(packs):
            if mark[0]:
                continue
            before, after = (found.get(packs[k - 1][0]) if k else None), (found.get(packs[k + 1][0]) if k + 1 < len(packs) else None)
            spot = before + 1 if before else after - 1 if after else None
            if spot not in used and marks.get(spot, (None, None))[1] == mark[1]:
                found[name] = spot
                used.add(spot)
    return found


def find_pack_art(items: dict[str, Any], products: list[dict[str, Any]], known: dict[str, str | None], http: httpx.Client) -> dict[str, str | None]:
    """상자 결과 팩의 {이름: 사진 주소}. 못 찾은 이름은 None으로 남겨, 새 이름이 생길 때만 다시 훑는다."""
    boxes = [list(dict.fromkeys(strip_slot_prefix(s) for s in items[k].get("sub_items") or [])) for k in sorted(items)]
    names = [n for box in boxes for n in box if _name_mark(n)]
    if all(n in known for n in names):
        return {n: known[n] for n in names}
    ids = {int(m) for p in products for c in p.get("components") or [] for m in _ART_ID_RE.findall(c.get("image") or "")}
    if not ids:
        return dict.fromkeys(names)
    recent = [i for i in ids if i > max(ids) - 200]  # 지난달까지 파는 옛 팩은 뺀다
    marks: dict[int, Mark] = {}
    for i in range(min(recent) - 40, max(recent) + 11):
        resp = http.get(ART_URL.format(i))
        if resp.status_code == 200:
            marks[i] = read_pack(resp.content)
    found = match_boxes(boxes, marks)
    return {n: ART_URL.format(found[n]) if n in found else None for n in names}
