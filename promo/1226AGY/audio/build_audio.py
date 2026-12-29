import os
import subprocess
import numpy as np
from scipy.signal import butter, sosfilt
from scipy.io import wavfile

SR = 48000
DUR = 48.0
N = int(SR * DUR)
BPM = 120.0
BEAT = 60.0 / BPM  # 0.500s
BAR = BEAT * 4     # 2.000s

OUT_DIR = "/Users/junmin/fco-meta/promo/1226AGY/public/audio"
WORK_DIR = "/Users/junmin/fco-meta/promo/1226AGY/audio"
os.makedirs(OUT_DIR, exist_ok=True)
os.makedirs(WORK_DIR, exist_ok=True)

rng = np.random.default_rng(1226)
L = np.zeros(N, dtype=np.float64)
R = np.zeros(N, dtype=np.float64)


def add_stereo(buf_l, buf_r, start_sec, gain=1.0):
    i0 = int(round(start_sec * SR))
    if i0 >= N:
        return
    if i0 < 0:
        buf_l = buf_l[-i0:]
        buf_r = buf_r[-i0:]
        i0 = 0
    m = min(len(buf_l), N - i0)
    if m <= 0:
        return
    L[i0:i0 + m] += buf_l[:m] * gain
    R[i0:i0 + m] += buf_r[:m] * gain


def add_mono(sig, start_sec, gain=1.0, pan=0.0):
    # pan: -1 (left) .. +1 (right)
    gl = gain * np.cos((pan + 1.0) * np.pi / 4.0) * np.sqrt(2.0) * 0.7071
    gr = gain * np.sin((pan + 1.0) * np.pi / 4.0) * np.sqrt(2.0) * 0.7071
    add_stereo(sig * gl, sig * gr, start_sec, 1.0)


def lp(sig, cutoff, order=3):
    sos = butter(order, min(cutoff, SR * 0.45) / (SR / 2), btype="low", output="sos")
    return sosfilt(sos, sig)


def hp(sig, cutoff, order=2):
    sos = butter(order, max(cutoff, 15.0) / (SR / 2), btype="high", output="sos")
    return sosfilt(sos, sig)


def bp(sig, f1, f2, order=2):
    sos = butter(order, [max(f1, 20.0) / (SR / 2), min(f2, SR * 0.45) / (SR / 2)], btype="band", output="sos")
    return sosfilt(sos, sig)


def midi_hz(m):
    return 440.0 * (2.0 ** ((m - 69.0) / 12.0))


# ---- Synthesis primitives ----
def make_kick(amp=0.85, dur=0.28, f_start=145.0, f_end=44.0):
    n = int(SR * dur)
    t = np.arange(n) / SR
    freq = f_end + (f_start - f_end) * np.exp(-t * 28.0)
    phase = 2.0 * np.pi * np.cumsum(freq) / SR
    body = np.sin(phase) * np.exp(-t * 11.5)
    click = bp(rng.standard_normal(n), 1400, 5000) * np.exp(-t * 140.0) * 0.14
    s = np.tanh((body + click) * 1.45) * amp
    s *= np.minimum(1.0, t / 0.002)
    return s


def make_clap(amp=0.35, dur=0.17):
    n = int(SR * dur)
    t = np.arange(n) / SR
    noise = bp(rng.standard_normal(n), 1100, 4800)
    env = (
        np.exp(-t * 26.0)
        + 0.45 * np.exp(-np.maximum(0.0, t - 0.009) * 32.0) * (t >= 0.009)
        + 0.30 * np.exp(-np.maximum(0.0, t - 0.018) * 38.0) * (t >= 0.018)
    )
    snap = np.sin(2 * np.pi * 195 * t) * np.exp(-t * 50.0) * 0.25
    return (noise * env * 0.65 + snap) * amp


def make_hat(amp=0.16, dur=0.055, cutoff=7800):
    n = int(SR * dur)
    t = np.arange(n) / SR
    s = hp(rng.standard_normal(n), cutoff) * np.exp(-t * 68.0)
    s *= np.minimum(1.0, t / 0.001)
    return s * amp


def make_sub_drop(amp=0.72, dur=1.1, f_start=96.0, f_end=34.0):
    n = int(SR * dur)
    t = np.arange(n) / SR
    freq = f_end + (f_start - f_end) * np.exp(-t * 6.5)
    phase = 2.0 * np.pi * np.cumsum(freq) / SR
    body = np.sin(phase) + 0.20 * np.sin(2 * phase)
    env = np.minimum(1.0, t / 0.006) * np.exp(-t * 3.1)
    return np.tanh(body * env * 1.25) * amp


