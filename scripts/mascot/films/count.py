"""Takes out its coins, goes over them one after another with a tentacle and a small nod for each, looks at the lot with content, and puts them away."""

from rig import Limb, Pose, Prop, bump, ease, eyes, math, settle, track

SECONDS = 6.2
LOOP = True
STILL_AT = 4.6

SIDES = ("left", "inner_left", "inner_right", "right")
PLACES = (0.135, 0.378, 0.622, 0.865)  # in front of each tentacle
OUT = (0.2, 0.32, 0.44, 0.56)  # when each coin comes out
TAPS = (1.4, 2.0, 2.6, 3.2)  # when each is touched
CONTENT, AWAY = 3.9, 5.05
GROUND, POCKET = 0.885, (0.5, 0.74)
HOP = 0.45


def coin(t: float, n: int) -> Prop | None:
    """Out from under the head in a small arc, a hop and a turn when it is touched, and back the same way."""
    out = ease(t, OUT[n], OUT[n] + 0.42)
    back = ease(t, AWAY + 0.07 * abs(1.5 - n), AWAY + 0.45 + 0.07 * abs(1.5 - n))
    k = out - back
    if k < 0.1:
        return None
    x = POCKET[0] + (PLACES[n] - POCKET[0]) * k
    y = POCKET[1] + (GROUND - POCKET[1]) * k - 0.05 * math.sin(math.pi * k)
    past = t - TAPS[n]
    if 0 < past < HOP:
        y -= 0.125 * 4 * (past / HOP) * (1 - past / HOP)
    rolls = 50 * (1 - k) * (1 if n < 2 else -1) + 14 * settle(t, TAPS[n] + HOP, 2.5, 7)
    return Prop(0, x, y, turn=rolls, flip=360 * min(max(past / HOP, 0), 1), size=0.98 * min(1.6 * k, 1))


def tap(t: float, n: int) -> Limb:
    """Lifted well above the coin, down on it, and a little up again as the coin hops."""
    at = TAPS[n]
    up = track(t, (at - 0.42, 0.0), (at - 0.14, 1.0), (at + 0.02, -0.1), (at + 0.16, 0.35), (at + 0.42, 0.0))
    sweep = bump(t, AWAY - 0.12, AWAY + 0.55)
    if n in (0, 3):
        inwards = 0.045 * sweep * (1 if n == 0 else -1)
        if up > 0:
            return Limb("down", "half", 0.62 * up, curl=-18 * up - 12 * sweep, reach=(inwards, 0))
        return Limb(lift=-10 * sweep, reach=(inwards, -0.02 * sweep))
    return Limb(lift=8 * max(up, 0), reach=(0, -0.085 * max(up, 0)))


def pose(t: float) -> Pose:
    """Coins out by 1.0, touched at 1.4, 2.0, 2.6 and 3.2, content from 3.9 to 4.9, away by 5.6."""

    def along(t: float) -> float:
        """Which coin it is at, -1 to 1."""
        return track(t, (0.9, 0.0), (1.22, -1.0), (1.55, -1.0), (1.85, -0.36), (2.15, -0.36), (2.45, 0.36), (2.75, 0.36), (3.05, 1.0), (3.4, 1.0), (3.85, 0.0))

    nods = sum(track(t, (at - 0.2, 0.0), (at - 0.06, -0.4), (at + 0.1, 1.0), (at + 0.36, 0.0)) for at in TAPS)
    looks = ease(t, 0.05, 0.3) - ease(t, CONTENT - 0.12, CONTENT + 0.1) + ease(t, AWAY - 0.15, AWAY + 0.1) - ease(t, 5.6, 5.9)
    content = ease(t, CONTENT, CONTENT + 0.25) - ease(t, AWAY - 0.25, AWAY - 0.05)
    sway = track(t, (CONTENT, 0.0), (CONTENT + 0.4, -1.0), (CONTENT + 0.8, 1.0), (AWAY, 0.0))
    works = bump(t, 0.05, 0.8) + bump(t, AWAY - 0.1, AWAY + 0.6)
    return Pose(
        rise=-0.045 * nods - 0.05 * works + 0.03 * content,
        drop=0.012 * max(nods, 0) + 0.02 * works,
        lean=6 * along(t - 0.08) + 4.5 * sway,
        tip=0.014 * (along(t - 0.2) - along(t - 0.08)) + 0.012 * sway,
        gaze=(0.034 * along(t), 0.028 * looks),
        face=(0.018 * along(t - 0.08), 0.014 * looks + 0.01 * max(nods, 0)),
        smile=content,
        cheeks=content,
        **{side: tap(t, n) for n, side in enumerate(SIDES)},
        coins=tuple(c for c in (coin(t, n) for n in range(4)) if c),
        **eyes(t, (0, "open"), (CONTENT, "happy"), (AWAY - 0.1, "open"), blinks=(13.5 / 15, 86.5 / 15), half=0.12),
    )
