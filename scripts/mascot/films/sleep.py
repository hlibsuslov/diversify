"""Asleep: one long breath, the peak sinks after it; when all is still, the end of one tentacle twitches in a dream."""

from rig import STILLS, Limb, Pose, bump, ease, replace

SECONDS = 5.0
LOOP = True
STILL_AT = 0.0


def pose(t: float) -> Pose:
    """In until 1.6, out until 3.7, the peak and the ends 0.3 s behind; two small flicks and one that dies out, 3.8 to 4.8."""
    breath = ease(t, 0, 1.6) - ease(t, 1.75, 3.7)
    late = ease(t, 0.25, 1.95) - ease(t, 2.1, 4.1)
    root = 0.6 * bump(t, 3.75, 4.05) + bump(t, 4.0, 4.4)
    end = 0.6 * bump(t, 3.8, 4.12) + bump(t, 4.07, 4.5) - 0.18 * bump(t, 4.45, 4.85)
    rest = Limb("flat", curl=6 * late)
    return replace(
        STILLS["sleep"], rise=0.04 * breath, tip=0.034 * late, left=rest, right=replace(rest, lift=3 * root, curl=6 * late + 38 * end)
    )