def make_ui_click(amp=0.28, pitch=1550.0):
    n = int(SR * 0.055)
    t = np.arange(n) / SR
    tone = np.sin(2 * np.pi * pitch * np.exp(-t * 24) * t) * np.exp(-t * 95)
    tick = hp(rng.standard_normal(n), 2800) * np.exp(-t * 220) * 0.55
    return (tone * 0.75 + tick) * amp


def make_key_clack(amp=0.18, seed_shift=0):
    n = int(SR * 0.04)
    t = np.arange(n) / SR
    local_rng = np.random.default_rng(5000 + seed_shift)
    f0 = 2400 + local_rng.uniform(-450, 550)
    body = bp(local_rng.standard_normal(n), f0 * 0.55, f0 * 1.6) * np.exp(-t * 185)
    thump = np.sin(2 * np.pi * (190 + local_rng.uniform(-25, 35)) * t) * np.exp(-t * 140) * 0.45
    return (body + thump) * amp


def make_whoosh(dur=0.28, f_low=260, f_high=3200, amp=0.24, reverse=False):
    n = int(SR * dur)
    t = np.arange(n) / SR
    noise_l = rng.standard_normal(n)
    noise_r = rng.standard_normal(n)
    out_l = np.zeros(n)
    out_r = np.zeros(n)
    chunks = 28
    cs = n // chunks
    for i in range(chunks):
        a = i * cs
        b = n if i == chunks - 1 else (i + 1) * cs
        u = i / max(1, chunks - 1)
        if reverse:
            u = 1.0 - u
        fc = f_low * ((f_high / f_low) ** u)
        seg_l = bp(noise_l[a:b], fc * 0.65, fc * 1.45)
        seg_r = bp(noise_r[a:b], fc * 0.72, fc * 1.55)
        out_l[a:b] = seg_l
        out_r[a:b] = seg_r
    env = np.sin(np.pi * np.clip(t / dur, 0, 1)) ** 1.4
    if not reverse:
        env = env * (0.4 + 0.6 * np.exp(-((t / dur - 0.68) ** 2) / 0.08))
    return out_l * env * amp, out_r * env * amp


def make_riser(dur=2.0, f_start=180, f_end=4800, amp=0.22):
    n = int(SR * dur)
    t = np.arange(n) / SR
    u = t / dur
    freq = f_start * ((f_end / f_start) ** (u ** 1.55))
    phase = 2 * np.pi * np.cumsum(freq) / SR
    tonal = np.sin(phase) * 0.35 + np.sin(phase * 1.006) * 0.30
    noise = hp(rng.standard_normal(n), 800) * 0.35
    env = (u ** 2.2) * np.minimum(1.0, (dur - t) / 0.03)
    return (tonal + noise) * env * amp * 0.9, (np.roll(tonal, 35) + hp(rng.standard_normal(n), 950) * 0.35) * env * amp * 0.9


def make_chime(notes=(77, 80, 84), dur=1.4, amp=0.20):
    n = int(SR * dur)
    t = np.arange(n) / SR
    sig_l = np.zeros(n)
    sig_r = np.zeros(n)
    for i, m in enumerate(notes):
        f = midi_hz(m)
        env = np.minimum(1.0, t / 0.006) * np.exp(-t * (2.6 + i * 0.3))
        v = (np.sin(2 * np.pi * f * t) + 0.25 * np.sin(2 * np.pi * f * 2 * t) * np.exp(-t * 6)) * env
        pan = -0.35 + 0.35 * i
        sig_l += v * (0.5 - pan * 0.35)
        sig_r += v * (0.5 + pan * 0.35)
    return sig_l * amp, sig_r * amp


