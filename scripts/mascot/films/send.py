"""Closes the hand and opens it with a coin in it, crouches, throws it up from a small hop, looks after it until it is gone, puts the arm down."""

import math

from rig import Limb, Pose, Prop, bump, ease, eyes, hand, jump, replace, settle, total, track

SECONDS = 4.2
LOOP = True
STILL_AT = 1.67

CLOSE, SHOW, OFF, THROW, GONE, DOWN = 0.05, 0.45, 1.3, 1.39, 2.5, 3.2


def arm(t: float) -> Limb:
    if t < OFF - 0.18:
        low = ease(t, 0.83, 1.1)
        if t < SHOW:
            return Limb("down", "pen", ease(t, CLOSE, SHOW))
        return Limb("pen", "out", ease(t, SHOW, SHOW + 0.4), lift=-9 * low, curl=-10 * low)
    if t < DOWN:
        up = track(t, (OFF - 0.17, 0.0), (OFF + 0.13, 1.05), (OFF + 0.4, 1.0))
        late = ease(t, OFF - 0.13, OFF + 0.1)
        long = ease(t, OFF - 0.15, THROW) - ease(t, THROW + 0.06, THROW + 0.36)
        return Limb("out", "up", up, lift=-9 * (1 - late), curl=-10 * (1 - late) + 14 * settle(t, THROW + 0.06, 1.6, 6), stretch=0.08 * long)
    return Limb("up", "down", ease(t, DOWN, DOWN + 0.55), curl=16 * (ease(t, DOWN, DOWN + 0.25) - ease(t, DOWN + 0.25, DOWN + 0.7)))


def body(t: float) -> Pose:
    low = track(t, (0.72, 0.0), (1.08, 1.0), (OFF, 0.0))
    after = ease(t, OFF - 0.05, OFF + 0.25) - ease(t, DOWN, DOWN + 0.45)
    late = ease(t, OFF + 0.05, OFF + 0.4) - ease(t, DOWN, DOWN + 0.5)
    breath = 0.014 * bump(t, 2.15, 3.35) + 0.01 * bump(t, 3.45, SECONDS)
    moves = total(jump(t, OFF, 0.05, crouch=0.035, takes=0.36), {"drop": 0.02 * low, "rise": -0.03 * low + 0.02 * late + breath})
    to_coin = ease(t, SHOW - 0.1, SHOW + 0.15) - ease(t, OFF - 0.1, OFF + 0.1)
    looks = ease(t, OFF - 0.05, OFF + 0.2) - ease(t, DOWN - 0.12, DOWN + 0.12)
    leg = Limb("down", "trail", 0.7 * min(moves["hop"] / 0.04, 1))
    return Pose(
        lean=3 * (ease(t, SHOW - 0.05, 0.95) - ease(t, OFF - 0.17, OFF + 0.05)) - 4 * after,
        tip=0.012 * low - 0.012 * (late - after),
        gaze=(0.024 * to_coin + 0.012 * looks, 0.01 * to_coin - 0.045 * looks),
        left=leg,
        inner_left=leg,
        inner_right=leg,
        right=arm(t),
        **moves,
        **eyes(t, (0, "open"), blinks=(45.5 / 15, 57.5 / 15)),
    )


def coin(t: float) -> Prop | None:
    """Grows behind the closed hand and comes out of it as it opens; from the throw on slower and slower up, and away: smaller, one turn on the way."""
    if t < SHOW + 0.02 or t >= GONE:
        return None
    if t < THROW:
        opens = ease(t, SHOW, SHOW + 0.33)
        return Prop(x=0.018 * (opens - ease(t, OFF - 0.2, OFF - 0.05)), y=0.045 * (1 - opens), size=0.5 + 0.5 * opens)
    x, y = hand(body(THROW))
    way = 1 - math.exp(-(t - THROW) / 0.5)
    far = track(t, (1.95, 0.0), (2.85, 1.0))
    return Prop(hold=0, x=x - 0.03 * way, y=y - 0.094 - 0.27 * way, flip=360 * min(way / 0.83, 1), size=1 - far)


def pose(t: float) -> Pose:
    return replace(body(t), coin=coin(t))
