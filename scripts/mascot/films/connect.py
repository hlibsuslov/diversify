"""Swims on the spot, twice: gathers low, pushes off, glides up with the tentacles close together, sinks back."""

from rig import Limb, Pose, bump, ease, eyes, math

STROKE = 1.7
SECONDS = 2 * STROKE
LOOP = True
STILL_AT = 0.9


def pose(t: float) -> Pose:
    s = t % STROKE
    side = 1 if t < STROKE else -1
    gathers = math.sin(math.pi / 2 * min(s / 0.32, 1.0)) - ease(s, 0.33, 0.5)  # Takes the sinking over without a stop.
    pushed = min(max((s - 0.4) / 0.6, 0.0), 1.0)
    height = 1 - (1 - pushed) ** 2 - max((s - 0.98) / (STROKE - 0.98), 0.0) ** 1.8
    closed = ease(s, 0.43, 0.68) - ease(s, 1.12, 1.67)
    whip = bump(s, 0.43, 0.97)
    opens = bump(s, 1.07, 1.7)
    outer = Limb("down", "trail", closed, lift=16 * gathers + 5 * opens, curl=-10 * whip - 12 * opens)
    inner = Limb("down", "trail", closed, lift=6 * gathers, curl=-5 * whip - 6 * opens)
    return Pose(
        hop=0.098 * height,
        drop=0.045 * gathers,
        rise=-0.085 * gathers + 0.06 * bump(s, 0.37, 0.96),
        lean=1.8 * side * bump(s, 0.38, 1.68),
        tip=0.009 * side * (bump(s, 0.56, 1.7) - bump(s, 0.38, 1.12)),
        gaze=(0.0, -0.034 * (ease(s, 0.41, 0.62) - ease(s, 1.08, 1.6))),
        left=outer,
        inner_left=inner,
        inner_right=inner,
        right=outer,
        **eyes(t, (0, "open"), blinks=(28.5 / 15,)),
    )
