"""Expects you: looks aside at the code beside it and back at you, waits, waves a little with happy eyes, and goes on waiting."""

from rig import Pose, bump, ease, eyes, limb, math, track

SECONDS = 62 / 15
LOOP = True
STILL_AT = 2.65


def aside(t: float) -> float:
    return ease(t, 0.1, 0.42) - ease(t, 1.05, 1.38)


def invites(t: float) -> float:
    """The lean away from the arm, as long as it is up."""
    return ease(t, 1.98, 2.48) - ease(t, 3.13, 3.66)


def wave(t: float) -> float:
    """1 is outwards, -1 towards the head: two small ones."""
    return track(t, (2.38, 0.0), (2.58, 0.9), (2.82, -0.7), (3.05, 0.65), (3.3, 0.0))


def pose(t: float) -> Pose:
    dip = bump(t, 1.8, 2.25) + 0.8 * bump(t, 3.4, 3.87)  # Before the arm goes up, and as it lands.
    breath = math.sin(math.pi * 2 * (t + 0.25) / SECONDS) ** 2  # Two in a round, never still.
    return Pose(
        lean=4 * aside(t - 0.08) - 4 * invites(t) - 1.2 * wave(t - 0.06),
        tip=0.012 * (aside(t - 0.2) - aside(t - 0.06)) - 0.012 * (invites(t - 0.12) - invites(t)) - 0.006 * wave(t - 0.16),
        face=(0.012 * aside(t - 0.08), 0.0),
        gaze=(0.034 * aside(t), 0.006 * aside(t)),
        rise=0.018 * breath + 0.012 * invites(t - 0.1) - 0.035 * dip,
        drop=0.012 * dip,
        right=limb(t, (1.95, "up"), (3.12, "down"), takes=0.5, lift=-4 * wave(t), bend=-6 * wave(t - 0.05), curl=-14 * wave(t - 0.11)),
        **eyes(t, (0, "open"), (33.5 / 15, "happy"), (49.5 / 15, "open"), blinks=(17.5 / 15,)),
    )
