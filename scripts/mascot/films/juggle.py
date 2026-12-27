"""Three coins at once, calm and sure: round they go, one flies high, two are caught, and the third lands on its peak. It shows them, and puts them away."""

from rig import Limb, Pose, Prop, bump, ease, eyes, hand, math, puppet, replace, settle, track

SECONDS = 6.0
LOOP = True
STILL_AT = 4.6

STEP, FLIES = 0.4, 0.8  # from one throw to the next, the hands in turn; how long a coin is in the air
FIRST = 0.6
THROWS = tuple((FIRST + STEP * n, (n + 1) % 2, n % 3) for n in range(7))  # when, by which hand (0 left, 1 right), which coin
HIGH = THROWS[-1][0]
LANDS = HIGH + 1.0
OFF, CATCH = 4.93, 5.27  # the coin on the peak is tossed down to the right hand
CLOSED = 5.55
SIZE = 0.95
SIDES = ("left", "right")


def beat(t: float, side: int) -> float:
    """This hand's work: -1 as it gives way under a coin, 1 as it throws the next one."""
    throws = sum(track(t, (at - 0.3, 0.0), (at - 0.12, -1.0), (at + 0.05, 1.0), (at + 0.3, 0.0)) for at, by, _ in THROWS if by == side)
    lasts = [THROWS[-3 + side][0] + FLIES] + [CATCH] * side  # The coins that stay in it.
    return throws - sum(bump(t, at - 0.06, at + 0.34) for at in lasts)


def shows(t: float) -> float:
    return ease(t, LANDS + 0.12, LANDS + 0.42) - ease(t, OFF - 0.05, OFF + 0.2)


def arm(t: float, side: int) -> Limb:
    """Opens with a coin in it, works, closes over what it holds."""
    if t < CATCH + 0.08:
        k = ease(t, 0.03, 0.45)
        work = beat(t, side)
        return Limb("down", "half", k, lift=4 * max(work, -0.2), curl=7 * max(beat(t - 0.05, side), -0.2), reach=(0, -0.028 * work - 0.02 * shows(t))) if k else Limb()
    if t < CLOSED:
        return Limb("half", "pen", ease(t, CATCH + 0.08, CLOSED), reach=(0, -0.028 * beat(t, side)))
    return Limb("pen", "down", ease(t, CLOSED, 5.93))


def body(t: float) -> Pose:
    """Eyes and head go to the coin that comes next; it ducks for the high throw and under the coin that lands on it."""
    works = ease(t, 0.1, 0.55) - ease(t, LANDS + 0.1, LANDS + 0.45)
    side = track(t, (FIRST - 0.2, 0.0), *((at, 1.0 if by else -1.0) for at, by, _ in THROWS), (LANDS - 0.1, 0.0))
    under = bump(t, HIGH - 0.32, HIGH + 0.02) + ease(t, HIGH + 0.45, HIGH + 0.85) - ease(t, LANDS + 0.12, LANDS + 0.45)
    toss = track(t, (OFF - 0.22, 0.0), (OFF - 0.06, -1.0), (OFF + 0.08, 1.0), (OFF + 0.35, 0.0))
    high = ease(t, HIGH, HIGH + 0.2) - ease(t, LANDS + 0.05, LANDS + 0.25)
    after = ease(t, OFF + 0.1, OFF + 0.25) - ease(t, CLOSED, CLOSED + 0.25)
    dips = under + settle(t, LANDS, 2.0, 6) + 0.7 * bump(t, CATCH, CLOSED + 0.15)
    return Pose(
        rise=-0.045 * works - 0.035 * dips + 0.02 * shows(t) + 0.04 * toss,
        drop=0.02 * works + 0.022 * dips - 0.012 * min(toss, 0),
        lean=3.6 * side + 3 * after,
        tip=0.008 * side,
        gaze=(0.032 * side * works * (1 - 0.6 * high) + 0.026 * after, -0.036 * works - 0.012 * high + 0.012 * after),
        face=(0.012 * side * works + 0.01 * after, -0.01 * works - 0.018 * high),
        mouth="open",
        smile=shows(t),
        cheeks=shows(t),
        left=arm(t, 0),
        right=arm(t, 1),
        **eyes(t, (0, "open"), (LANDS + 0.2, "happy"), (OFF + 0.03, "open"), blinks=(1.7, 5.77), half=0.12),
    )


def held(p: Pose, side: int, size: float = SIZE) -> tuple[float, float]:
    x, y = hand(p, SIDES[side])
    return x, y - 0.088 * size


def peak(p: Pose) -> tuple[float, float]:
    x, y = puppet().there(p, 497.5, 165.0)
    return float(x) / 1024, float(y) / 1024 - 0.076 * SIZE


def fly(start: tuple[float, float], end: tuple[float, float], k: float, height: float, inwards: float = 0.0) -> Prop:
    """An arc. `inwards`: it leaves on the inner side and comes down on the outer one, so that two coins pass each other."""
    across = k + inwards * math.sin(math.pi * k)
    return Prop(0, start[0] + (end[0] - start[0]) * across, start[1] + (end[1] - start[1]) * k - height * 4 * k * (1 - k), flip=40 * math.sin(2 * math.pi * k), size=SIZE)


def coin(t: float, which: int, now: Pose) -> Prop | None:
    if t < 0.16 or t >= CLOSED:
        return None
    before = [(at, by) for at, by, thrown in THROWS if thrown == which and at <= t]
    size = SIZE * (ease(t, 0.12, 0.38) - ease(t, CATCH + 0.12, CLOSED))
    if not before:
        side = 0 if which == 1 else 1
        return Prop(0, *held(now, side, size), size=size)
    at, by = before[-1]
    if at < HIGH:
        if t < at + FLIES:
            return fly(held(body(at), by), held(body(at + FLIES), 1 - by), (t - at) / FLIES, 0.26, 0.08)
        return Prop(0, *held(now, 1 - by, size), size=size)
    if t < LANDS:
        return fly(held(body(HIGH), by), peak(body(LANDS)), t - HIGH, 0.22)
    if t < OFF:
        return Prop(0, *peak(now), size=SIZE)
    if t < CATCH:
        return fly(peak(body(OFF)), held(body(CATCH), 1), (t - OFF) / (CATCH - OFF), 0.05)
    return Prop(0, *held(now, 1, size), size=size)


def pose(t: float) -> Pose:
    now = body(t)
    return replace(now, coins=tuple(c for c in (coin(t, n, now) for n in range(3)) if c))