def make_shimmer_chord(notes=(53, 60, 63, 67, 68, 72), dur=4.8, amp=0.24):
    n = int(SR * dur)
    t = np.arange(n) / SR
    sig_l = np.zeros(n)
    sig_r = np.zeros(n)
    for idx, m in enumerate(notes):
        f = midi_hz(m)
        det = 1.0 + (idx % 3 - 1) * 0.0028
        vl = np.sin(2 * np.pi * f * det * t) + 0.28 * np.sin(2 * np.pi * f * 2.0 * t) * np.exp(-t * 1.4)
        vr = np.sin(2 * np.pi * f * (2.0 - det) * t) + 0.28 * np.sin(2 * np.pi * f * 2.003 * t) * np.exp(-t * 1.4)
        sig_l += vl
        sig_r += vr
    sig_l = lp(sig_l / len(notes), 2600)
    sig_r = lp(sig_r / len(notes), 2600)
    env = np.minimum(1.0, t / 0.08) * np.exp(-t * 0.72) * np.minimum(1.0, (dur - t) / 0.25)
    return sig_l * env * amp, sig_r * env * amp


def make_bass_note(midi, dur, cutoff=560, amp=0.34):
    n = int(SR * dur)
    t = np.arange(n) / SR
    f = midi_hz(midi)
    saw = 2.0 * ((f * t) % 1.0) - 1.0
    sub = np.sin(2 * np.pi * f * t)
    raw = 0.62 * sub + 0.38 * saw
    flt = lp(raw, cutoff, order=3)
    env = np.minimum(1.0, t / 0.008) * np.exp(-t * 3.8) * np.minimum(1.0, (dur - t) / 0.015)
    return np.tanh(flt * 1.35) * env * amp


def make_pluck(midi, dur=0.22, amp=0.13):
    n = int(SR * dur)
    t = np.arange(n) / SR
    f = midi_hz(midi)
    raw = np.sin(2 * np.pi * f * t) + 0.45 * np.sin(2 * np.pi * f * 2 * t) * np.exp(-t * 22)
    env = np.minimum(1.0, t / 0.004) * np.exp(-t * 16.0)
    return raw * env * amp


# ---- 1. Musical Bed (120 BPM, Key of F minor) ----
# Chord progression: Fm (41), Db (37), Ab (44), Eb (39) — 2 bars each
CHORDS_ROOT = [41, 37, 44, 39]
CHORD_VOICINGS = [
    [53, 56, 60, 63, 67], # Fm9
    [49, 53, 56, 60, 63], # Dbmaj9
    [56, 60, 63, 67, 70], # Abmaj9
    [51, 55, 58, 62, 65], # Ebmaj9
]
ARP_PATTERNS = [
    [65, 68, 72, 75, 72, 68, 67, 72],
    [61, 65, 68, 72, 68, 65, 63, 68],
    [68, 72, 75, 79, 75, 72, 70, 75],
    [63, 67, 70, 74, 70, 67, 65, 70],
]

# Act 0 atmospheric obsidian pad + sub pulse (0.0 .. 4.0)
p_l, p_r = make_shimmer_chord([41, 53, 56, 60, 63, 67], dur=4.3, amp=0.22)
env_act0 = np.linspace(0.35, 1.0, len(p_l))
add_stereo(p_l * env_act0, p_r * env_act0, 0.0, 1.0)
add_mono(make_sub_drop(amp=0.65, dur=1.4, f_start=88, f_end=34), 0.0)
r_l, r_r = make_riser(dur=2.0, f_start=160, f_end=3400, amp=0.17)
add_stereo(r_l, r_r, 2.0, 1.0)

# Prepare sidechain envelope for kick ducking across 4.0 .. 43.0
kick_times = []
t_cur = 4.0
while t_cur < 43.0:
    # Brief tension pull before 39.0 hero drop (drop kick on 38.0 and 38.5)
    if not (38.0 <= t_cur < 39.0):
        kick_times.append(t_cur)
    t_cur += BEAT

kick_snd = make_kick(amp=0.78)
clap_snd = make_clap(amp=0.26)
hat_closed = make_hat(amp=0.11, dur=0.048, cutoff=8200)
hat_off = make_hat(amp=0.15, dur=0.078, cutoff=6800)

bed_l = np.zeros(N, dtype=np.float64)
bed_r = np.zeros(N, dtype=np.float64)


def add_bed_mono(sig, start_sec, gain=1.0, pan=0.0):
    i0 = int(round(start_sec * SR))
    if i0 < 0 or i0 >= N:
        return
    m = min(len(sig), N - i0)
    gl = gain * np.cos((pan + 1.0) * np.pi / 4.0) * np.sqrt(2.0) * 0.7071
    gr = gain * np.sin((pan + 1.0) * np.pi / 4.0) * np.sqrt(2.0) * 0.7071
    bed_l[i0:i0 + m] += sig[:m] * gl
    bed_r[i0:i0 + m] += sig[:m] * gr


