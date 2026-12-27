"""All of a basket bought: a hop, a dance from foot to foot, a higher hop."""

from rig import STILLS, Limb, Pose, bump, ease, jump, replace, swing, total, track

SECONDS = 4.0
LOOP = True
STILL_AT = 0.0
FIRST, SECOND = 0.4, 2.6


def loose(t: float, at: float) -> float:
    """How a hop drags what hangs loose: down on the way up, up and out on the way down, down again at the landing."""
    return track(t, (at - 0.28, 0), (at + 0.02, -1), (at + 0.24, 0.7), (at + 0.45, 1), (at + 0.68, -0.8), (at + 0.95, 0))


def pose(t: float) -> Pose:
    """Between the hops the weight goes left, right, left, right with a dip on the way; arms and peak follow late."""
    hops = total(jump(t, FIRST, 0.065, crouch=0.035), jump(t, SECOND, 0.085, crouch=0.045))
    air = ease(hops["hop"], 0, 0.05)

    def sway(t: float) -> float:
        return -swing(t, 0.9, 2.4, 2)

    def drag(t: float) -> float:
        return 0.6 * loose(t, FIRST) + loose(t, SECOND)

    def arm(side: int) -> Limb:
        near = -side * sway(t - 0.07)  # Towards the head it has more room than towards the picture's edge.
        late = -side * sway(t - 0.15)
        return Limb("up", lift=2 + 7 * drag(t) + (10 if near > 0 else 3) * near, curl=13 * drag(t - 0.07) + (13 if late > 0 else 5) * late)

    def leg(side: int, kick: float) -> Limb:
        off = max(-side * sway(t), 0) * (1 - air)
        curl = air * (10 + 16 * drag(t - 0.07)) + 12 * off
        return Limb("down", "trail", 0.55 * air, lift=air * (7 + 6 * drag(t) + kick), bend=air * 10, curl=curl, reach=(-0.011 * sway(t), -0.03 * off))

    dip = sum(bump(t, at - 0.18, at + 0.18) for at in (1.28, 1.65, 2.03))
    first, second = bump(t, FIRST, FIRST + 0.5), bump(t, SECOND, SECOND + 0.5)
    return replace(
        STILLS["happy"],
        x=0.011 * sway(t),
        lean=6.5 * sway(t - 0.03) + 2.5 * first - 2.5 * second,
        tip=0.022 * sway(t - 0.15) - 0.008 * bump(t, FIRST + 0.1, FIRST + 0.7) + 0.01 * bump(t, SECOND + 0.1, SECOND + 0.7),
        left=arm(-1),
        right=arm(1),
        inner_left=leg(-1, 9 * first),
        inner_right=leg(1, 9 * second),
        **total(hops, {"drop": 0.016 * dip, "rise": 0.012 * bump(t, 3.4, 4.0) - 0.028 * dip}),
    )
