"""Something was switched off or called off: both outer arms up and open, the head to one side, a blink. As you wish."""

from rig import Limb, Pose, bump, ease, eyes, settle, track

SECONDS = 1.4
LOOP = False
STILL_AT = SECONDS

UP, DOWN = 0.08, 0.92


def shrugs(t: float) -> float:
    """A small dip, up a little too far, held, and let go."""
    return track(t, (0.0, 0.0), (0.09, -0.16), (0.34, 1.12), (0.48, 1.0), (DOWN - 0.04, 1.0), (1.14, -0.08), (1.27, 0.0))


def pose(t: float) -> Pose:
    """The arms are open from 0.35 to 0.9; the head sinks between them, tilts, and the peak falls over late; one blink in the middle."""
    now, late, later = shrugs(t), shrugs(t - 0.06), shrugs(t - 0.13)
    open_ = ease(t, UP, 0.36) + 0.08 * bump(t, 0.24, 0.52) - (ease(t, DOWN, 1.28) if t > DOWN else 0)
    ends = 27 * now - 22 * bump(t, DOWN, 1.3) + 10 * settle(t, 0.36, 2.5, 7)

    def arm(more: float) -> Limb:
        return Limb("down", "half", open_, lift=more * now, curl=-ends, stretch=-0.07 * now) if open_ > 0 else Limb()

    return Pose(
        rise=-0.075 * now + 0.02 * bump(t, 1.0, 1.4),
        drop=0.032 * now,
        lean=8.5 * late,
        tip=0.028 * later,
        gaze=(0.018 * now, -0.03 * now),
        face=(0.012 * late, 0),
        smile=0.85 * (ease(t, 0.2, 0.36) - ease(t, 1.0, 1.16)),
        left=arm(-1),
        right=arm(6),
        **eyes(t, (0, "open"), blinks=(0.63,), half=0.12),
    )
