"""One thing done: a nod, and it comes up glad."""

from rig import Limb, Pose, bump, ease, eyes, track

SECONDS = 3.2
LOOP = False
STILL_AT = 3.2


def pose(t: float) -> Pose:
    """Lifts a little, dips with the eyes shut, comes up smiling with a small flick of the outer ends, breathes once."""
    nod = track(t, (0.15, 0), (0.37, -0.3), (0.72, 1), (1.12, -0.35), (1.55, 0))
    face = track(t, (0.12, 0), (0.34, -0.3), (0.67, 1), (1.1, -0.2), (1.5, 0))
    peak = track(t, (0.27, 0), (0.5, -0.3), (0.84, 1), (1.24, -0.5), (1.7, 0))

    def foot(side: int) -> Limb:
        return Limb(reach=(0.012 * side * max(nod, 0), 0), lift=5 * bump(t, 0.85, 1.6), curl=20 * bump(t, 0.95, 1.75))

    return Pose(
        rise=-0.07 * nod + 0.016 * bump(t, 1.6, 3.2),
        drop=0.045 * max(nod, 0),
        face=(0, 0.024 * face),
        tip=0.007 * peak,
        left=foot(-1),
        right=foot(1),
        smile=ease(t, 0.93, 1.08),
        cheeks=ease(t, 0.88, 1.35),
        **eyes(t, (0, "open"), (0.7, "happy"), half=0.2),
    )
