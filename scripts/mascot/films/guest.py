"""Somebody it doesn't know: tilts its head and a little further, waits, tilts it the other way, blinks slowly. The eyes stay on you."""

from rig import Limb, Pose, bump, eyes, track

SECONDS = 4.8
LOOP = True
STILL_AT = 1.2


def tilt(t: float) -> float:
    """-1 to the left, 1 to the right, each in two steps: hm? hm."""
    return track(t % SECONDS, (0.45, -0.7), (0.75, -1.0), (1.55, -1.0), (2.05, 0.72), (2.2, 0.7), (2.6, 0.7), (2.9, 1.0), (3.95, 1.0), (4.45, -0.72), (4.6, -0.7))


def pose(t: float) -> Pose:
    head = tilt(t)
    passing = bump(t, 1.5, 2.15) + bump(t, 3.9, 4.55)
    breath = bump(t, 0.7, 1.6) + bump(t, 2.8, 3.8)
    quick, slow = eyes(t, (0, "open"), blinks=(1.833,)), eyes(t, (0, "open"), blinks=(3.3, 3.433), half=0.2)
    foot = Limb(reach=(-0.012 * head, 0))  # It stays where it stands.
    return Pose(
        lean=8 * head,
        tip=0.022 * (tilt(t - 0.12) - head) + 0.008 * head,
        x=0.012 * head,
        gaze=(-0.024 * head, 0),
        rise=0.02 + 0.016 * breath - 0.05 * passing,
        drop=0.012 * passing,
        left=foot,
        inner_left=foot,
        inner_right=foot,
        right=foot,
        lids=max(quick["lids"], slow["lids"]),
    )
