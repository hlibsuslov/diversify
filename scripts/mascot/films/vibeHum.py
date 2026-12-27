"""Idle: content with the day. It hums, looks after something that passes over, stretches as far as it goes, and lets the breath out."""

from rig import Limb, Pose, bump, ease, eyes, limb, math, swing, track

SECONDS = 10.4
LOOP = True
STILL_AT = 0.0
SEES, LEAVES, BACK = 2.0, 4.3, 4.967
STRETCH, FALLS = 6.5, 8.1


def passes(t: float) -> tuple[float, float]:
    """Where the thing is, -1 to 1 from left to right, 0 to 1 up; it flutters on the way."""
    x = track(t, (SEES, 0.0), (SEES + 0.35, -1.0), (SEES + 0.6, -1.0), (LEAVES, 1.0), (BACK - 0.12, 1.0), (BACK + 0.16, 0.0))
    y = track(t, (SEES, 0.0), (SEES + 0.35, 0.55), (SEES + 0.6, 0.55), (3.4, 1.0), (LEAVES, 0.45), (BACK - 0.12, 0.4), (BACK + 0.16, 0.0))
    return x, y + 0.14 * swing(t, SEES + 0.6, LEAVES, 3)


def pose(t: float) -> Pose:
    """Hums to 2.0, looks after it to 5.0, hums to 6.5, stretches with the arms up from 7.1 to 8.1, sighs by 9.0."""
    x, y = passes(t)
    head, high = passes(t - 0.13)
    hum = 0.35 * swing(t, 0.1, 2.3, 1) + 0.4 * swing(t, 4.9, 6.9, 1)
    late_hum = 0.35 * swing(t - 0.15, 0.1, 2.3, 1) + 0.4 * swing(t - 0.15, 4.9, 6.9, 1)
    crouch = bump(t, STRETCH, STRETCH + 0.75)
    long = track(t, (STRETCH + 0.35, 0.0), (STRETCH + 0.95, 1.0), (FALLS, 1.08), (FALLS + 0.5, 0.0))
    sigh = track(t, (FALLS + 0.1, 0.0), (FALLS + 0.6, 1.0), (FALLS + 1.4, 0.0))
    twist = swing(t, STRETCH + 0.8, FALLS + 0.2, 1) * long
    side = 0.012 * head
    arm = {"takes": 0.65, "over": 0.03, "reach": (-side, 0)}
    return Pose(
        x=side,
        lean=5 * head + 4 * hum + 3 * twist,
        tip=0.014 * (passes(t - 0.3)[0] - head) + 0.01 * late_hum + 0.008 * twist,
        rise=0.02 * bump(t, 0.0, 2.2) + 0.03 * high + 0.016 * bump(t, 4.9, 6.6) - 0.05 * crouch + 0.085 * long - 0.045 * sigh + 0.02 * bump(t, 8.8, SECONDS),
        hop=0.014 * ease(long, 0.5, 1.0),
        drop=0.022 * crouch + 0.02 * sigh - 0.012 * long,
        gaze=(0.034 * x, -0.042 * y),
        face=(0.02 * head, -0.012 * high - 0.008 * long),
        smile=0.8 * (ease(t, 0.5, 0.9) - ease(t, SEES, SEES + 0.4) + ease(t, 5.1, 5.5) - ease(t, 9.3, 9.8)),
        cheeks=ease(t, FALLS, FALLS + 0.5) - ease(t, 9.2, 9.9),
        left=limb(t, (STRETCH + 0.3, "up"), (FALLS, "down"), lift=4 * long, curl=10 * math.sin(math.pi * min(long, 1)), stretch=0.2 * ease(long, 0.65, 1.0), **arm),
        inner_left=Limb(reach=(-side, 0)),
        inner_right=Limb(reach=(-side, 0)),
        right=limb(t, (STRETCH + 0.37, "up"), (FALLS + 0.06, "down"), lift=4 * long, curl=10 * math.sin(math.pi * min(long, 1)), stretch=0.2 * ease(long, 0.65, 1.0), **arm),
        **eyes(t, (0, "open"), (STRETCH + 0.5, "asleep"), (FALLS + 0.4, "open"), blinks=(1.167, BACK, 9.433), half=0.17),
    )
