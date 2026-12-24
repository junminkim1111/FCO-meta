"""FCLM 스팅 사운드: Rising Forest(Mixkit #471, 124.005 BPM) 클립 + 합성 효과음 → mix.wav (12.075 s, 48 kHz stereo).

곡의 드롭 첫 킥은 46.466 s. 영상의 드롭은 2.467 s(5박) → 곡 43.999 s부터 자른다.
마스터링(−14 LUFS, −1 dBTP, 끝 60 ms 페이드)은 master.sh에서 ffmpeg loudnorm 2패스로 한다.
"""
import subprocess

import numpy as np
from scipy.io import wavfile
from scipy.signal import butter, sosfilt

SR, DUR, START = 48000, 12.075, 46.466 - 2.467
N = round(SR * DUR)
FPS = 30000 / 1001
rng = np.random.default_rng(7)  # 고정 시드: 매번 같은 소리


def load_music():
    raw = subprocess.run(["ffmpeg", "-v", "error", "-ss", f"{START:.4f}", "-t", f"{DUR}", "-i", "rising-forest.mp3",
                          "-ar", str(SR), "-ac", "2", "-f", "f32le", "-"], capture_output=True, check=True).stdout
    m = np.frombuffer(raw, np.float32).reshape(-1, 2).astype(np.float64)
    out = np.zeros((N, 2)); out[:min(N, len(m))] = m[:N]
    return out


def env_ad(n, a, d, curve=4.0):
    """attack a 초 → 지수 감쇠 d 초"""
    t = np.arange(n) / SR
    up = np.clip(t / max(a, 1e-4), 0, 1) ** 2
    return up * np.exp(-np.maximum(0, t - a) * curve / d)


def place(buf, sig, t0, gain=1.0, pan=0.0):
    i = round(t0 * SR)
    if i < 0: sig, i = sig[-i:], 0
    sig = sig[:N - i]
    l, r = np.sqrt(0.5 * (1 - pan)), np.sqrt(0.5 * (1 + pan))
    buf[i:i + len(sig), 0] += sig * gain * l * 1.414
    buf[i:i + len(sig), 1] += sig * gain * r * 1.414


def bp(x, lo, hi, order=2):
    return sosfilt(butter(order, [lo, hi], "band", fs=SR, output="sos"), x)


def impact():  # 부드러운 저음 쿵
    n = int(0.9 * SR); t = np.arange(n) / SR
    f = 46 + 40 * np.exp(-t * 18)
    body = np.sin(2 * np.pi * np.cumsum(f) / SR) * env_ad(n, 0.004, 0.55)
    air = bp(rng.standard_normal(n), 200, 2500) * env_ad(n, 0.002, 0.12) * 0.12
    return body + air


def whoosh(pre=0.55, post=0.18):  # 노이즈가 차오르며 대역이 올라가는 휙 — 끝(pre 지점)이 최고점
    n = int((pre + post) * SR); t = np.arange(n) / SR
    x = rng.standard_normal(n)
    out = np.zeros(n); blk = 512
    for s in range(0, n, blk):  # 블록마다 중심 주파수를 바꾸는 대역 통과
        k = min(1, (s / SR) / pre)
        fc = 400 + 5200 * k ** 2 if s / SR <= pre else 5600 - 3000 * ((s / SR - pre) / post)
        out[s:s + blk] = bp(x[max(0, s - 2048):s + blk], fc * .55, min(fc * 1.6, SR / 2 - 100))[-len(x[s:s + blk]):]
    amp = np.where(t <= pre, (t / pre) ** 2.6, np.exp(-(t - pre) * 22))
    return out * amp


def hit():  # 전환 타격: 짧은 저음 + 밝은 노이즈 스냅
    n = int(0.6 * SR); t = np.arange(n) / SR
    low = np.sin(2 * np.pi * np.cumsum(70 + 90 * np.exp(-t * 40)) / SR) * env_ad(n, 0.002, 0.28)
    snap = bp(rng.standard_normal(n), 1800, 9000) * env_ad(n, 0.001, 0.06) * 0.5
    return low + snap


def click():  # 트랙패드 클릭
    n = int(0.05 * SR)
    tick = bp(rng.standard_normal(n), 2500, 9000) * env_ad(n, 0.0005, 0.012)
    body = np.sin(2 * np.pi * 1300 * np.arange(n) / SR) * env_ad(n, 0.0005, 0.02) * 0.4
    return tick + body


def key(seed):  # 아주 작은 키 소리
    n = int(0.03 * SR); g = np.random.default_rng(seed)
    return bp(g.standard_normal(n), 1500 + 600 * g.random(), 7000) * env_ad(n, 0.0004, 0.008)


def shimmer():  # 엔드카드 반짝임: 살짝 어긋난 고음 배음
    n = int(1.6 * SR); t = np.arange(n) / SR
    s = sum(np.sin(2 * np.pi * f * t + p) / (i + 1) for i, (f, p) in enumerate(
        [(2093, 0), (2637, 1), (3136, 2), (4186, .5), (2101, 3), (3150, 1.7)]))
    return s * env_ad(n, 0.03, 1.4, 3.0) * (0.6 + 0.4 * np.sin(2 * np.pi * 7 * t))


def typing_times():  # shots.js의 타이핑 일정과 같은 값 (f119 → f150)
    groups, t, k = [2, 3, 2, 3, 3, 2, 3, 3, 3, 3, 3], [], 119.0
    between = (150 - 119 - 0.5 * (30 - len(groups))) / (len(groups) - 1)
    for g in groups:
        for i in range(g):
            t.append(k)
            if i < g - 1: k += 0.5
        k += between
    return [f / FPS for f in t]


def main():
    mus = load_music()
    sfx = np.zeros((N, 2))
    place(sfx, impact(), 0.10, 0.55)
    for tc, g, pan in [(2.402, .32, -.2), (3.370, .28, .2), (5.305, .34, 0), (10.043, .36, 0)]:
        w = whoosh(); place(sfx, w, tc - 0.55, g, pan)
    for tc in (6.240, 8.175):
        place(sfx, hit(), tc, 0.5)
    for tc in (2.33, 3.83):
        place(sfx, click(), tc, 0.35, .15)
    for i, tc in enumerate(typing_times()):
        place(sfx, key(i), tc, 0.07, .1 * np.sin(i))
    place(sfx, shimmer(), 10.05, 0.05)
    # 효과음 자리에서 음악을 살짝 눌러 준다 (덕킹 2 dB)
    duck = np.ones(N)
    for tc in (2.402, 3.370, 5.305, 6.240, 8.175, 10.043):
        i = round(tc * SR); w = int(0.25 * SR)
        seg = 1 - 0.2 * np.exp(-np.abs(np.arange(-w, w)) / (0.08 * SR))
        a, b = max(0, i - w), min(N, i + w); duck[a:b] = np.minimum(duck[a:b], seg[a - (i - w):b - (i - w)])
    mix = mus * duck[:, None] + sfx
    mix /= max(1e-9, np.abs(mix).max()) / 0.7
    wavfile.write("mix.wav", SR, mix.astype(np.float32))
    print("mix.wav", N / SR, "s")


if __name__ == "__main__":
    main()
