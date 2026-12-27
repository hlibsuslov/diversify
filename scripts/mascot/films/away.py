"""Listens with one eye narrowed, holds a tentacle up like an aerial and turns it slowly for a signal; nothing; lowers it and looks at you."""

from rig import Limb, Pose, bump, eyes, limb, track

SECONDS = 5.0
LOOP = True
STILL_AT = 0.0


def listens(t: float) -> float:
    """1 while it leans and listens, 0 while it holds the aerial up."""
    return track(t % SECONDS, (0.2, 1.0), (0.55, 1.4), (0.95, 1.4), (1.4, 0.0), (3.65, 0.0), (4.1, 1.08), (4.35, 1.0))


def aerial(t: float) -> float:
    """1 towards the head, -1 outwards; it waits at each end."""
    return track(t, (1.4, 0.0), (1.85, 0.7), (2.1, 0.7), (2.7, -0.7), (3.0, -0.7), (3.35, 0.0))


def pose(t: float) -> Pose:
    head = listens(t)
    holds = track(t, (0.95, 0.0), (1.4, 1.0), (3.65, 1.0), (4.0, 0.0))
    # Nothing: the eyes come back to you while the aerial is still up.
    seeks = track(t, (1.0, 0.0), (1.35, 1.0), (3.1, 1.0), (3.3, 0.0))
    x = 0.024 * holds
    foot = Limb(reach=(-x, 0))  # The body goes aside, the feet stay on their places.
    return Pose(
        pale=1,
        lean=5 * head - 2.2 * aerial(t - 0.1),
        tip=0.016 * (listens(t - 0.12) - head) - 0.005 * aerial(t - 0.2),
        x=x,
        gaze=((-0.03 + 0.012 * aerial(t - 0.1)) * seeks, -0.042 * seeks),
        rise=0.035 * holds - 0.03 * bump(t, 0.85, 1.35) - 0.035 * bump(t, 3.65, 4.2) + 0.014 * bump(t, 4.15, 5.0),
        left=limb(t, (1.0, "up"), (3.55, "down"), takes=0.5, lift=3 * holds, bend=10 * aerial(t), curl=16 * aerial(t - 0.1), stretch=0.2 * bump(t, 1.2, 3.8)),
        inner_left=foot,
        inner_right=foot,
        right=foot,
        **eyes(t, (0, ("bar", "open")), (1.1, "open"), (3.767, ("bar", "open"))),
    )
