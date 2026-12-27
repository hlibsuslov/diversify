"""At ease: one long breath, a glance aside at the top of it, and with the breath out the weight goes over to the other foot."""

from rig import Limb, Pose, bump, ease, eyes, track

SECONDS = 4.2  # Every picture is a new one, so each second more costs about 90 KB.
LOOP = True
STILL_AT = 0.0


def breath(t: float) -> float:
    """In until 1.7, out until the end: it turns, it never stops."""
    t %= SECONDS
    return ease(t, 0.0, 1.7) - ease(t, 1.7, SECONDS)


def aside(t: float) -> float:
    return ease(t, 1.75, 2.0) - ease(t, 2.47, 2.72)


def weight(t: float) -> float:
    return track(t, (1.8, 0.0), (2.35, -0.8), (2.45, -0.8), (3.2, 0.7), (3.3, 0.7), (4.05, 0.0))


def pose(t: float) -> Pose:
    """From 1.8 to 2.5 the eyes are on the left, back behind a blink; at 3.0 the left foot is set down anew."""
    return Pose(
        rise=0.022 * breath(t),
        lean=1.6 * weight(t),
        tip=0.004 * breath(t - 0.2) + 0.004 * weight(t - 0.13),
        gaze=(-0.024 * aside(t), 0),
        face=(-0.009 * aside(t - 0.1), 0),
        left=Limb(reach=(0, -0.022 * bump(t, 2.7, 3.25))),
        **eyes(t, (0, "open"), blinks=(0.833, 2.567)),
    )
