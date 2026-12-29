"""본편 소리: Rising Forest(124.005 BPM)를 마디 경계에서 이어붙이고 합성 효과음을 얹는다 → audio/raw.wav (master.sh가 −14 LUFS로)
효과음 합성 함수는 sting/audio/build.py의 것을 그대로 쓴다."""
import json, subprocess, sys
from pathlib import Path

import numpy as np
from scipy.io import wavfile

HERE = Path(__file__).parent
STING = HERE.parents[1] / "sting/audio"
sys.path.insert(0, str(STING))
import build as fx  # noqa: E402

SR, BEAT = 48000, 60 / 124.005
N = fx.N = round(SR * (108 * BEAT))
T = lambda b: b * BEAT
# [영상 시작 박, 길이(박), 곡 시작초]. 곡의 드롭 첫 킥 15.50초·46.47초가 영상의 16박·88박에 온다
CUTS = [(0, 12, 36.79), (12, 4, 13.56), (16, 32, 15.50), (48, 28, 54.21), (76, 12, 40.66), (88, 12, 46.47), (100, 8, 77.43)]
FADE = round(.012 * SR)


def music():
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(STING / "rising-forest.mp3"), "-ar", str(SR), "-ac", "2", "-f", "f32le", "-"], capture_output=True, check=True).stdout
    src, out = np.frombuffer(raw, np.float32).reshape(-1, 2).astype(np.float64), np.zeros((N, 2))
    for b, n, t in CUTS:  # 이음매마다 12 ms 겹쳐 녹인다
        i, j, ln = round(T(b) * SR), round(t * SR), round(T(n) * SR)
        pre = min(FADE, i, j)
        seg = src[j - pre:j + ln].copy(); up = np.linspace(0, 1, pre) if pre else np.ones(0)
        seg[:pre] *= up[:, None]; out[i - pre:i] *= (1 - up)[:, None]
        seg = seg[:N - (i - pre)]; out[i - pre:i - pre + len(seg)] += seg
    return out


def main():
    mus, sfx = music(), np.zeros((N, 2))
    put = lambda sig, b, g, pan=0.0, pre=0.0: fx.place(sfx, sig, T(b) - pre, g, pan)
    seed = 0
    for name in ("type1", "type2", "type3", "type4", "card"):  # 글자가 실제로 바뀐 프레임마다 키 소리
        last = None
        for f, x, *_ in json.loads((HERE.parent / f"src/caret/{name}.json").read_text()):
            if last is not None and x > last + .5: fx.place(sfx, fx.key(seed), f / 60, .10 if name == "type1" else .07, .15 * np.sin(seed)); seed += 1
            last = x
    for b in (8, 27.6, 36.2, 45.4): put(fx.click(), b, .4, .1)                          # 보내기
    for b in (12.8, 14.3, 40.6, 50.3, 52, 53.6, 60.6, 63.2, 69): put(fx.click(), b, .3, .15)     # 커서 클릭
    for b, g, pan in ((8.6, .16, 0), (15.3, .16, -.2), (24.2, .2, .2), (41.8, .22, .3), (54, .2, 0), (64, .16, 0), (83.7, .18, 0), (92.3, .24, 0), (96.2, .3, .2), (105.4, .14, 0)): put(fx.whoosh(), b, g, pan, .55)
    for b in (16, 88): put(fx.impact(), b, .55); put(fx.whoosh(), b, .26, 0, .55)
    for b in (36.75, 42.6, 69.6): put(fx.hit(), b, .3)
    for i, b in enumerate((17.5, 17.75, 18, 18.25, 18.5, 18.75, 19, 19.25, 19.5, 19.75)): put(fx.hit(), b, .1, .4 * np.sin(i * 2.1)); put(fx.click(), b, .12, .4 * np.sin(i * 2.1))  # 피치에 떨어지는 선수(Film.jsx의 land와 같은 박)
    for i, b in enumerate((70.1, 70.4, 70.6, 70.7, 71, 71.1, 71.3, 71.4, 71.5, 71.6, 71.8)): put(fx.click(), b, .12, .5 * np.sin(i * 1.7))  # 일어서는 선수
    for b in (89, 90, 90.5, 91, 91.5): put(fx.hit(), b, .3); put(fx.click(), b, .2)      # 포스터 그림체가 바뀌는 박
    for i in range(5): put(fx.key(90 + i), 92.2 + i * .09, .22, (i - 2) * .25)          # 포스터 6장 펼침
    for i in range(3): put(fx.key(60 + i), 60.65 + i * .07, .2, .1)                         # + 메뉴 방울 3개
    put(fx.shimmer(), 105.5, .05)
    env = np.ones(N)
    for b in (8, 16, 36.75, 42.6, 69.6, 88):  # 효과음 자리에서 음악을 2 dB 누른다
        i, w = round(T(b) * SR), round(.25 * SR); k = np.arange(max(0, i - w), min(N, i + w)); env[k] *= 1 - .2 * np.exp(-np.abs(k - i) / (.08 * SR))
    tail = round(2.2 * SR); env[-tail:] *= np.linspace(1, 0, tail) ** 1.5
    mix = mus * env[:, None] * .8 + sfx
    mix[:round(.02 * SR)] *= np.linspace(0, 1, round(.02 * SR))[:, None]
    peak = np.abs(mix).max(); assert peak > .1, "소리가 비었다"
    wavfile.write(HERE / "raw.wav", SR, (mix / max(1, peak) * .98).astype(np.float32)); print("raw.wav", round(N / SR, 3), "s, peak", round(peak, 2))


main()
