"""Waits for a deposit with its arms spread and its eyes on the sky, from foot to foot; a coin falls, it catches it in both arms, is glad of it, and tucks it away."""

from rig import Limb, Pose, Prop, bump, ease, eyes, math, settle, track

SECONDS = 6.0
LOOP = True
STILL_AT = 4.3

OPEN, FALLS, CAUGHT, GLAD, TUCKS, DOWN = 0.15, 2.65, 3.1, 3.7, 4.75, 5.25
MIDDLE, HELD = 0.486, 0.685


def steps(t: float) -> float:
    """-1 on the left foot, 1 on the right one."""
    return track(t, (0.65, 0.0), (0.95, -1.0), (1.05, -1.0), (1.4, 1.0), (1.5, 1.0), (1.85, -1.0), (1.95, -1.0), (2.3, 0.8), (2.65, 0.0))


def arm(t: float, side: int) -> Limb:
    """Spread; scooped in under the coin; closed over it as it goes; down."""
    if t <= OPEN or t >= DOWN + 0.5:
        return Limb()
    if t < CAUGHT - 0.2:
        k = ease(t, OPEN, OPEN + 0.42)
        return Limb("down", "up", k + 0.05 * bump(t, OPEN + 0.25, OPEN + 0.6), lift=3 * side * steps(t - 0.08) - 1 * k, curl=k * (-10 + 12 * bump(t, FALLS - 0.2, FALLS + 0.25)) - 6 * side * steps(t - 0.16), stretch=-0.6 * k * (1 - k))
    held = ease(t, CAUGHT - 0.2, CAUGHT + 0.1)
    closes = ease(t, TUCKS, TUCKS + 0.3)
    pats = bump(t, TUCKS + 0.24, TUCKS + 0.5)
    go = ease(t, DOWN, DOWN + 0.45)
    inwards = (0.1 * held + 0.045 * closes) * (1 - go)
    shape = {"reach": (-side * inwards, (-0.02 * held - 0.025 * closes + 0.02 * pats) * (1 - go)), "stretch": (0.2 * held - 0.8 * held * (1 - held)) * (1 - go)}
    if t < DOWN:
        return Limb("up", "glass", held, curl=-10 * (1 - held), **shape)
    return Limb("glass", "down", go, **shape)


def coin(t: float) -> Prop | None:
    """From far above faster and faster, a small bounce in the arms, at last in under the head."""
    if t < FALLS or t >= TUCKS + 0.4:
        return None
    if t < CAUGHT:
        k = (t - FALLS) / (CAUGHT - FALLS)
        return Prop(0, MIDDLE + 0.02 * (1 - k), 0.075 + (HELD - 0.075) * k**1.7, turn=-30 * (1 - k), size=0.62 + 0.53 * k)
    away = ease(t, TUCKS + 0.05, TUCKS + 0.4)
    bounce = 0.05 * abs(math.sin(math.pi * (t - CAUGHT) / 0.26)) * math.exp(-6 * (t - CAUGHT))
    sway = 0.008 * cuddles(t)
    return Prop(0, MIDDLE + sway, HELD - bounce + 0.045 * away, turn=6 * cuddles(t), size=1.15 * (1 - away))


def cuddles(t: float) -> float:
    return track(t, (GLAD, 0.0), (GLAD + 0.35, -1.0), (GLAD + 0.75, 1.0), (TUCKS + 0.05, 0.0))


def pose(t: float) -> Pose:
    """Arms out by 0.6, steps until 2.6, the coin falls at 2.65 and is caught at 3.1, glad from 3.7, tucked away at 4.75."""
    step, late = steps(t), steps(t - 0.12)
    up = ease(t, 0.05, 0.4) - ease(t, FALLS + 0.12, CAUGHT)
    down = ease(t, FALLS + 0.25, CAUGHT + 0.08) - ease(t, GLAD - 0.1, GLAD + 0.12) + ease(t, TUCKS - 0.1, TUCKS + 0.12) - ease(t, DOWN + 0.05, DOWN + 0.35)
    toes = bump(t, FALLS - 0.2, CAUGHT + 0.02)
    weight = settle(t, CAUGHT - 0.02, 1.9, 5.5)
    glad = ease(t, GLAD, GLAD + 0.2) - ease(t, TUCKS - 0.12, TUCKS + 0.05)
    tucks = bump(t, TUCKS, DOWN + 0.1)
    dip = sum(bump(t, at - 0.2, at + 0.2) for at in (1.22, 1.67, 2.12))
    x = 0.01 * step

    def foot(side: int) -> Limb:
        return Limb(reach=(-x, -0.05 * max(-side * step, 0)))

    return Pose(
        x=x,
        lean=5 * step + 5 * cuddles(t),
        tip=0.016 * (late - step) + 0.012 * cuddles(t - 0.12) + 0.008 * step,
        rise=0.02 * up - 0.03 * dip + 0.035 * toes - 0.1 * weight - 0.045 * tucks + 0.015 * glad,
        drop=0.012 * dip + 0.04 * max(weight, -0.3) + 0.015 * tucks,
        gaze=(0.004 * step, -0.044 * up + 0.03 * down),
        face=(0, -0.018 * up + 0.004 * down),
        smile=glad if t > GLAD - 0.1 else 0.0,
        cheeks=glad,
        left=arm(t, -1),
        inner_left=foot(-1),
        inner_right=foot(1),
        right=arm(t, 1),
        coin=coin(t),
        **eyes(t, (0, "open"), (GLAD + 0.02, "happy"), (TUCKS - 0.05, "open"), blinks=(1.5, 5.5), half=0.12),
    )
