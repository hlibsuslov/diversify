"""Follows what is typed below it: along the line in small steps, back, then a look up at you for what comes next."""

from rig import Pose, bump, ease, eyes, track

SECONDS = 5.0
LOOP = True
STILL_AT = 1.2


def along(t: float) -> float:
    """Where on the line the eyes are, -1 to 1: letter by letter to its end, back to the middle, and to the start for the next line."""
    return track(t, (0.4, -1.0), (0.57, -0.5), (0.83, -0.5), (1.0, 0.0), (1.27, 0.0), (1.43, 0.5), (1.7, 0.5), (1.87, 1.0), (2.4, 1.0), (2.85, 0.0), (4.25, 0.0), (4.55, -1.0))


def head(t: float) -> float:
    return track(t, (0.45, -1.0), (1.95, 1.0), (2.45, 1.0), (3.05, 0.0), (4.3, 0.0), (4.8, -1.0))


def up(t: float) -> float:
    return ease(t, 3.1, 3.4) - ease(t, 4.2, 4.5)


def pose(t: float) -> Pose:
    """By 1.9 at the line's end, by 2.9 back in the middle; from 3.2 to 4.3, between two blinks, it looks up at you."""
    blink = eyes(t, (0, "open"), blinks=(3.17, 4.3))["lids"]
    lowered = 0.35 * (1 - up(t))
    return Pose(
        rise=-0.02 + 0.036 * up(t - 0.07) + 0.007 * bump(t, 3.4, 4.4),  # Looking up, it takes a breath.
        lean=2.0 * head(t),
        tip=0.007 * head(t - 0.1),
        gaze=(0.027 * along(t), 0.045 * (1 - up(t))),
        face=(0.013 * head(t), 0.025 - 0.029 * up(t - 0.07)),
        lids=lowered + (1 - lowered) * blink,
    )
