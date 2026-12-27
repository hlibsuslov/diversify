"""Curiosity that grows into amazement: looks down the page, leans in, then the eyes go wide, the arms fly up and it rises on its toes.

In the panel it is not played: the top bar turns it by how deep the page is scrolled, forwards and back, and stops anywhere. So every moment of it
is a pose that can be stayed in, nothing is quick, and there is no blink but the one the wide eyes come from behind.
"""

from rig import Limb, Pose, ease, track

SECONDS = 2.0
LOOP = False
STILL_AT = SECONDS


def pose(t: float) -> Pose:
    """Eyes down by 0.4, leaning in by 0.8, behind the lids at 1.0, amazed from 1.3, up on its toes by 2.0."""
    down = ease(t, 0.0, 0.4) - ease(t, 0.75, 1.0)
    leans = ease(t, 0.25, 0.8) - ease(t, 0.9, 1.3)
    amazed = ease(t, 1.05, 1.5)
    tiptoe = ease(t, 1.3, 2.0)
    arms = ease(t, 0.95, 1.7)
    lift = Limb("half", "up", ease(t, 1.35, 1.95)) if t >= 1.35 else Limb("down", "half", arms if arms < 1 else 1.0)
    return Pose(
        rise=-0.03 * leans + 0.045 * amazed + 0.025 * tiptoe,
        drop=0.018 * leans,
        lean=4 * leans,
        tip=0.012 * leans - 0.006 * amazed,
        hop=0.018 * tiptoe,
        eyes="wide" if t >= 1.0 else "open",
        lids=track(t, (0.86, 0.0), (0.98, 1.0), (1.02, 1.0), (1.16, 0.0)),
        gaze=(0.012 * leans, 0.03 * down),
        pupil=(0.0, 0.012 * (1 - tiptoe) * amazed),
        mouth="small" if t < 1.5 else "open",
        smile=ease(t, 1.12, 1.35) if t < 1.5 else 0.55 + 0.45 * ease(t, 1.5, 1.8),
        cheeks=ease(t, 1.5, 1.95),
        left=lift,
        right=lift,
    )
