"""Shows the part that was bought, glad about it, lowers the arm, looks to the other side, and one eye narrows in doubt."""

from rig import Limb, Pose, bump, ease, eyes, swing, track

SECONDS = 4.6
LOOP = False
STILL_AT = SECONDS


def aside(t: float) -> float:
    """Where it looks: the part on the left, the other side, and a little of the way back to you."""
    return track(t, (0.15, 0.0), (0.4, -1.0), (2.1, -1.0), (2.48, 1.0), (3.75, 1.0), (4.1, 0.6))


def pose(t: float) -> Pose:
    # Shorter while it swings past the picture's edge.
    arm = Limb("down", "up", ease(t, 0.32, 0.68) + 0.05 * bump(t, 0.55, 0.95), curl=9 * swing(t, 1.1, 1.95, 1), stretch=-0.2 * bump(t, 0.36, 0.74))
    if t > 1.97:
        arm = Limb("up", "half", ease(t, 1.97, 2.47) + 0.08 * bump(t, 2.25, 2.8), curl=9 * bump(t, 2.05, 2.6))
    face = eyes(t, (0, "open"), (14.5 / 15, "happy"), (32.5 / 15, "open"))
    if t > 3:  # The left eye alone, slowly.
        face = {"eyes": ("bar" if t > 3.37 else "open", "open"), "lids": (min(ease(t, 3.1, 3.36), 1 - ease(t, 3.37, 3.65)), 0.0)}
    return Pose(
        lean=track(t, (0.42, 0.0), (0.85, -2.6), (2.12, -2.6), (2.7, 3.0), (3.1, 3.0), (3.8, 5.0)),
        tip=0.009 * (aside(t - 0.22) - aside(t - 0.05)),
        rise=0.02 * (ease(t, 0.35, 0.85) - ease(t, 2.0, 2.6)) + 0.012 * bump(t, 0.95, 2.1) + 0.012 * bump(t, 2.5, 3.6) - 0.012 * ease(t, 3.1, 4.3),
        face=(0.016 * aside(t - 0.08), 0.0),
        gaze=(0.028 * aside(t), 0.0),
        left=arm,
        right=Limb(curl=6 * bump(t, 2.2, 2.8)),
        **face,
    )
