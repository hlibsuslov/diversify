"""The pointer is over it: it notices you, comes up on its toes and stays so, a paw half up, for as long as you are there."""

from rig import Limb, Pose, bump, ease, eyes, track

SECONDS = 1.2
LOOP = False
STILL_AT = SECONDS


def pose(t: float) -> Pose:
    """A dip behind a blink until 0.15, up and over to you by 0.5 and a little too far, the paw after it by 0.65, still from 1.1 on."""
    up = track(t, (0.0, 0.0), (0.14, -0.6), (0.46, 1.2), (0.76, 0.92), (1.1, 1.0))
    tilt = track(t, (0.06, 0.0), (0.2, -0.25), (0.57, 1.15), (0.92, 0.95), (1.15, 1.0))
    peak = track(t, (0.15, 0.0), (0.33, -0.8), (0.7, 1.3), (0.95, -0.2), (1.18, 0.4))
    paw = track(t, (0.2, 0.0), (0.62, 1.09), (0.9, 0.97), (1.15, 1.0))
    late = track(t, (0.3, 0.0), (0.5, -1.0), (0.78, 0.7), (1.0, -0.15), (1.18, 0.0))
    return Pose(
        rise=0.065 * up,
        drop=-0.026 * up,
        lean=4.5 * tilt,
        tip=0.014 * peak,
        face=(0.008 * tilt, -0.008 * up),
        gaze=(0.004 * tilt, -0.012 * max(up, 0)),
        right=Limb("down", "half", paw, curl=6 * paw + 14 * late),
        left=Limb(curl=8 * bump(t, 0.4, 0.95)),
        smile=ease(t, 0.26, 0.4),
        cheeks=ease(t, 0.35, 0.8),
        **eyes(t, (0, "open"), blinks=(0.133,), half=0.12),
    )
