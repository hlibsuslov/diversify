"""Searches here, then there with a tentacle out for balance, then up there: the eyes first, then the head, the peak last."""

from rig import Limb, Pose, bump, eyes, limb, track

SECONDS = 4.4
LOOP = True
STILL_AT = 1.9


def aside(t: float) -> float:
    """-1 here, 1 there."""
    return track(t, (0.15, 0.0), (0.48, -0.85), (1.1, -0.85), (1.5, 1.06), (1.7, 1.0), (2.35, 1.0), (2.75, 0.0))


def up(t: float) -> float:
    return track(t, (2.4, 0.0), (2.77, 1.08), (2.95, 1.0), (3.6, 1.0), (3.9, -0.12), (4.05, 0.0))


def corners(t: float) -> float:
    """The head stands still while it searches; the eyes go on: a little further, back, and up there from side to side."""
    return track(t, (0.75, 0.0), (0.88, -0.009), (1.1, 0.0), (1.85, 0.0), (1.98, 0.01), (2.35, 0.0), (2.9, 0.0), (3.03, -0.016), (3.2, -0.016), (3.35, 0.016), (3.6, 0.016), (3.8, 0.0))


def pose(t: float) -> Pose:
    head, high = aside(t - 0.08), up(t - 0.06)
    x = 0.008 * head
    stays = (-x, 0)  # The body goes aside, the feet stay on their places.
    return Pose(
        gaze=(0.03 * aside(t) + corners(t), -0.038 * max(up(t), 0)),
        face=(0.02 * head, -0.014 * high),
        lean=5 * head,
        tip=0.018 * (aside(t - 0.17) - head),
        x=x,
        rise=0.06 * high - 0.035 * bump(t, 1.05, 1.6) - 0.035 * bump(t, 2.3, 2.7),
        left=limb(t, (1.2, "out"), (2.4, "down"), bend=7 * high, reach=stays),
        inner_left=Limb(reach=stays),
        inner_right=Limb(reach=stays),
        right=Limb(bend=7 * high, reach=stays),
        **eyes(t, (0, "open"), blinks=(1.3, 3.767)),
    )
