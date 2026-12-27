"""On guard: wide eyes, both arms half up, the breath held while the pupils dart left and right; then a shiver, and it breathes out.

The state may last for hours, so the jump at its start isn't here: it would startle whoever is looking, again and again.
"""

from rig import STILLS, Limb, Pose, bump, ease, eyes, math, replace, track

SECONDS = 5.0
LOOP = True
STILL_AT = 0.0


def dart(t: float) -> float:
    return track(t, (0.6, 0.0), (0.73, -1.0), (1.5, -1.0), (1.66, 1.0), (2.65, 1.0), (2.8, 0.0))


def pose(t: float) -> Pose:
    """Breath in by 0.6, left at 0.7, right at 1.6, back to you behind a blink at 2.7, a shiver from 3.2 to 3.9, breath out by 4.8."""
    held = ease(t, 0.05, 0.6) - ease(t, 3.8, 4.8)
    late = dart(t - 0.08)
    shiver = math.sin(2 * math.pi * 5 * t) * bump(t, 3.2, 3.9)

    def arm(side: int) -> Limb:
        return Limb("half", lift=3 * held, curl=6 * held + 8 * side * shiver)

    return replace(
        STILLS["alarm"],
        rise=0.03 * held,
        lean=1.6 * late + 0.8 * shiver,
        tip=0.006 * (dart(t - 0.14) - late) - 0.013 * shiver,
        face=(0.008 * late, 0.0),
        pupil=(0.018 * dart(t), 0.0),
        left=arm(1),
        right=arm(-1),
        **eyes(t, (0, "wide"), blinks=(41 / 15,), half=0.11),
    )
