"""Not a film but a table: where it looks, COLUMNS from left to right and ROWS from up to down. The panel picks the picture by the pointer."""

from rig import FPS, Limb, Pose

COLUMNS = 9
ROWS = 9
SECONDS = COLUMNS * ROWS / FPS
LOOP = True  # so that every picture is one of the table
STILL_AT = (COLUMNS * ROWS // 2) / FPS


def pose(t: float) -> Pose:
    """The eyes go furthest, the head a part of the way, the body leans after it and the peak stays behind. Up it stretches, down it stoops."""
    n = round(t * FPS) % (COLUMNS * ROWS)
    x = (n % COLUMNS) / (COLUMNS - 1) * 2 - 1
    y = (n // COLUMNS) / (ROWS - 1) * 2 - 1
    up, down = max(-y, 0.0), max(y, 0.0)
    return Pose(
        rise=0.045 * up - 0.05 * down,
        drop=-0.015 * up + 0.025 * down,
        lean=5 * x,
        tip=-0.018 * x,
        face=(0.024 * x, 0.014 * y),
        gaze=(0.034 * x, 0.03 * down - 0.042 * up),
        left=Limb(curl=5 * up),
        right=Limb(curl=5 * up),
        lids=0.2 * down,
    )
