"""Gathers, bobs up and throws the arm out, waves three times, each a little smaller: the end after the root, the head against it, the peak last."""

from rig import STILLS, Limb, Pose, bump, eyes, jump, replace, track

SECONDS = 3.8
LOOP = True
STILL_AT = 0.0


def wave(t: float) -> float:
    """1 is outwards, -1 towards the head."""
    return track(t, (0.3, 0.0), (0.55, 1.0), (0.85, -0.8), (1.13, 0.95), (1.42, -0.65), (1.68, 0.75), (1.96, -0.3), (2.25, 0.0))


def pose(t: float) -> Pose:
    start = STILLS["hello"]
    bob = {part: 0.6 * v for part, v in jump(t, 0.33, 0.05, takes=0.36).items()}
    bob["rise"] += 0.018 * bump(t, 2.1, 3.75)  # A breath while it stands and beams.
    gather = 6 * bump(t, 0.0, 0.5)
    clear = bump(t, 0.3, 2.4)  # The whole wave a little further from the head.
    return replace(
        start,
        right=Limb("up", lift=gather - 4 * clear - 5 * wave(t), bend=gather - 2 * clear - 7 * wave(t - 0.05), curl=gather - 18 * wave(t - 0.11)),
        lean=start.lean + 0.25 * gather - 2.2 * wave(t - 0.06),
        tip=-0.012 * wave(t - 0.18),
        **bob,
        **eyes(t, (0, "happy"), blinks=(43.5 / 15,)),
    )
