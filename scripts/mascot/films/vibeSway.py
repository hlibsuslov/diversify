"""Idle: a tune only it can hear. It listens, sways, taps with one tentacle after another, shuts its eyes and dances with its shoulders, comes to rest."""

from rig import Limb, Pose, bump, ease, eyes, math, track

SECONDS = 10.0
LOOP = True
STILL_AT = 0.0
HEARS, ON, BEAT = 0.95, 2.1, 0.7  # From side to side in a beat.
SHUT, ARMS, REST, OPEN = 4.367, 4.65, 7.0, 7.633


def loud(t: float) -> float:
    """How much of the tune is in it: a little, all of it while the eyes are shut, nothing."""
    return track(t, (ON, 0.0), (ON + 1.0, 0.6), (4.2, 0.6), (5.0, 1.0), (6.65, 1.0), (8.5, 0.0))


def sway(t: float) -> float:
    """-1 on the left foot, 1 on the right."""
    return loud(t) * math.sin(math.pi * (t - ON) / BEAT)


def tap(t: float, beat: float) -> float:
    at = ON + beat * BEAT
    return bump(t, at + 0.05, at + 0.65)


def pose(t: float) -> Pose:
    """Listens from 0.95, sways from 2.1, taps to 4.9, eyes shut from 4.4 to 7.6, shoulders from 4.7 to 7.5; then a breath."""
    listens = ease(t, HEARS, HEARS + 0.3) - ease(t, ON, ON + 0.5)
    late = ease(t, HEARS + 0.1, HEARS + 0.5) - ease(t, ON - 0.05, ON + 0.6)
    s, x = sway(t), 0.012 * sway(t)
    dip = loud(t) * (0.5 + 0.5 * math.cos(2 * math.pi * (t - ON) / BEAT))
    up = ease(t, ARMS, ARMS + 0.5) - ease(t, REST, REST + 0.55)

    def leg(side: int, taps: float) -> dict[str, object]:
        return {"reach": (-x + 0.012 * side * taps, -0.045 * taps), "curl": 22 * taps}

    def arm(side: int, taps: float) -> Limb:
        root, end = side * s, side * sway(t - 0.12)  # Lifted far, it would be behind the head.
        more = {**leg(side, taps), "lift": (3 if root > 0 else 15) * up * root, "curl": 22 * taps + 14 * up * end}
        shrug = max(end, 0.0) * (ease(t, ARMS + 0.5, ARMS + 0.8) - ease(t, REST - 0.25, REST))
        return Limb("out", "half", shrug, **more) if up >= 1 else Limb("down", "out", up, **more)

    return Pose(
        x=x,
        lean=5.5 * s - 3 * late,
        tip=0.018 * sway(t - 0.15) - 0.008 * (ease(t, HEARS + 0.25, HEARS + 0.7) - ease(t, ON, ON + 0.7)),
        drop=0.014 * dip,
        rise=0.02 * bump(t, 0.0, 2.3) - 0.022 * dip + 0.024 * bump(t, 7.5, SECONDS),
        gaze=(0.032 * listens, -0.034 * listens),
        face=(0.012 * late + 0.006 * s, -0.006 * late),
        smile=0.85 * (ease(t, 2.5, 3.0) - ease(t, 8.5, 9.1)),
        cheeks=ease(t, SHUT, SHUT + 0.5) - ease(t, 8.0, 8.7),
        left=arm(-1, tap(t, 0)),
        inner_left=Limb(**leg(-1, tap(t, 2))),
        inner_right=Limb(**leg(1, tap(t, 1))),
        right=arm(1, tap(t, 3)),
        **eyes(t, (0, "open"), (SHUT, "happy"), (OPEN, "open"), blinks=(0.967, 9.1), half=0.17),
    )
