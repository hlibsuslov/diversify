"""It did not work out: takes it in with a blink, the eyes slant, it turns pale and sinks, the peak droops last; one slow breath."""

from rig import STILLS, Limb, Pose, bump, ease, eyes, replace

SECONDS = 5.2
LOOP = False
STILL_AT = SECONDS


def pose(t: float) -> Pose:
    sinks = ease(t, 1.2, 2.9)
    droops = ease(t, 2.35, 3.5)
    breath = bump(t, 3.5, 5.1)
    outer = Limb("down", "flat", ease(t, 1.4, 3.1), curl=5 * breath)
    inner = Limb("down", "flat", ease(t, 1.3, 3.0))
    return replace(
        STILLS["sad"],
        sunk=sinks,
        pale=ease(t, 0.98, 1.9),
        rise=0.014 * bump(t, 0.9, 1.7) + 0.03 * breath,
        tip=-0.035 * (sinks - droops) + 0.008 * bump(t, 3.0, 3.75) - 0.006 * breath,
        left=outer,
        inner_left=inner,
        inner_right=inner,
        right=outer,
        **eyes(t, (0, "open"), (14.5 / 15, "sad"), blinks=(6.5 / 15,)),
    )
