"""Reads what the engine answers, line after line, the head a little behind the eyes; then looks up at the viewer, blinks and reads on."""

from rig import Pose, bump, ease, eyes, track

SECONDS = 4.8
LOOP = True
STILL_AT = 0.0
LINE = 1.1  # From the start of a line to the start of the next.
UP, BLINK, BACK = 45.5 / 15, 57.5 / 15, 65.5 / 15  # Shut between two pictures.


def line(t: float, *words: tuple[float, float]) -> float:
    """-1 to 1 along a line and at once back to the next; the third ends in its middle, where it looks up."""
    start = min(max(int(t / LINE), 0), 2) * LINE
    if start < 2 * LINE:
        return track(t - start, *words, (LINE - 0.16, 1.0), (LINE, -1.0))
    return track(t - start, *words[:-1], (UP + 0.2 - start, 0.0), (BACK - 0.1 - start, 0.0), (BACK + 0.2 - start, -1.0))


def eye(t: float) -> float:
    """Word by word."""
    return line(t, (0.14, -1.0), (0.28, -0.5), (0.38, -0.45), (0.52, 0.2), (0.6, 0.25), (0.76, 1.0))


def head(t: float) -> float:
    """In two goes, late."""
    return line(t - 0.1, (0.18, -1.0), (0.42, -0.05), (0.52, 0.05), (0.78, 1.0))


def pose(t: float) -> Pose:
    up = ease(t, UP - 0.05, UP + 0.5) - ease(t, BACK - 0.1, BACK + 0.3)
    # Not "half": its straight upper edge looks sullen. The lids go up with the eyes, faster than the head.
    seen = ease(t, UP - 0.1, UP + 0.16) - ease(t, BACK - 0.16, BACK + 0.1)
    blink, lowered = eyes(t, (0, "open"), blinks=(BLINK,))["lids"], 0.42 * (1 - seen)
    row = track(t, (LINE - 0.16, 0.0), (LINE, 1.0), (2 * LINE - 0.16, 1.0), (2 * LINE, 2.0), (UP, 2.0), (BACK, 0.0))
    return Pose(
        gaze=(0.034 * eye(t), (0.034 + 0.007 * row) * (1 - seen)),
        face=(0.014 * head(t), 0.018 - 0.022 * up),
        lean=3 * head(t),
        tip=0.01 * (head(t - 0.13) - head(t)),
        drop=0.014 * (1 - up),
        rise=-0.025 + 0.05 * up + 0.014 * bump(t, 0.1, 2.9),
        lids=lowered + (1 - lowered) * blink,
    )
