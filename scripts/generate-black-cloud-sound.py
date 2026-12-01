"""Render an original jarring digital error tone; no external recordings."""
import math
import struct
import wave
from pathlib import Path

rate = 24000
duration = .22
samples = []
phase = discord_phase = 0.0
for i in range(round(rate * duration)):
    t = i / rate
    # Abrupt pitch steps, dissonant square-wave harmonics and fast gating.
    # No low vocal fundamental, breath texture or downward speech-like glide.
    pitch = (960, 1280, 960, 1120)[int(t / .04) % 4]
    phase += 2 * math.pi * pitch / rate
    discord_phase += 2 * math.pi * 1390 / rate
    square = sum(math.sin(phase * h) / h for h in (1, 3, 5, 7))
    discord = sum(math.sin(discord_phase * h) / h for h in (1, 3, 5))
    gate = 1 if int(t * 70) % 2 == 0 else .3
    raw = math.tanh(1.7 * (square + .48 * discord)) * gate
    envelope = max(0, min(1, t / .003, (duration - t) / .016))
    samples.append(round(raw * 16) / 16 * envelope)

# Match the existing effects' active level, with headroom and no hard clipping.
rms = math.sqrt(sum(s * s for s in samples) / len(samples))
gain = 10 ** (-26 / 20) / rms
samples = [s * gain for s in samples]
out = Path(__file__).resolve().parents[1] / 'public/sounds/BlackCloudDigital.wav'
with wave.open(str(out), 'wb') as audio:
    audio.setparams((1, 2, rate, 0, 'NONE', 'not compressed'))
    audio.writeframes(struct.pack(f'<{len(samples)}h', *(round(s * 32767) for s in samples)))
print(f'{out.name}: {duration}s, RMS -26 dBFS, peak {20 * math.log10(max(abs(s) for s in samples)):.1f} dBFS')
