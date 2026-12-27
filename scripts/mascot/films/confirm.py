"""Taps its tentacles in a row, twice; looks up for the coin and holds an arm half out for it; looks round, and taps again."""

from rig import Limb, Pose, bump, ease, eyes

SECONDS = 5.0
LOOP = True
STILL_AT = 2.6

ROWS = (0.05, 0.8)  # when a row of taps begins
STEP = 0.1  # from one tentacle to the next


def between(t: float, start: float, end: float, takes: float = 0.35) -> float:
    return ease(t, start, start + takes) - ease(t, end, end + takes)


def pose(t: float) -> Pose:
    def foot(place: int) -> Limb:
        return Limb(reach=(0, -0.05 * sum(bump(t, row + STEP * place, row + STEP * place + 0.3) for row in ROWS)))

    # The eyes, then the head, then the peak.
    up = [between(t, 1.5 + late, 3.0 + late, 0.4) for late in (0, 0.1, 0.24)]
    round_ = [between(t, 3.4 + late, 4.3 + late) for late in (0, 0.1, 0.22)]
    arm = between(t, 1.65, 3.0, 0.5) + 0.07 * bump(t, 1.95, 2.45)
    return Pose(
        rise=0.03 * up[1] - 0.015 * sum(bump(t, row, row + 0.65) for row in ROWS),
        lean=3 * up[1] - 4.5 * round_[1],
        tip=0.012 * (up[2] - up[1]) - 0.012 * (round_[2] - round_[1]),
        gaze=(0.018 * up[0] - 0.034 * round_[0], -0.042 * up[0]),
        face=(0.01 * up[1] - 0.014 * round_[1], -0.008 * up[1]),
        left=foot(0),
        inner_left=foot(1),
        inner_right=foot(2),
        right=Limb("down", "half", arm, curl=-9 * bump(t, 2.3, 3.0)) if arm else foot(3),
        **eyes(t, (0, "open"), blinks=(49.5 / 15, 68.5 / 15)),
    )
