"""What had to wait goes on: gets up from where it sat, relieved, and is ready."""

from rig import Pose, bump, ease, eyes, jump, limb, total, track

SECONDS = 3.4
LOOP = False
STILL_AT = 1.8


def pose(t: float) -> Pose:
    """Sits and blinks, gathers itself, stands up into a small lift with both arms out, breathes out, is ready."""
    up = ease(t, 0.8, 1.12)
    sits = {"drop": 0.082 * (1 - up), "rise": 0.05 * (1 - up) - 0.07 * bump(t, 0.5, 1.0)}
    relief = {"rise": track(t, (1.5, 0), (1.85, 0.035), (2.35, -0.035), (2.9, 0)), "drop": 0.014 * bump(t, 1.95, 2.85)}
    arm = limb(t, (0.85, "out"), (2.1, "down"), first="tuck", takes=0.42, over=0.06 * (t < 2), lift=4 * bump(t, 1.0, 2.2), curl=9 * bump(t, 1.05, 2.3) - 14 * bump(t, 0.8, 1.15))
    leg = limb(t, (0.8, "down"), first="tuck")
    return Pose(
        **total(sits, relief, jump(t, 1.08, 0.035, crouch=0.012, takes=0.4)),
        gaze=(0, -0.04 * (1 - ease(t, 0.32, 0.42))),
        face=(0, 0.012 * bump(t, 1.95, 2.85)),
        left=arm,
        inner_left=leg,
        inner_right=leg,
        right=arm,
        **eyes(t, (0, "open"), (1.033, "happy"), (2.433, "open"), blinks=(0.367,)),
    )
