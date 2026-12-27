"""Something was switched on or saved: a firm, pleased nod with shut eyes, a tentacle at the brow. Done."""

from rig import Limb, Pose, bump, ease, eyes, settle, track

SECONDS = 4 / 3
LOOP = False
STILL_AT = SECONDS

UP, OFF = 0.0, 0.8  # the salute goes up, and off again


def nods(t: float) -> float:
    """Draws itself up for a moment, then down with weight, up, and once more, small."""
    return track(t, (0.0, 0.0), (0.1, -0.45), (0.3, 1.0), (0.42, 0.95), (0.6, -0.15), (0.78, 0.5), (1.0, -0.1), (1.26, 0.0))


def salute(t: float) -> Limb:
    """Round to the brow, there with the nod; then it is flung off and falls to its place."""
    if t < OFF:
        there = ease(t, UP, 0.34) + 0.05 * bump(t, 0.22, 0.5)
        back = 0.0
    else:
        there = 1 - ease(t, OFF, 1.24)
        back = bump(t, OFF, 1.1)
    way = min(there, 1.0)
    return Limb("down", "over", there, lift=-38 * way - 6 * back, curl=45 * way - 30 * back + 12 * settle(t, 0.34, 3, 7), stretch=0.1 * way, reach=(0.02 * way, -0.04 * way))


def pose(t: float) -> Pose:
    """The nod is at its lowest at 0.3 with the arm at the brow; both eyes are shut from 0.17 to 1.03."""
    down, late = nods(t), nods(t - 0.07)
    pleased = ease(t, 0.15, 0.32) - ease(t, 0.86, 1.02)
    tilt = ease(t, 0.05, 0.36) - ease(t, OFF, 1.2)
    return Pose(
        rise=-0.105 * down,
        drop=0.046 * max(down, -0.25),
        lean=-4 * tilt,
        tip=0.016 * tilt + 0.012 * (down - late),
        face=(0, 0.024 * late),
        gaze=(0, 0.02 * down),
        smile=pleased,
        cheeks=pleased,
        right=salute(t) if 0 < t < 1.24 else Limb(),
        **eyes(t, (0, "open"), (0.17, "happy"), (1.03, "open"), half=0.11),
    )
