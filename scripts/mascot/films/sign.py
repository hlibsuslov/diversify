"""Signs: a tall loop, three small strokes, a long flourish; lifts the pen, looks up at you, and bends to the next one."""

from rig import Limb, Pose, Prop, bump, ease, eyes, track

SECONDS = 61 / 15
LOOP = True
STILL_AT = 0.0

UP, BACK = 40.5 / 15, 54.5 / 15  # looks up; back to work: the middles of two blinks, between two pictures


def pen(t: float) -> tuple[float, float]:
    """Where the hand is, from its place on the still: across and up and down on tracks of their own, so that strokes are round."""
    x = track(t, (0.05, 0.0), (0.3, -0.03), (0.7, 0.0), (0.92, -0.012), (1.48, 0.016), (1.8, -0.034), (2.4, 0.034), (2.95, 0.014), (3.53, 0.014), (4.06, 0.0))
    y = track(t, (0.0, 0.0), (0.2, -0.034), (0.52, 0.026), (0.8, -0.02), (0.96, 0.014), (1.12, -0.012), (1.28, 0.014), (1.45, -0.01), (1.74, 0.02), (2.2, 0.012), (2.55, -0.034), (3.53, -0.034), (4.06, 0.0))
    return x, y


def pose(t: float) -> Pose:
    x, y = pen(t)
    # The head goes along with the long strokes and hardly nods over the small ones.
    nod = track(t, (0.05, 0.0), (0.3, -0.8), (0.66, 1.0), (0.92, 0.5), (1.08, 0.85), (1.24, 0.5), (1.4, 0.85), (1.56, 0.6), (1.9, 1.5), (2.65, 0.0))
    side = track(t, (0.05, 0.0), (0.36, -1.2), (0.72, 0.0), (1.5, 0.3), (1.9, -1.4), (2.5, 1.6), (3.0, 0.0))
    up = ease(t, 2.6, 2.95) - ease(t, 3.53, 3.98)
    late = ease(t, 2.7, 3.1) - ease(t, 3.63, 4.06)
    return Pose(
        lean=1.6 * side - 2.5 * up,
        tip=0.006 * side - 0.008 * (late - up),
        drop=0.007 * nod,
        rise=-0.016 * nod + 0.025 * late + 0.012 * bump(t, 2.95, 3.9),
        face=(0.006 * side, 0.008 * nod),
        gaze=(0.3 * x * (1 - up), 0.15 * y * (1 - up)),
        right=Limb("pen", lift=8 * up, reach=(x, y)),
        pen=Prop(turn=-330 * x * (1 - up) + 8 * late),
        **eyes(t, (0, "half"), (UP, "open"), (BACK, "half")),
    )
