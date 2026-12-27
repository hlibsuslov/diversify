"""A thought comes: looks up and aside with a tentacle at its chin and sways over it; then its eyes light up, up goes the tentacle, and it beams at you."""

from rig import Limb, Pose, bump, ease, eyes, settle, track

SECONDS = 4.4
LOOP = True
STILL_AT = 1.6

CHIN, GOT, BEAMS, DOWN = 0.15, 2.3, 2.95, 3.65


def muses(t: float) -> float:
    """1: the head is on one side, thinking."""
    return track(t, (0.12, 0.0), (0.55, 1.08), (0.75, 1.0), (GOT - 0.2, 1.0), (GOT + 0.08, 0.0))


def sways(t: float) -> float:
    return track(t, (0.7, 0.0), (1.15, 1.0), (1.75, -0.9), (GOT - 0.12, 0.0))


def got(t: float) -> float:
    """Ducks, shoots up a little too far, and stands there with it until it lets go."""
    return track(t, (GOT - 0.22, 0.0), (GOT - 0.04, -0.7), (GOT + 0.18, 1.2), (GOT + 0.36, 0.92), (GOT + 0.52, 1.0), (DOWN - 0.08, 1.0), (DOWN + 0.45, 0.0))


def arm(t: float) -> Limb:
    """Round to the chin, two small taps there, out and up with the idea, down."""
    if t <= CHIN or t >= DOWN + 0.52:
        return Limb()
    if t < DOWN:
        chin = ease(t, CHIN, CHIN + 0.42) - ease(t, GOT - 0.06, GOT + 0.2)
        taps = bump(t, 1.22, 1.48) + bump(t, 1.5, 1.76)
        shape = {"lift": 14 * chin + 3 * sways(t - 0.1), "bend": 25 * chin - 24 * taps, "curl": 38 * chin, "stretch": -0.2 * chin, "reach": (-0.055 * chin, 0.037 * chin)}
        if t < GOT - 0.06:
            return Limb("down", "over", chin, **shape)
        shape["curl"] += 12 * settle(t, GOT + 0.16, 2, 5)
        return Limb("over", "up", 1 - chin + 0.05 * bump(t, GOT + 0.1, GOT + 0.4), **shape)
    return Limb("up", "down", ease(t, DOWN, DOWN + 0.5), curl=14 * bump(t, DOWN, DOWN + 0.52))


def pose(t: float) -> Pose:
    """Eyes, then the head at 0.2, the tentacle at the chin from 0.55; the idea at 2.3 with wide eyes, from 2.95 it beams, at 3.65 it lets go."""
    aside, head, peak = muses(t + 0.08), muses(t), muses(t - 0.14)
    idea, late = got(t), got(t - 0.1)
    glad = ease(t, GOT + 0.02, GOT + 0.18) - ease(t, DOWN - 0.02, DOWN + 0.16)
    return Pose(
        lean=-5 * head + 3.6 * sways(t) + 2.5 * glad - 2.5 * ease(t, BEAMS - 0.1, BEAMS + 0.3) * glad,
        tip=-0.014 * peak + 0.018 * sways(t - 0.16) - 0.012 * (late - idea),
        rise=0.02 * head + 0.012 * sways(t - 0.2) + 0.06 * idea - 0.03 * bump(t, BEAMS - 0.15, BEAMS + 0.3),
        drop=0.03 * max(-idea, 0),
        hop=0.035 * bump(t, GOT, GOT + 0.34),
        gaze=(-0.034 * aside + 0.006 * sways(t), -0.042 * aside),
        face=(-0.016 * head, -0.012 * head - 0.008 * idea),
        mouth="open",
        smile=glad * (0.7 + 0.3 * ease(t, BEAMS - 0.1, BEAMS + 0.15)),
        cheeks=ease(t, BEAMS - 0.05, BEAMS + 0.15) * glad,
        right=arm(t),
        **eyes(t, (0, "open"), (GOT - 0.04, "wide"), (BEAMS, "happy"), (DOWN + 0.08, "open"), blinks=(14.5 / 15,), half=0.12),
    )