def add_bed_stereo(sl, sr, start_sec, gain=1.0):
    i0 = int(round(start_sec * SR))
    if i0 < 0 or i0 >= N:
        return
    m = min(len(sl), N - i0)
    bed_l[i0:i0 + m] += sl[:m] * gain
    bed_r[i0:i0 + m] += sr[:m] * gain


# Add warm chord pads per 2 bars (4.0s .. 43.0s)
bar_t = 4.0
chord_idx = 0
while bar_t < 42.9:
    cdur = min(4.0, 43.0 - bar_t)
    c_notes = CHORD_VOICINGS[chord_idx % 4]
    amp_pad = 0.14 if bar_t < 24.0 else (0.17 if bar_t < 39.0 else 0.24)
    sl, sr = make_shimmer_chord(c_notes, dur=cdur + 0.15, amp=amp_pad)
    add_bed_stereo(sl, sr, bar_t, 1.0)
    bar_t += 4.0
    chord_idx += 1

# Rolling 8th-note bass + glassy arpeggio
t_cur = 4.0
step = 0
while t_cur < 43.0:
    if not (38.25 <= t_cur < 39.0):
        c_i = int((t_cur - 4.0) // 4.0) % 4
        root = CHORDS_ROOT[c_i]
        is_off = (step % 2 == 1)
        note = root if not is_off else (root + 12 if step % 4 == 3 else root)
        cutoff = 420 if t_cur < 11.0 else (640 if t_cur < 24.0 else (820 if t_cur < 39.0 else 960))
        b_amp = 0.26 if t_cur < 11.0 else 0.30
        add_bed_mono(make_bass_note(note, 0.24, cutoff=cutoff, amp=b_amp), t_cur)

        # Arpeggio enters Act 2 (11.0s), lifts an octave in Act 3 (24.0s)
        if t_cur >= 11.0 and t_cur < 38.25:
            arp_note = ARP_PATTERNS[c_i][step % 8]
            if t_cur >= 24.0:
                arp_note += 12 if (step % 3 == 0) else 0
            pan = -0.35 if (step % 2 == 0) else 0.35
            a_amp = 0.085 if t_cur < 24.0 else 0.10
            add_bed_mono(make_pluck(arp_note, dur=0.22, amp=a_amp), t_cur, pan=pan)
    t_cur += 0.25
    step += 1

# Sidechain ducking curve on musical bed from kicks
duck = np.ones(N, dtype=np.float64)
duck_len = int(SR * 0.24)
duck_curve = 1.0 - 0.62 * np.exp(-np.arange(duck_len) / (SR * 0.068))
for kt in kick_times:
    i0 = int(round(kt * SR))
    m = min(duck_len, N - i0)
    duck[i0:i0 + m] = np.minimum(duck[i0:i0 + m], duck_curve[:m])

L += bed_l * duck
R += bed_r * duck

# Drums
for kt in kick_times:
    g = 0.72 if kt < 11.0 else (0.90 if kt >= 39.0 else 0.84)
    add_mono(kick_snd, kt, gain=g)

# Offbeat hats + subtle 16th pulse
t_cur = 4.0
six = 0
while t_cur < 42.9:
    if not (38.5 <= t_cur < 39.0):
        pos = six % 4
        if pos == 2:
            add_mono(hat_off, t_cur, gain=0.95 if t_cur >= 11.0 else 0.55, pan=0.14)
        elif pos in (1, 3) and t_cur >= 11.0:
            add_mono(hat_closed, t_cur, gain=0.45 if t_cur < 24.0 else 0.62, pan=-0.16 if pos == 1 else 0.18)
    t_cur += 0.125
    six += 1

# Tight clap/snare on beats 2 & 4 starting Act 2 (11.0s)
t_cur = 11.5
while t_cur < 38.0:
    add_mono(clap_snd, t_cur, gain=0.92, pan=0.0)
    t_cur += 1.0

# Act 4-1 snare build-up (37.0 .. 38.85) + crisp riser into 39.0 climax
for i in range(7):
    add_mono(clap_snd, 37.0 + i * 0.25, gain=0.45 + i * 0.08)
for i in range(6):
    add_mono(clap_snd, 38.35 + i * 0.09, gain=0.50 + i * 0.07)
r2_l, r2_r = make_riser(dur=1.45, f_start=260, f_end=5600, amp=0.22)
add_stereo(r2_l, r2_r, 37.55, 1.0)

# Act 4-2 climax hero chord (39.0 .. 43.0)
hc_l, hc_r = make_shimmer_chord([41, 53, 60, 65, 68, 72, 77], dur=4.1, amp=0.28)
add_stereo(hc_l, hc_r, 39.0, 1.0)
# Beat back on 39.5..42.5 clap
for ct in (39.5, 40.5, 41.5, 42.5):
    add_mono(clap_snd, ct, gain=0.95)

# Act 5 warm resolve & fade tail (43.0 .. 48.0)
res_l, res_r = make_shimmer_chord([41, 53, 60, 63, 67, 68, 72], dur=4.8, amp=0.28)
add_stereo(res_l, res_r, 43.0, 1.0)
add_mono(make_sub_drop(amp=0.52, dur=2.2, f_start=72, f_end=34), 43.0)

# ---- 2. Frame-Exact Tactile Foley SFX (J-Cut -0.033s before transitions) ----
# Act 0
add_mono(make_ui_click(amp=0.30, pitch=1250), 1.00)
for i, dt in enumerate([0.00, 0.07, 0.14, 0.22, 0.28, 0.36, 0.43, 0.51]):
    add_mono(make_key_clack(amp=0.20, seed_shift=i), 2.00 + dt, pan=-0.12 + 0.03 * i)
wl, wr = make_whoosh(dur=0.26, f_low=300, f_high=3600, amp=0.26)
add_stereo(wl, wr, 3.82)

# Act 1 (4.0..11.0): import
for i, dt in enumerate([0.42, 0.50, 0.58, 0.67, 0.75, 0.84, 1.85, 1.94, 2.02, 2.11]):
    add_mono(make_key_clack(amp=0.18, seed_shift=20 + i), 4.0 + dt, pan=0.18)
add_mono(make_ui_click(amp=0.32, pitch=1680), 6.95, pan=0.18)
wl, wr = make_whoosh(dur=0.24, f_low=280, f_high=2800, amp=0.22)
add_stereo(wl, wr, 7.42)
add_mono(make_sub_drop(amp=0.68, dur=0.95, f_start=92, f_end=36), 7.55)
cl, cr = make_chime((72, 77, 80, 84), dur=1.2, amp=0.16)
add_stereo(cl, cr, 7.55)

# Act 2-1 (11.0..16.5): build
wl, wr = make_whoosh(dur=0.24, f_low=260, f_high=3100, amp=0.22)
add_stereo(wl, wr, 10.95)
for i, dt in enumerate([0.40, 0.49, 0.57, 0.66, 0.74, 0.83, 0.92, 1.01]):
    add_mono(make_key_clack(amp=0.15, seed_shift=50 + i), 11.0 + dt, pan=0.20)
add_mono(make_ui_click(amp=0.30, pitch=1580), 13.40, pan=0.20)
add_mono(make_sub_drop(amp=0.64, dur=0.85, f_start=98, f_end=38), 14.10)
cl, cr = make_chime((77, 80, 84), dur=1.1, amp=0.15)
add_stereo(cl, cr, 14.10)

# Act 2-2 (16.5..21.0): RM swap
wl, wr = make_whoosh(dur=0.22, f_low=320, f_high=3400, amp=0.23)
add_stereo(wl, wr, 16.45)
add_mono(make_ui_click(amp=0.28, pitch=1720), 17.60, pan=0.16)
wl, wr = make_whoosh(dur=0.18, f_low=450, f_high=4000, amp=0.20)
add_stereo(wl, wr, 18.55)
add_mono(make_ui_click(amp=0.36, pitch=2050), 18.70, pan=-0.10)
add_mono(make_sub_drop(amp=0.52, dur=0.55, f_start=86, f_end=40), 18.70)

# Act 2-3 (21.0..24.0): compare modal
wl, wr = make_whoosh(dur=0.20, f_low=280, f_high=2600, amp=0.20)
add_stereo(wl, wr, 20.95)
add_mono(make_ui_click(amp=0.30, pitch=1420), 21.15)
for dt in (21.80, 22.30, 22.80, 23.30):
    add_mono(make_ui_click(amp=0.14, pitch=2200), dt, pan=0.05)

# Act 3-1 (24.0..28.5): meta + chip ask
wl, wr = make_whoosh(dur=0.24, f_low=300, f_high=3500, amp=0.22)
add_stereo(wl, wr, 23.95)
add_mono(make_ui_click(amp=0.32, pitch=1820), 24.80, pan=0.15)
cl, cr = make_chime((75, 79, 82), dur=0.9, amp=0.13)
add_stereo(cl, cr, 26.00)

# Act 3-2 (28.5..35.0): AI coaching
wl, wr = make_whoosh(dur=0.24, f_low=260, f_high=3300, amp=0.23)
add_stereo(wl, wr, 28.45)
add_mono(make_ui_click(amp=0.34, pitch=1640), 29.90, pan=-0.12)
for i in range(6):
    add_mono(make_ui_click(amp=0.12, pitch=1950 + i * 110), 30.55 + i * 0.14, pan=0.18)
add_mono(make_sub_drop(amp=0.60, dur=0.80, f_start=90, f_end=36), 31.50)
cl, cr = make_chime((72, 75, 80, 84), dur=1.0, amp=0.14)
add_stereo(cl, cr, 31.50)

# Act 4-1 (35.0..39.0): poster montage
wl, wr = make_whoosh(dur=0.24, f_low=300, f_high=3600, amp=0.22)
add_stereo(wl, wr, 34.95)
for i in range(6):
    add_mono(make_ui_click(amp=0.22, pitch=1500 + (i % 3) * 180), 36.00 + i * 0.25, pan=-0.2 + 0.08 * i)
add_mono(make_ui_click(amp=0.36, pitch=1980), 38.40)

# Act 4-2 (39.0..43.0): Starting XI Hero drop
add_mono(make_sub_drop(amp=0.85, dur=1.5, f_start=105, f_end=32), 39.00)
cl, cr = make_chime((72, 77, 80, 84, 89), dur=2.2, amp=0.20)
add_stereo(cl, cr, 39.00)
wl, wr = make_whoosh(dur=0.45, f_low=600, f_high=5400, amp=0.16)
add_stereo(wl, wr, 40.30)

# Act 5 (43.0..48.0): clean outro
wl, wr = make_whoosh(dur=0.30, f_low=240, f_high=2400, amp=0.18, reverse=True)
add_stereo(wl, wr, 42.94)
cl, cr = make_chime((77, 80, 84), dur=2.4, amp=0.15)
add_stereo(cl, cr, 43.35)

# Master safety fade-in/out & soft limiter before ffmpeg loudnorm
fade_in = np.minimum(1.0, np.arange(N) / (SR * 0.01))
fade_out = np.minimum(1.0, np.maximum(0.0, (N - np.arange(N)) / (SR * 0.35)))
L = np.tanh(L * fade_in * fade_out * 0.92)
R = np.tanh(R * fade_in * fade_out * 0.92)

raw_wav = os.path.join(WORK_DIR, "raw_mix.wav")
stereo = np.stack([L, R], axis=1)
stereo_i16 = np.clip(stereo * 32767.0, -32767, 32767).astype(np.int16)
wavfile.write(raw_wav, SR, stereo_i16)
print(f"WROTE RAW MIX: {raw_wav} ({os.path.getsize(raw_wav)/1024/1024:.2f} MB)")

# Normalize with ffmpeg loudnorm -> -14 LUFS, TP -1.0 dBTP
master_wav = os.path.join(OUT_DIR, "master.wav")
subprocess.run(
    [
        "ffmpeg", "-y", "-v", "error",
        "-i", raw_wav,
        "-af", "highpass=f=28,loudnorm=I=-14:TP=-1.0:LRA=9",
        "-ar", "48000",
        "-ac", "2",
        "-t", "48.00",
        master_wav,
    ],
    check=True,
)
print(f"WROTE MASTER: {master_wav} ({os.path.getsize(master_wav)/1024/1024:.2f} MB)")

# Verify volume & loudness
stats = subprocess.run(
    ["ffmpeg", "-i", master_wav, "-af", "volumedetect,ebur128=framelog=quiet", "-f", "null", "-"],
    capture_output=True, text=True
).stderr
for line in stats.splitlines():
    if any(k in line for k in ("mean_volume", "max_volume", "I:", "LRA:", "Threshold:")):
        print(" ", line.strip())
