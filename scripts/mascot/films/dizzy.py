"""Pressed too often: it goes round like a coin that settles, sits down with a plop, shakes it off and is fine again."""

from rig import Limb, Pose, bump, ease, eyes, math, track

SECONDS = 3.0
LOOP = False
STILL_AT = SECONDS
PLOP = 1.5


def turn(t: float) -> float:
    """How far round it has gone: slow and wide at first, quicker and smaller towards the plop."""
    past = min(max(t - 0.04, 0.0), 1.45)
    return 2 * math.pi * (1.2 * past + 0.42 * past * past)


def wide(t: float) -> float:
    return ease(t, 0.0, 0.32) * (1 - 0.7 * ease(t, 0.65, 1.42)) * (1 - ease(t, 1.32, PLOP))


def shake(t: float) -> float:
    past = min(max((t - 1.98) / 0.6, 0.0), 1.0)
    return math.sin(2 * math.pi * 2 * past) * math.sin(math.pi * past) ** 0.5


def pose(t: float) -> Pose:
    """Round and round with rolling eyes and arms out for balance, down at 1.5, sits dazed, shakes its head from 2.0 to 2.6, gets up."""
    a, late = turn(t), turn(t - 0.12)
    sits = track(t, (1.28, 0.0), (PLOP, 1.15), (1.67, 0.86), (1.83, 1.0), (2.45, 1.0), (2.77, -0.14), (2.97, 0.0))
    rolls = ease(t, 0.15, 0.4)
    squint = 0.42 * rolls * math.sin(0.5 * a + 0.6)  # One eye smaller, then the other.

    def leg(side: int) -> Limb:
        arms = 0.6 * (ease(t, 0.05, 0.4) - ease(t, 1.02, 1.3))
        if t < 1.3:
            sway, later = side * wide(t) * math.sin(late), side * wide(t) * math.sin(turn(t - 0.2))
            return Limb("down", "half", arms, lift=5 * arms + 7 * sway, curl=16 * arms + 15 * later)
        flies = bump(t, PLOP - 0.12, PLOP + 0.36)
        return Limb("down", "flat", max(sits, 0), lift=9 * flies, curl=24 * flies + side * 12 * shake(t - 0.1))

    def foot(side: int) -> Limb:
        return Limb(reach=(0, -0.03 * wide(t) * max(-side * math.sin(a), 0)))

    face = eyes(t, (0, "open"), (0.133, "wide"), (1.933, "bar"), (2.6, "open"), blinks=(PLOP + 0.033,), half=0.11)
    face["lids"] = tuple(max(face["lids"], v if face["eyes"] == "wide" else 0) for v in (squint, -squint))
    return Pose(
        x=0.014 * wide(t) * math.sin(a),
        lean=9 * wide(t) * math.sin(a) + 8 * shake(t),
        tip=0.03 * wide(t - 0.1) * math.sin(late) - 0.035 * shake(t - 0.09),
        rise=0.065 * wide(t) * math.cos(a) - 0.1 * sits,
        drop=-0.022 * wide(t) * math.cos(a) + 0.065 * max(sits, 0),
        face=(0.014 * wide(t) * math.sin(a) + 0.034 * shake(t), -0.014 * wide(t) * math.cos(a) + 0.01 * sits),
        pupil=(0.013 * rolls * math.sin(1.25 * a), -0.022 * rolls * math.cos(1.25 * a)),
        left=leg(-1),
        right=leg(1),
        inner_left=foot(-1),
        inner_right=foot(1),
        smile=0.8 * (ease(t, 0.2, 0.26) - ease(t, 2.58, 2.66)),
        cheeks=ease(t, 1.6, 1.95) - ease(t, 2.6, 2.98),
        **face,
    )
