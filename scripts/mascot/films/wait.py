"""Sits and looks up; sinks to one side, looks at you, blinks slowly and rolls over to the other side, looking up again. In no hurry."""

from rig import STILLS, Limb, Pose, ease, eyes, math, replace, track

SECONDS = 5.0
LOOP = True
STILL_AT = 0.0


def weight(t: float) -> float:
    """-1 on the left, 1 on the right."""
    return track(t, (0.2, 0.0), (1.1, -1.0), (2.35, -1.0), (3.45, 1.0), (4.0, 1.0), (4.8, 0.0))


def pose(t: float) -> Pose:
    still = STILLS["wait"]
    side, late, later = weight(t), weight(t - 0.07), weight(t - 0.2)
    x = 0.018 * side
    at_you = ease(t, 1.15, 1.45) - ease(t, 2.35, 2.65)

    def foot(place: float) -> Limb:
        # The feet stay on their places: under the weight one is pressed wide, on the other side it is let go.
        return Limb("tuck", stretch=-0.12 * side * place, reach=(-x, 0))

    return replace(
        still,
        x=x,
        lean=4.2 * late,
        tip=0.016 * (later - late),
        # Breathes all along, twice; lower on a side than over the middle.
        rise=still.rise + 0.017 * math.sin(2 * math.pi * t / 2.5) - 0.02 * late * late,
        gaze=(0.01 * side, still.gaze[1] * (1 - at_you)),
        left=foot(-1),
        inner_left=foot(-0.4),
        inner_right=foot(0.4),
        right=foot(1),
        # Slow: it stays shut for four pictures, 36 to 39.
        **eyes(t, (0, "open"), blinks=(36.5 / 15, 38.5 / 15), half=0.21),
    )
