"""Idle: plays with a coin. Tosses it on to its own peak, balances it there, it rolls off, slips, is caught; a proud look at you, and it is put away."""

from rig import MID, SIDE, TOP, Pose, Prop, bump, ease, eyes, hand, limb, math, puppet, replace, settle, track

SECONDS = 11.0
LOOP = True
STILL_AT = 0.0
TAKE, SHOW, THROW, LAND = 0.9, 1.4, 2.7, 3.4
ROLLS, SLIPS, CAUGHT = 4.9, 5.6, 6.2
PROUD, AWAY, DOWN = 6.9, 8.4, 9.0
FAR = 0.094  # From the end of a tentacle to the middle of a coin on it.


def wobble(t: float) -> float:
    """The coin on the peak, to the left and to the right, and to the left once too far."""
    return track(t, (LAND, 0.0), (3.75, 0.7), (4.2, -0.8), (4.6, 0.5), (ROLLS + 0.1, -1.0)) * (1 - ease(t, ROLLS + 0.15, SLIPS))


def sinks(t: float, at: float) -> float:
    """What falls on a hand takes it down with it; it comes back slowly."""
    return track(t, (at - 0.04, 0.0), (at + 0.16, 0.05), (at + 0.62, -0.008), (at + 0.85, 0.0))


def body(t: float) -> Pose:
    crouch = ease(t, THROW - 0.5, THROW - 0.15) - ease(t, THROW - 0.13, THROW + 0.12)
    under = ease(t, THROW, LAND) - ease(t, ROLLS, SLIPS)
    after = track(t, (ROLLS + 0.1, 0.0), (SLIPS, 1.0), (CAUGHT, 0.8), (CAUGHT + 0.5, 0.0))
    proud = ease(t, PROUD, PROUD + 0.45) - ease(t, AWAY - 0.1, AWAY + 0.5)
    taken = ease(t, SHOW, SHOW + 0.4) - ease(t, THROW - 0.15, THROW + 0.15)
    hit = settle(t, LAND, 1.7, 5) + 1.1 * settle(t, CAUGHT, 1.3, 4.5)
    up = ease(t, THROW - 0.05, THROW + 0.2)
    startled = ease(t, ROLLS + 0.1, ROLLS + 0.4) - ease(t, CAUGHT - 0.1, CAUGHT + 0.25)
    look = track(t, (TAKE + 0.2, (0.0, 0.0)), (SHOW + 0.15, (0.03, 0.012)), (THROW - 0.05, (0.03, 0.012)), (THROW + 0.2, (0.016, -0.042)), (LAND, (0.0, -0.045)),
                 (ROLLS + 0.15, (0.0, -0.045)), (SLIPS, (-0.034, 0.004)), (SLIPS + 0.3, (-0.034, -0.02)), (CAUGHT, (-0.034, 0.006)), (PROUD - 0.1, (-0.034, 0.006)), (PROUD + 0.1, (0.0, 0.0)))  # fmt: skip
    return Pose(
        lean=3 * taken + 3.2 * wobble(t - 0.06) - 6.5 * after - 3.5 * proud,
        tip=0.006 * wobble(t - 0.15) - 0.008 * (ease(t, PROUD + 0.15, PROUD + 0.6) - ease(t, AWAY, AWAY + 0.6)),
        drop=0.026 * crouch + 0.014 * hit,
        rise=0.02 * bump(t, 0.0, 2.1) - 0.035 * crouch - 0.05 * under - 0.045 * hit + 0.045 * startled + 0.035 * proud + 0.02 * bump(t, 8.7, SECONDS),
        gaze=look,
        face=tuple(0.35 * v for v in look),
        smile=0.8 * (ease(t, LAND + 0.2, LAND + 0.6) - ease(t, CAUGHT + 0.1, CAUGHT + 0.4)) + 0.9 * (ease(t, PROUD, PROUD + 0.4) - ease(t, 9.1, 9.7)),
        cheeks=ease(t, PROUD, PROUD + 0.5) - ease(t, AWAY, AWAY + 0.7),
        left=limb(t, (LAND - 0.35, "out"), (PROUD, "up"), (AWAY, "pen"), (DOWN, "down"), takes=0.45,
                  lift=-9 * wobble(t), curl=-12 * wobble(t - 0.1), reach=(0, 0.6 * sinks(t, SLIPS) + sinks(t, CAUGHT))),
        right=limb(t, (TAKE, "pen"), (SHOW, "out"), (PROUD - 0.1, "down"), takes=0.45,
                   lift=-9 * crouch + 20 * (up - ease(t, THROW + 0.15, LAND)) + 9 * wobble(t), curl=-10 * crouch + 14 * settle(t, THROW, 1.5, 5) + 12 * wobble(t - 0.1)),
        **eyes(t, (0, "open"), (PROUD + 0.433, "happy"), (AWAY - 0.1, "open"), blinks=(1.033, 4.3, CAUGHT + 0.367, 9.7), half=0.17),
    )  # fmt: skip


