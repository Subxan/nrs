# The app's own notification sound: python android/chime.py out.wav, then ffmpeg -i out.wav -c:a libvorbis -q:a 5 res/raw/chime.ogg
# Two bright rising calls, 1–3.5 kHz: where a phone's small speaker is loudest and the ear hears best.
import math, struct, sys, wave
RATE = 44100
CALL = [(0.00, 1046.5), (0.16, 1318.5), (0.32, 1568.0), (0.48, 2093.0)]
NOTES = [(t + start, f, 0.95 if i == 3 else 0.3) for start in (0.0, 1.25) for i, (t, f) in enumerate(CALL)]
out = [0.0] * int(RATE * 2.75)
for at, f, long in NOTES:
    for n in range(int(long * RATE)):
        t = n / RATE
        env = min(1, t / 0.004) * math.exp(-t * (3.2 if long > 0.5 else 7)) * min(1, (long - t) / 0.03)
        out[int(at * RATE) + n] += env * (math.sin(2 * math.pi * f * t) + 0.55 * math.sin(4 * math.pi * f * t) + 0.25 * math.sin(6 * math.pi * f * t))
out = [math.tanh(2.6 * x) for x in out]  # pressed together: louder at the same peak
top = max(map(abs, out))
with wave.open(sys.argv[1], 'wb') as w:
    w.setparams((1, 2, RATE, 0, 'NONE', ''))
    w.writeframes(b''.join(struct.pack('<h', int(x / top * 32000)) for x in out))
