"""Goes over the quote through the glass, here and there, stops at something and leans closer, then thinks for a moment over the lowered glass."""

from rig import STILLS, Limb, Pose, Prop, bump, eyes, replace, track

SECONDS = 4.2
LOOP = True
STILL_AT = 0.0
DOWN, AGAIN = 40.5 / 15, 55.5 / 15  # Blinks: shut between two pictures.


def search(t: float) -> tuple[float, float]:
    """Where the glass is: left and down, a little on, right and up, back to what it has passed."""
    left = (0.1, (0.0, 0.0)), (0.46, (-0.04, 0.01)), (0.58, (-0.04, 0.01)), (0.76, (-0.032, 0.018))
    right = (1.2, (0.038, -0.014)), (1.3, (0.038, -0.014)), (1.59, (0.01, 0.006)), (2.47, (0.01, 0.006)), (2.77, (0.0, 0.0))
    return track(t, *left, *right)


def closer(t: float) -> float:
    return track(t, (1.47, 0.0), (1.65, -0.15), (1.99, 1.06), (2.17, 1.0), (2.51, 1.0), (2.81, 0.0))


def think(t: float) -> float:
    """1: the glass is down and aside, both eyes are free."""
    return track(t, (2.55, 0.0), (2.95, 1.06), (3.11, 1.0), (3.52, 1.0), (3.86, -0.05), (3.98, 0.0))


def lean(t: float) -> float:
    """After the glass to the left and to the right, on into the closer look, away to think."""
    return track(t, (0.2, 0.0), (0.62, -1.8), (0.86, -1.8), (1.3, 1.7), (1.51, 1.7), (2.1, 3.8), (2.57, 3.8), (3.03, -3.7), (3.19, -3.4), (3.57, -3.4), (4.0, 0.0))


def pose(t: float) -> Pose:
    """The glass leads, the eye in it follows, then the head, the peak last; a breath while it thinks."""
    gx, gy = search(t)
    ex, ey = search(t - 0.03)
    near, far, up = closer(t), think(t), think(t - 0.08)
    muse = track(t, (3.29, -0.022), (3.43, -0.004), (3.57, -0.004), (3.72, -0.022))
    return replace(
        STILLS["check"],
        right=Limb("glass", reach=(gx + 0.05 * far, gy + 0.02 * near + 0.05 * far)),
        glass=Prop(turn=110 * gx + 35 * far, size=1 + 0.1 * near),
        gaze=(0.9 * ex + muse * far, ey - 0.034 * far),
        face=(0.002 * lean(t), -0.008 * up),
        lean=lean(t),
        tip=0.005 * (lean(t - 0.13) - lean(t)),
        drop=0.03 * near,
        rise=-0.03 * near + 0.024 * up + 0.012 * bump(t, 2.97, 3.87),
        **eyes(t, (0, ("bar", "open")), (DOWN, "open"), (AGAIN, ("bar", "open"))),
    )
