"""Shows what is below it and to its right, an address or a code: points there and looks there, looks at you, this one, waves you to it, and lowers the arm."""

from rig import Limb, Pose, bump, ease, eyes, settle, track

SECONDS = 5.4
LOOP = True
STILL_AT = 1.2

POINT, YOU, INVITE, GLAD, DOWN = 0.25, 1.65, 2.6, 3.55, 4.4


def there(t: float) -> float:
    """1: it looks at what it shows; 0: at you."""
    return track(t, (0.1, 0.0), (0.42, 1.0), (YOU - 0.1, 1.0), (YOU + 0.2, 0.0), (INVITE - 0.1, 0.0), (INVITE + 0.2, 1.0), (GLAD - 0.12, 1.0), (GLAD + 0.18, 0.0))


def shows(t: float) -> float:
    """The arm and the weight behind it: gathers, out a little too far, stays, back."""
    return track(t, (POINT - 0.13, 0.0), (POINT, -0.12), (POINT + 0.38, 1.1), (POINT + 0.56, 1.0), (DOWN, 1.0), (DOWN + 0.5, -0.05), (DOWN + 0.7, 0.0))


def arm(t: float) -> Limb:
    """Two small jabs at it; for the invitation the arm lifts, opens upwards and sweeps down to it again."""
    if t <= POINT or t >= DOWN + 0.55:
        return Limb()
    k = ease(t, POINT, POINT + 0.42) - ease(t, DOWN, DOWN + 0.55)
    jabs = bump(t, 0.95, 1.2) + bump(t, 1.2, 1.45)
    opens = track(t, (INVITE, 0.0), (INVITE + 0.35, 1.0), (INVITE + 0.45, 1.0), (INVITE + 0.75, -0.12), (INVITE + 0.95, 0.0))
    late = track(t, (INVITE + 0.08, 0.0), (INVITE + 0.43, 1.0), (INVITE + 0.53, 1.0), (INVITE + 0.83, -0.25), (INVITE + 1.1, 0.0))
    return Limb("down", "out", k, lift=k * (-39 + 45 * opens + 5 * jabs), curl=k * (-12 + 42 * late + 8 * settle(t, POINT + 0.42, 2.5, 6)), stretch=k * (0.38 + 0.1 * jabs - 0.2 * opens))


def pose(t: float) -> Pose:
    """Eyes, then the arm at 0.25, the head with it; at you from 1.8, the invitation from 2.6 to 3.5, glad at you until 4.4."""
    looks, head = there(t), there(t - 0.08)
    out, peak = shows(t), shows(t - 0.13)
    x = -0.03 * out
    opens = bump(t, INVITE, INVITE + 0.85)
    nods = bump(t, YOU + 0.25, YOU + 0.65) + bump(t, INVITE + 0.45, INVITE + 0.95)
    smile = ease(t, 0.45, 0.65) - ease(t, DOWN + 0.05, DOWN + 0.25)
    glad = ease(t, GLAD - 0.02, GLAD + 0.2) - ease(t, DOWN + 0.05, DOWN + 0.25)
    stays = (-x, 0)
    return Pose(
        x=x,
        lean=5 * head * out + 1.5 * out - 4.5 * opens - 2.5 * glad,
        tip=0.016 * (peak - out) + 0.01 * (there(t - 0.2) - head),
        rise=0.012 * out - 0.05 * nods + 0.025 * opens + 0.015 * bump(t, GLAD, DOWN + 0.3),
        drop=0.012 * nods,
        gaze=(0.022 * looks, 0.02 * looks),
        face=(0.028 * head, 0.018 * head + 0.008 * nods),
        mouth="open",
        smile=0.7 * smile + 0.3 * glad,
        cheeks=glad,
        left=Limb(reach=stays),
        inner_left=Limb(reach=stays),
        inner_right=Limb(reach=stays),
        right=arm(t),
        **eyes(t, (0, "open"), (GLAD, "happy"), (DOWN + 0.17, "open"), blinks=(YOU + 0.02,), half=0.12),
    )
