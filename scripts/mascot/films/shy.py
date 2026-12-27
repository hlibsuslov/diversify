"""Doesn't look while a secret is typed. Once one tentacle gives way, an eye peeks at you, never down, and is hidden again at once."""

from rig import STILLS, Limb, Pose, bump, ease, replace, settle, track

SECONDS = 5.0
LOOP = True
STILL_AT = 0.0


def pose(t: float) -> Pose:
    """Presses both arms on (0.9), opens the right one a crack (1.2), dares a little more (1.75), is caught and ducks (2.6), snuggles in, breathes."""
    press = bump(t, 0.85, 1.4) + 1.4 * bump(t, 2.62, 3.3)
    root = track(t, (1.2, 0.0), (1.55, 0.5), (1.75, 0.5), (2.05, 1.0), (2.58, 0.97), (2.75, 0.0))
    end = track(t, (1.28, 0.0), (1.65, 0.5), (1.83, 0.5), (2.15, 1.0), (2.6, 0.97), (2.78, 0.0))
    away = track(t, (1.3, 0.0), (1.7, 0.5), (1.8, 0.5), (2.2, 1.0), (2.6, 1.0), (2.9, 0.0))
    late = track(t, (1.42, 0.0), (1.82, 0.5), (1.92, 0.5), (2.35, 1.0), (2.68, 1.0), (3.0, 0.0))
    lid = track(t, (1.28, 1.0), (1.55, 0.25), (1.75, 0.25), (2.0, 0.0), (2.6, 0.0), (2.73, 1.0))
    duck = bump(t, 2.62, 3.25)
    return replace(
        STILLS["shy"],
        rise=0.016 * bump(t, 3.4, 5.0) + 0.015 * away - 0.05 * duck,
        drop=0.016 * duck,
        lean=-3 * away,
        tip=-0.012 * late + 0.012 * settle(t, 2.8, 1.6, 4.5) * (1 - ease(t, 3.6, 4.2)),
        left=Limb("over", lift=2 * press, curl=5 * press),
        right=Limb("over", lift=2 * press - 21 * root, bend=-12 * end, curl=5 * press - 12 * end, reach=(0.012 * end, 0.0)),
        eyes="open",
        lids=(1.0, lid),
    )
