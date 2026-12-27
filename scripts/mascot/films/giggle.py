"""Pressed with a finger: down it goes at once, springs back, and it tickles."""

from rig import Limb, Pose, bump, ease, eyes, math, settle, track

SECONDS = 1.6
LOOP = False
STILL_AT = SECONDS


def pose(t: float) -> Pose:
    """Flat by 0.1, too tall at 0.33, laughs and wriggles from side to side until 1.2, a breath out behind a blink and it stands as before."""
    press = track(t, (0.0, 0.0), (0.11, 1.0), (0.17, 1.0), (0.36, -0.62), (0.52, 0.34), (0.68, -0.16), (0.85, 0.0))

    def wriggle(t: float) -> float:
        return math.sin(2 * math.pi * 2.3 * (t - 0.3)) * ease(t, 0.3, 0.5) * (1 - ease(t, 0.8, 1.4))

    laugh = abs(wriggle(t + 0.05))

    def arm(side: int) -> Limb:
        out = ease(t, 0.12, 0.36) - ease(t, 1.0, 1.4)
        return Limb("down", "half", 0.68 * out, curl=8 * out + side * 15 * wriggle(t - 0.1), reach=(side * 0.02 * max(press, 0), 0))

    return Pose(
        rise=-0.125 * press - 0.02 * laugh,
        drop=0.055 * max(press, 0) + 0.012 * laugh,
        lean=7.5 * wriggle(t),
        tip=-0.02 * wriggle(t - 0.12) - 0.01 * settle(t, 1.2, 2.5, 9),
        face=(0.006 * wriggle(t), 0.014 * press),
        left=arm(-1),
        right=arm(1),
        mouth="open",
        smile=(ease(t, 0.0, 0.2) - ease(t, 1.12, 1.32)) * (1 - 0.3 * laugh),
        cheeks=ease(t, 0.05, 0.3) - ease(t, 1.2, 1.55),
        **eyes(t, (0, "open"), (0.067, "happy"), (1.333, "open"), half=0.045 if t < 0.5 else 0.1),
    )
