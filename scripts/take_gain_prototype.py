# The full algorithm with the preferred settings:
#   levels:  10 ms block peaks; a block is clap when more than 10 % of its energy (channel sum) lies
#            above 3 kHz (2nd-order high-pass), in the block or the 2 blocks either side;
#            P_voice = level the non-clap blocks exceed for 20 ms in total (3rd-highest block peak)
#   gain:    G = -2 - max(P_voice, P_max - GR_max), GR_max = 10 dB, gain capped at +30 dB
#   limiter: ceiling -2 dBFS, 5 ms look-ahead ramp, two-stage release (fast 50 ms; slow stage
#            attack 150 ms / release 400 ms that builds up only when reduction lasts)
#   output:  TPDF dither, 16-bit FLAC (as the export)
import sys
import numpy as np
import soundfile as sf
from scipy.ndimage import minimum_filter1d, maximum_filter1d, uniform_filter1d
from scipy.signal import butter, sosfilt

src, out = sys.argv[1], sys.argv[2]
norm_out = sys.argv[3] if len(sys.argv) > 3 else None
x, rate = sf.read(src, dtype='float64', always_2d=True)
db = lambda v: 20 * np.log10(np.maximum(v, 1e-12))
TARGET, GR_MAX, G_CAP = -2.0, 10.0, 30.0
HF_EDGE, HF_SHARE, CLAP_SPREAD, BUDGET_BLOCKS = 3000, 0.10, 2, 2   # budget: 3rd-highest = index 2
CEIL = 10 ** (TARGET / 20)
print(f'{src}: {rate} Hz, {x.shape[1]} ch, {len(x)/rate:.1f} s, {sf.info(src).subtype}')

# --- levels
peak = np.abs(x).max(axis=1)
n = int(rate * 0.010)
m = len(peak) // n
blocks = db(peak[: m * n].reshape(m, n).max(axis=1))
p_max = db(peak.max())
mono = x.sum(axis=1)
hp = sosfilt(butter(2, HF_EDGE, 'highpass', fs=rate, output='sos'), mono)
share = (hp[: m * n].reshape(m, n) ** 2).sum(axis=1) / np.maximum((mono[: m * n].reshape(m, n) ** 2).sum(axis=1), 1e-20)
clap = maximum_filter1d((share > HF_SHARE).astype(np.uint8), 2 * CLAP_SPREAD + 1) > 0
voice = np.sort(blocks[~clap])[::-1]
p_voice = voice[min(BUDGET_BLOCKS, len(voice) - 1)]
g = min(G_CAP, TARGET - max(p_voice, p_max - GR_MAX))
g_peak = TARGET - p_max
print(f'P_max   {p_max:6.1f} dBFS  (at {np.argmax(peak)/rate:.2f} s)')
print(f'P_voice {p_voice:6.1f} dBFS  (3rd-highest of {len(voice)} non-clap blocks; {clap.sum()} blocks marked clap, '
      f'{np.sum(clap & (blocks > p_voice))} of them above P_voice)')
above = np.where(clap & (blocks > p_voice))[0]
if len(above):
    print('clap blocks above P_voice at', ', '.join(f'{i*0.01:.2f} s ({blocks[i]:.1f})' for i in above))
print(f'P_max - P_voice {p_max - p_voice:5.1f} dB')
print(f'G_peak (plain normalisation) {g_peak:+.1f} dB, G {g:+.1f} dB, expected max GR {g - g_peak:.1f} dB')
print('time above level:', ', '.join(f'>{l}: {np.sum(blocks > l)*0.01:.2f} s'
                                      for l in range(int(np.ceil(p_max)), int(p_voice) - 8, -2)))

# --- limiter, gain curve on 0.5 ms blocks
y = x * 10 ** (g / 20)
B = max(1, int(rate * 0.0005))
mb = -(-len(peak) // B)
yp = np.pad(np.abs(y).max(axis=1), (0, mb * B - len(peak)))
need = np.minimum(1.0, CEIL / np.maximum(yp.reshape(mb, B).max(axis=1), 1e-12))
A = 5                                                  # 5 blocks each way: 5 ms ramp
h = minimum_filter1d(need, 2 * A + 1, mode='nearest')
s = uniform_filter1d(h, 2 * A + 1, mode='nearest')
gr_fast_target = -db(s)                                # dB, >= 0
dt = 0.5                                               # ms per block
a_fast = np.exp(-dt / 50)
gr_fast = np.empty_like(gr_fast_target)
prev = 0.0
for i, v in enumerate(gr_fast_target):                 # instant attack (already ramped), 50 ms release
    prev = max(v, a_fast * prev)
    gr_fast[i] = prev
a_att, a_rel = np.exp(-dt / 150), np.exp(-dt / 400)
gr_slow = np.empty_like(gr_fast)
prev = 0.0
for i, v in enumerate(gr_fast):                        # slow stage follows the fast one
    a = a_att if v > prev else a_rel
    prev = a * prev + (1 - a) * v
    gr_slow[i] = prev
gr = np.maximum(gr_fast, gr_slow)
gain = 10 ** (-gr / 20)
gain = np.minimum(gain, np.minimum(np.roll(gain, 1), np.roll(gain, -1)))
curve = np.interp(np.arange(len(peak)), np.arange(mb) * B + B / 2, gain)
y *= curve[:, None]
assert np.abs(y).max() <= CEIL + 1e-9
grb = -db(gain)
print(f'limiter: max GR {grb.max():.1f} dB, GR > 0.5 dB for {np.sum(grb > 0.5)*dt/1000:.1f} s, '
      f'> 2 dB {np.sum(grb > 2)*dt/1000:.1f} s, > 6 dB {np.sum(grb > 6)*dt/1000:.1f} s')

rng = np.random.default_rng(1)
def to16(v):
    tpdf = (rng.random(v.shape) - rng.random(v.shape)) / 32768
    return np.clip(np.round((v + tpdf) * 32767), -32768, 32767).astype(np.int16)
sf.write(out, to16(y), rate, format='FLAC', subtype='PCM_16')
print(f'wrote {out}')
if norm_out:
    sf.write(norm_out, to16(x * 10 ** (g_peak / 20)), rate, format='FLAC', subtype='PCM_16')
    print(f'wrote {norm_out} (plain peak normalisation, for comparison)')