def on_peak(p: Pose, aside: float) -> tuple[float, float]:
    x, y = puppet().there(p, MID, TOP)
    return float(x) / SIDE + aside, float(y) / SIDE - 0.062


def coin(t: float, p: Pose) -> Prop | None:
    """Out of the right hand, over to the peak, down the head's left side, up again from the left hand and into it, and behind the closed hand."""
    if t < SHOW + 0.02 or t >= AWAY + 0.45:
        return None
    if t < THROW:
        opens = ease(t, SHOW, SHOW + 0.4)
        return Prop(x=0.018 * opens, y=0.045 * (1 - opens), size=0.5 + 0.5 * opens)
    if t < LAND:
        k = (t - THROW) / (LAND - THROW)
        (x0, y0), (x1, y1) = hand(body(THROW)), on_peak(body(LAND), 0.0)
        y0, top = y0 - FAR, y1 - 0.035
        a = math.sqrt(y0 - top) / (math.sqrt(y0 - top) + math.sqrt(y1 - top))  # When it is at its highest.
        return Prop(hold=0, x=x0 + 0.018 * (1 - k) + (x1 - x0) * k, y=top + (y0 - top) * ((k - a) / a) ** 2, turn=-360 * k)
    peak = on_peak(p, 0.012 * wobble(t))
    if t < ROLLS:
        return Prop(hold=0, x=peak[0], y=peak[1], turn=30 * wobble(t))
    x, y = hand(p, "left")
    y -= FAR
    if t < SLIPS:
        k = ((t - ROLLS) / (SLIPS - ROLLS)) ** 1.7
        way = (peak, (peak[0] - 0.06, peak[1] + 0.04), (0.21, 0.215), (x, y))
        part = ((1 - k) ** 3, 3 * k * (1 - k) ** 2, 3 * k * k * (1 - k), k**3)
        return Prop(hold=0, x=sum(a * q[0] for a, q in zip(part, way, strict=True)), y=sum(a * q[1] for a, q in zip(part, way, strict=True)), turn=30 * wobble(t) - 220 * k)
    if t < CAUGHT:
        k = (t - SLIPS) / (CAUGHT - SLIPS)
        return Prop(hold=0, x=x - 0.012 * math.sin(math.pi * k), y=y - 0.2 * 4 * k * (1 - k), turn=-220 - 140 * k)
    closes = ease(t, AWAY, AWAY + 0.4)
    return Prop(hold=0, x=x, y=y + (0.045 + FAR * 0.5) * closes, size=1 - 0.5 * closes)


def pose(t: float) -> Pose:
    """Takes it out by 1.8, tosses at 2.7, balances from 3.4 to 4.9, loses it, has it at 6.2, is proud from 6.9 to 8.4, puts it away by 9.0."""
    p = body(t)
    return replace(p, coin=coin(t, p))
