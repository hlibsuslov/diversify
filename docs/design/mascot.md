# The mascot

A small sky-blue octopus, the brand's symbol in the terminal, the panel, the README and PDFs. This page describes it closely enough that a
developer, an illustrator and an animator each get the same character. How the terminal uses it: [cli.md](cli.md), "The mascot".

Settled by the owner: the palette, four tentacles, wide-set upright eyes with the glint in the upper left, no name, the 22 moods, the
pixel form for the terminal alone and 3D everywhere else, the approved 3D master, no mascot at a question about money, and (2026-12-27) that in the panel
it lives: it passes the time, reacts to the pointer and a press, has thoughts, and has a place of its own on a page. Since 2026-12-27 **the mascot takes the place
of the hlixli mark**, step by step everywhere, and stands on pages, in menus, windows and notifications with a mood that follows their state. What is marked **(proposal)** is
not confirmed by the owner yet.

Code: `packages/shared/src/mascot/` (`body.ts` parts and colours, `clips.ts` moods, `act.ts` time), drawn by `apps/mcp/src/cli/ui/mascot.ts` in the
terminal. The panel has it in 3D only, from `scripts/mascot/`: `mascot.tsx` inside the app, `mascot-picture.tsx` and `mascot-cover.tsx` before it opens
(`apps/web/src`).

## Who it is

The engine's face. It shows what the engine is doing right now, so that a glance is enough; the words beside it say it exactly.

- **Temperament**: calm, attentive, diligent, a little shy. Glad about finished work, quiet about failure. At rest it looks straight at you.
- **It answers for the work, not for the market.** It is glad that a buy went through, never that a price rose, and it is not sad about a loss.
- **It has thoughts**, in the panel's top bar only: a line under the name, now and then. Its own are dry and kind; the news of the market are plain facts.
- **It never** speaks to you (no speech bubbles, no "I" in the copy), advises, forecasts, urges, begs for attention, jokes about money, blames the owner, or looks at
  a secret. It has no name, no gender and no family: there is one of it.

## Two forms

| | Pixel | 3D |
|---|---|---|
| What it is | The terminal's own drawing: 20 columns × 8 rows, flat colours | Soft vinyl render of the same creature |
| Use | **The terminal, and pictures of it. Nowhere else** | The panel, the tab's icon, the README, PDFs |
| Size | 10 × 4 cells | A square from 48 px in the panel, the figure about three quarters of it; 136 px (`h-32`) before the app opens; the tab's icon from 16 px |
| In print **(proposal)** | None | From 18 mm, at 300 dpi or more |
| File | Drawn from the pose | WebP with transparency: sheets for the panel (`sheets.py`), 288 px for the screens before it, 512 px for documents |
| Clear space **(proposal)** | A quarter of its height on every side | A sixth of the figure's height, measured from the figure, not from the file's edge |

- Never a third form (outline, flat vector). The stickers and emoji for Telegram are the 3D one.
- **One mascot per view, beside the one that is the mark**: the mark is in the top bar and says how the engine is; a page, a window over it and a
  notification may have one each. One on a page of a document. An opened batch in Activity has its own beside it while it is bought.
- **It has a place of its own**: a slot in the layout, level with the element it belongs to, kept from the first paint on. Its mood changes, its place doesn't: it
  doesn't stand on a line at random, turn up beside something, or leave a gap.

## Anatomy

Left and right are always the viewer's. The head is the whole body: no neck, no torso. Under it are four tentacles in a row: outer left, inner left,
inner right, outer right. **There are no arms: a raised arm is an outer tentacle, so the count stays four.** The inner two leave the ground
only in a hop and while it taps (`confirm`).

| Part | Pixel, at rest | 3D, measured on the master, `docs/media/mascot/rest.webp` |
|---|---|---|
| Whole figure, width : height | 18 columns × 8 rows: 1.01 : 1 | 764 × 721 px: 1.06 : 1 |
| Head, width : height | 16 columns × 6 rows: 1.2 : 1 | 676 × 558 px: 1.21 : 1 |
| Outline of the head | Rows 4, 8, 14, 16, 16, 16 columns wide | One curve, widest 76% of the way down; the base is 91% of the full width |
| Peak (the "bump") | 4 columns: 25% of the head's width | 30% of the head's width at 11% of its height, flows into the shoulders at 20% |
| Eye, share of the head | 3 columns × 2 rows: 19% × 33% | 117 × 175 px (2 : 3): 17% × 31%, corners rounded by 28% of its width |
| Eyes, place on the head | Centres 8 columns apart: 50% of its width; 67% of the way down | Centres 305 px apart: 45%, the gap is 1.6 eyes wide; 63% of the way down |
| Glint | 1 column × 1 row, upper left of the eye | 36 × 50 px: 31% × 28% of the eye, 12 px in from its left and upper edge |
| Tentacle | 2 rows long: 33% of the head's height; 3 columns thick, 2 at the tip | Inner 29% long, outer 24%; 18 to 20% of the head's width thick, round end |
| Tips | Outer reach 1 column past the head | Outer reach 6 to 7% of the head's width past it; inner tips turn slightly outwards |
| Gaps between tentacles | 1, 2, 1 columns | 5%, 9%, 5% of the head's width |

- **Pixel ratio.** A drawn pixel is half a terminal cell. In the recorded terminal (cells of 9 × 20 px) 4.5 × 10.
  Never draw it with square pixels: the octopus turns into a crab.
- The pixel face stands half a column right of the head's middle (three columns can't be centred on sixteen). The 3D face is symmetric. Leave both.
- **Two more bodies** in pixels. Low: one row shorter, shoulders wider (6, 12, 14, 16, 16, 16), one row of tentacles; for sitting, sleeping, a crouch.
  Air: drawn out (4, 8, 12, 14, 14, 14); only in a hop or while swimming.
- **Place in the 3D file**: the figure takes 75% × 70% of the square; the base of the head lies 71% of the way down. Every upright still
  keeps the head's size and place, so moods can be faded into each other; `sleep` and `sad` are lower and wider.
- **Material**: matte silicone, one surface, no seams or texture. One soft light from the upper left. Straight front view, no floor, no shadow, no glow.

## Colours

| Part | Calm | Pale: fright, worry | Night: asleep |
|---|---|---|---|
| Crown (upper two rows) | `#86D6FA` | `#BCE4F5` | `#5AAAD0` |
| Body | `#68C9F5` | `#A3D8EF` | `#4C9CC4` |
| Tentacles, raised arms, arms over the eyes | `#4AADDB` | `#7DB8D6` | `#3A7FA6` |

Eyes and mouth `#0E1B28`, glint and wide eyes `#FFFFFF`, cheeks `#F7A8C4`, pen `#FFD98A`. In 3D the glass and the coin are `#FFD98A` too, so that every
object it holds has one colour **(proposal)**. In 3D these are the colours of the material; light moves them (on the master: crown about `#8ED5F4`, body
`#6CC6F1`, tentacles `#44A2CB`).

Contrast, computed from the tokens in `apps/web/src/index.css`:

| Colour | Light page `#F8FAFD` | Dark page `#070E1B` | On the body |
|---|---|---|---|
| Body `#68C9F5` | 1.8 | 10.3 | – |
| Tentacles `#4AADDB` | 2.4 | 7.6 | 1.4 |
| Eyes `#0E1B28` | 16.7 | 1.1 | 9.3 |
| Cheeks `#F7A8C4` | 1.8 | 10.4 | 1.0 |
| Pale body `#A3D8EF` | 1.5 | 12.5 | – |
| Night body `#4C9CC4` | 2.9 | 6.3 | – |

- On light the silhouette is under the 3 : 1 that a graphic with a meaning needs: there the face carries it, and words always say the same.
- Not on the panel's accent: on `--primary` the body has 3.4 : 1 in light and 2.7 : 1 in dark, and the two blues fight. Page, card and muted
  surfaces only: no circle, tile, frame or photo behind it.
- Its blues are not a token of the panel. Buttons, links and charts keep `--primary`; the mascot's sky blue appears only in the mascot.

## Expression

| Part | State | Means |
|---|---|---|
| Eyes | open, with a glint | Attends: to you, or to where it looks |
| | lower half only (`down`) | Reads or writes something below |
| | a flat bar on both (`shut`) | A blink, 0.1 s; never a mood |
| | arches, open downwards (`happy`) | Glad |
| | arcs, open upwards (`asleep`) | Asleep |
| | slanted, inner ends high (`worried`) | Sad |
| | white, small pupil (`wide`) | Startled. The only mood with whites |
| | left a bar, right open (`doubt`) | Unsure |
| | left a bar, right behind a glass (`glass`) | Examines closely |
| | covered by both outer tentacles (`hidden`) | Does not look, on purpose |
| | the upper half over the lowered tentacles (`over`); in 3D one eye beside its tentacle | Peeks: at you, never down at the secret. In motion, or while the password is shown |
| Gaze | straight; up; aside | You; what it waits for or has thrown; searching or reading |
| Mouth | none | The rule |
| | small; open | Pleased; overjoyed (and once, for half a second, the shock in `sad`) |
| Cheeks | pink | Glad; only together with arched eyes and a mouth |
| Arms | one raised | Greets, throws, holds the pen or the glass, keeps the balance |
| | both raised | Joy with arched eyes, fright with wide ones |
| Tentacles | standing; flat; tucked in; tapping | At ease; asleep or sunk; sits; waits for the network |
| Shoulders | a pixel wider on each side (`full`) | Breathed in. Pixel form, in motion only |
| Lean | one side | Interest or a question. Never more than about 8° |
| Tone | calm; pale; night | Fine; something is wrong; the light is off |
| Marks | `?` `…` `z` `!` `✓` `✗`, bubbles, a ball | Pixel form only, beside the body, never on it |

- **The eyes have no pupils**, so a gaze moves the whole eye, both by the same amount: in pixels 1 column or 1 row, in 3D 6% of the head's width aside or
  8% of its height up. Size and distance stay.
- **The glint is in the upper left in both eyes**, wherever it looks. In a terminal a cell holds two colours, so there it moves to the right or goes out
  when the eye crosses a cell.
- One idea to a mood, read in this order: eyes, tone, arms, mouth. Pale only with `alarm`, `away`, `sad`; night only with `sleep`; never red or green.
- Every mood differs from every other by shape alone, without colour. A test holds that with the marks; without them it was checked on 2026-12-27.

## The 22 moods

"3D" is what the big form shows. Marks are left out of 3D. The panel uses 3D only before the app opens; the rest is for documents.

| Mood | Feeling | Pose when still | Where | 3D |
|---|---|---|---|---|
| **How things stand** | | | | |
| `rest` | Calm, all yours | Upright, eyes open, four tentacles down | Prompt; panel: all is calm, nothing here yet | The master |
| `menu` | Follows what you type | Eyes lowered | Terminal menu | Same |
| `shy` | Discreet | Both outer tentacles over the eyes | A secret is typed; panel: vault password, setup | Same; a strip of face stays free |
| `sleep` | At peace | Low, night tone, eyes closed, tentacles flat, `z` | Vault locked | Same, no letters |
| `alarm` | Startled, stop | Pale, wide eyes, arms half up, `!` | Buying stopped | Same, no mark |
| `guest` | "Who is it?" | Leans left, `?` | Terminal: not signed in | Same |
| `away` | Puzzled, strains to hear | Pale, leans right, left eye a bar, `?` | No answer from the engine | Same, no mark |
| `wait` | Patient | Sits, tentacles tucked, looks up, `…` | Something is on its way; panel: empty until the engine has worked | Same, no mark |
| **Something goes on** | | | | |
| `connect` | On its way | Swims: drawn out, tentacles trail, bubbles | Terminal: connecting | Same |
| `read` | Absorbed | Eyes lowered, leans along the line | Terminal: the answer is read | Same |
| `login` | Expects you | Leans left, one arm up | A sign-in, a code or your decision is waited for | Same |
| `look` | Curious | Leans and looks right, left arm out | Step `pending`; panel, still: nothing matches the filter | Same, and the eyes look right |
| `check` | Exacting | Glass before the right eye, left eye a bar | Step `quoted` | Round glass with a yellow ring |
| `sign` | Concentrated | Eyes lowered to the pen in its right arm | Step `simulated` | Same pen, no paper |
| `send` | A throw, and hope | Leans left, right arm up, looks up, a ball | Step `signed` | The ball is a blank yellow coin |
| `confirm` | Holds out | Looks up at the ball, small and far, right arm out for it, one tentacle lifted: taps | Step `submitted` | Same, no ball |
| **Something happened** | | | | |
| `hello` | Glad to see you | Leans left, waves, arched eyes, small mouth, cheeks | Just signed in; panel: sign-in of a returning owner | Same |
| `resume` | Relieved | Arched eyes, both arms out, no mouth | What waited goes on; a deposit is seen; the connection is back | Same |
| `glad` | Content, a nod | Arched eyes, small mouth, cheeks, arms down, `✓` | One thing bought or sent | Same, no mark |
| `happy` | Overjoyed | Arched eyes, open mouth, cheeks, both arms up, `✓` | A whole basket bought; panel: the vault has opened | Same, no mark |
| `partial` | Half and half | Leans right, left arm raised under `✓`, `✗` on the other side, left eye a bar | A part failed | Same, no marks: weaker than the pixel form |
| `sad` | Disappointed, no drama | Pale, sunk, slanted eyes, peak droops right | All of it failed | Same |

## Where it stands

**Terminal**: as in cli.md. **Panel**: "moves" goes on while the thing goes on; "once" plays once and stands; the rest is a still.

| Place in the panel | State → mood | Square |
|---|---|---|
| **The mark** in the top bar, on every page, with the word "Diversify" beside it (`engineMood`) | The first that is true: no answer, or Home's data failed → `away`; buying stopped → `alarm`; vault locked → `sleep`; an event just now → its mood; money between chains needs the owner → `login`, still; a transaction under way → its step; something on its way → `wait`; else it passes the time: `vibeSway`, `vibeHum`, `vibePlay` in changing order. Buys that are only held don't change it: they can stay for days. Good news never covers a failure that is still shown. The amounts are hidden → `shy`, once | 52 px; a step plays one round and stands, events once |
| **Its thoughts**, a line of 11 px under the name (`thoughts.ts`) | `think`, 6 to 8 s, every one to three minutes and at once on a press. News: the 24 h change of a token in a basket or the watchlist, at most an hour old, none while the amounts are hidden. None at all while the mark has something to say, a window is open or a page has just come, on a phone, and where the tabs need the room | |
| **Any figure in the panel** (`LivelyMascot`) | The pointer is on it → `perk`; a press → `giggle`; four in a row → `dizzy` | |
| **Portfolio**, in the middle of its first line, between the strategy chosen and the kind of trades | Counts once as you come, `count`; another strategy → `look`; the amounts are hidden → `shy`, still. Otherwise it stands: the page is for analysis, and the figures have it to themselves. Neither glad nor sad about a price | 68 px |
| **Strategies, Baskets, Tokens**, left of their switch | Several are on `juggle`, one `rest`, none or stopped `wait`; a transaction → its step; Baskets `sign`; Tokens `look`, also at another search | 85 px |
| **Activity**, left of its switch | Reads as you come, `read`, then feels the newest good news; news while you look: read, then `resume`, `glad`, `happy`, `partial`, `check`, `sad`; something under way `wait`; another filter `look` | 72 px |
| **Every settings page**, right of its title (`mood` in `settings-map.ts`) | Its page's mood once: Overview `perk` when nothing needs you, else `rest`; Mode & limits `check`; Buying `send`; Cross-chain `connect`; Deposits `resume`; Account `hello`; Security `shy`; Agents & API keys `sign`; Notifications `login`; Networks & keys `look`; Data sources `read`. Then its eyes follow the mouse, `gaze`. Help: `guest` | 80 px, on a phone 64 |
| **What you do on a page** (`meta.answers` of a request, `play()`), once the server has confirmed it | On, saved `nod`; off, removed, discarded `shrug`; a test passed `glad`; failed `sad`; a secret shown `shy`. Nothing at live trading and the emergency stop. The page's figure answers, or the mark while that is out of sight | |
| **Windows where something is named or typed** (`window-form.tsx`) | Waits `login`; you write `sign`; a password or a key `shy`; done `glad` or `nod` | 60 px |
| **A new API key** | Waits for a name `login`; has one `sign`; made → `glad`, then `shy` over the secret. The question that grants the rights has none | 72 px, on a phone 48; moves |
| A service key | `rest`; typed → `shy`; tested `check` → `glad` or `sad` | 60 px; moves |
| **A new strategy**, beside the title | Name `sign`, deposits `resume`, what to buy `look`, when `wait`, where to `confirm`; the rest and Review `rest` | 60 px; one round a step |
| **Pop-ups about the engine** (`toast-mood.tsx`) | Deposit seen, released, resumed, a strategy switched on → `resume`; one bought or arrived, a strategy created → `glad`; a whole basket → `happy`; a part failed, money came back → `partial`; failed → `sad`; tries again → `wait`; its fate is not known → `check`; stopped from elsewhere → `alarm` | 48 px, the slot every pop-up has for its icon; once |
| The pop-up of buys you started | `look` → `check` → `sign` → `send` → `confirm`, `wait` when it waits; then it goes, and each batch is told in its own | The same; moves |
| The connection's pop-up, after 10 s without an answer | `away`, stays → `resume` | The same; once |
| **Sign-in** (`signInMood`), alone over the heading | Returning owner `hello`; the wallet is asked → `wait`; another wallet than the owner's → `rest`, shakes its head; no answer → `away`; the session ended, else → `rest` | 3D, 136 px; `hello` once |
| **Vault locked** (`MascotCover`) | Asleep; you click into the field or type → awake; something typed, or a passkey is asked → covers its eyes; the password is shown → peeks with one eye; emptied → arms down; wrong → shakes its head, then looks at you kindly; opened → arms open, a hop | 3D, 136 px; moves from one to the next |
| **Setup** | The first screen `hello`, once (a wrong code: shakes its head); wallets `rest`; choosing a password: as over the locked vault, awake from the start; words `shy`; backed up `happy` | 3D, 136 px, 96 px in a low window |
| The engine can't be reached at start | `away` | 3D, 136 px |
| **Windows with a password or a key**: backup, restore, phrase, key, password, passkey, sessions, Telegram, terminal | `rest`; something typed, or the secret is on the screen → `shy`; wrong password → shakes its head; phrase backed up → `glad` | 72 px, on a phone 48; 48 beside a key or a phrase |
| **Result** of a transfer, of a conversion of several assets | Its step, `wait` when it waits → `glad`, `partial`, `sad`; not known → `check`. A failure keeps its red or amber icon | 48 px, in the headline; moves |
| **Connect an AI**, bind Telegram | Address not reachable yet `connect`, one round; waits for the code or the first call `login`; connected while you watch `hello` | 48 px, moves; `hello` once, 72 px for an AI |
| **An opened batch** while it is bought | What its line says: the step, `wait` when nothing moves, then its end, the same as in the pop-up. Over when opened, or cancelled: none | 48 px, in the free gutter beside the buys; moves |
| **An empty page**, a block in the middle: the mascot, a title, one line, the button | No strategy is on yet: `rest`; one is: `wait`. System log: `rest` | 104 px; one round |
| **An address and its QR code** (`address-window.tsx`) | Points at it, `present`; copied → `nod`; a deposit to it, seen or confirmed → `receive`. Beside the title, never beside the code: a camera has to read it | 60 px |
| **Windows where something is looked up or worked out**: tokens, the price list, companies, routes, a basket on several chains, books, an error in full | `look` at a list, `check` at a sum or a comparison, `read` at an error, `sign` at Home's layout | 48 to 60 px, in the head; one round |
| **A question before something is removed or left** (`ConfirmDialog figure`), not about money | Removed for good `guest`; left or signed out `shrug`; the vault locked `sleep` | 48 px; one round |
| A list that a filter or a search emptied; the asset finder with nothing found | `look` | 64 px, in the list's row or in the middle; one round |
| Home before the first buy, left of the heading | As an empty page | 80 px; one round |
| A page whose data did not load | `away`, the warning icon in the title, "Try again" | 104 px, the same block |

**None, and why**

| Place | Why |
|---|---|
| Any question or confirmation about money: buy, withdraw, live trading, stop, a lane's approval, a key's limits, a transfer's review | A mood would push |
| "A move needs you" as a pop-up; a page that broke | The warning icon says that you must act |
| Table rows, charts, a line with an amount | Figures come first |
| Plain pop-ups: copied, saved, paused, renamed, deleted, signed out, an action refused | You did it and see it; the mascot answers for the engine only |
| The stop banner, notices on Home; a pop-up when you stop buying yourself | The banner and the mark show it already |
| Account menu, row menus, a topic of Help | The mark is beside them; a topic has no state |
| Small blocks on Home, errors inside a page | Several at once; the warning icon says more |
| The asset finder while it has a list | Room is for the table |
| As a pattern, watermark, bullet, avatar of a person, button | It is somebody, not an ornament |

**As the mark**: the favicon is `rest` cut to its edges (`cut.py --icons`); the start-up screen shows the
3D `look` loop while the panel loads, where the sign-in screen has its mascot; the README opens with the 3D `hello` loop.

## Motion

- **In the terminal and in windows it moves only while something happens**, and reacts to an event once. A locked vault and a prompt stand still.
- **In the top bar and on a page it lives**: after what it does there it passes the time, with calm stretches (on Portfolio it stands); three minutes without news, and it mostly rests. Nothing
  changes because a page is scrolled: at speed several moods flashed by.
- **It can be calmed**: Settings › Account, "Mascot: lively / calm" (`lib/mascot-pace.ts`): no idling and no thoughts; states and reactions stay.
- An idle figure draws 15 pictures a second and nothing in a hidden tab: about 4.5% of one core in a production build (2026-12-27).
- **Every mood has a motion and a still; the place decides which one plays.** The eight of "How things stand" are one picture unless the place asks for
  more: `director(true, { idle: true })`, or `idle: true` in the act given to `poseOf`. That is for a place about the mascot itself (a gallery, a document),
  not for a screen of the product. `lengthOf(mood, true)` is then `null`: it goes round.
- Pixel: a picture every 80 ms, a pure function of mood and time. A crouch before and after each hop, peak and tentacles 80 to 160 ms behind a lean, a blink
  of 100 ms at uneven times. From one mood to the next 160 ms, behind closed eyes; a gesture is held for at least 480 ms, an end is shown at once.
- Pixel, how to move it: the eyes go first, then the head. A lean goes from side to side by way of the middle. What it reacts to is there before it reacts (the
  `✗` in `partial`). Open eyes become arches and back behind a blink. A clip begins in a pose that can follow rest, and its last picture leads to its first.
- 3D in the panel: the films as sheets of pictures (`sheets.py`, about 120 KB each, fetched when first played), so `mascot.tsx` can start one, end it on its
  still and fade from mood to mood in 140 ms. Before the app opens it is stills that cross-fade, `hello` as a film played once, and over a password `MascotCover` walks through the pictures of `cover.webp` (`cover.py`) from one state to the next.
- **The password never reaches the mascot**: it is told only that something is typed, that it is shown, that it was wrong. Its eyes don't follow the text.
- 3D films of all 22 moods, 2 to 5 s, camera fixed: `docs/media/mascot/<mood>-loop.webp` goes round, `<mood>-once.webp` ends on its still. They
  are for the README and web documents. `films/<mood>.py` has the exact numbers.
- Two movements in the panel are CSS and play once: in 3D `happy` hops (7% of the picture, 0.5 s); a wrong password shakes the figure from side to side.
- Limits: a breath up to 4% of the head's height, a squash 6%, a lean 8°, a hop 11% of the figure's height. No spin, zoom, confetti or trail.

| Pixel, `idle` | What moves |
|---|---|
| `rest` | Breathes (3.2 s), blinks, and every 13 s looks aside and is back with you |
| `menu` | Its eyes follow the line; then it looks up at you for what comes next |
| `shy` | Peeks over its arms for 1.1 s, ducks, peeks for a moment, ducks |
| `sleep` | Breathes slowly (4.8 s); the `z` rise from beside its head as the breath goes out |
| `alarm` | Jumps once and trembles for half a second; then looks left and right, on its guard, and shivers every 4.8 s |
| `guest` | Tilts its head to one side, then to the other; the `?` changes sides |
| `away` | Straightens up, holds an arm up for a signal, moves it about, then listens again |
| `wait` | Looks at you, its weight on one side; up again, the `…` comes back; then the other side |

| 3D film | What moves |
|---|---|
| `rest` | Breathes without a stop, blinks, glances aside and back, sets one foot down again |
| `menu` | Its eyes follow the line, the head after them; it looks up at you once |
| `shy` | Both arms over the eyes; opens one a crack, looks at you, hides, snuggles in. Never looks down |
| `sleep` | One long breath, peak and ends behind it; the end of one tentacle twitches twice |
| `alarm` | On guard: holds its breath, the pupils go left and right, a blink, a small shiver. No jump: it may last for hours |
| `guest` | Tilts to one side, waits, tilts to the other, a slow blink; its eyes stay on you |
| `away` | Leans in to listen, holds an arm up for a signal and turns it slowly, lowers it, narrows one eye |
| `wait` | Rolls its weight from side to side over tucked tentacles, looks up, a slow blink |
| `connect` | Swims on the spot: gathers, pushes off, glides with its tentacles together. Two strokes |
| `read` | Two lines word by word, the gaze jumps back after each; looks up at you in the third |
| `login` | Looks at you, at the code on the right, at you again; two small waves |
| `look` | Left, then far to the right with an arm out, then up; begins and ends in `rest` |
| `check` | The glass goes over the quote with the eye in it, stops, comes closer; a look over the glass |
| `sign` | A tall loop, small strokes, a long flourish; lifts the pen and looks at you |
| `send` | The hand opens on a coin; crouch, hop, throw; the coin turns once and is gone, the eyes stay after it |
| `confirm` | Taps all four tentacles in a row, twice; looks up and holds an arm out; looks round |
| `hello` | Gathers, throws the arm up, three waves, each smaller; the head leans against them |
| `resume` once | Gets up from `wait` with a small lift, arms out, glad; then ready |
| `glad` once | A nod with shut eyes; comes up with arches, smile and cheeks |
| `happy` | Hop, a dance from side to side, a higher hop, a breath |
| `partial` once | Glad at what is on the left, arm up; looks to the right, one eye narrows |
| `sad` once | Two blinks, the eyes slant, it pales and sinks, the peak droops last |
| `vibeSway` | Hears a tune: sways, taps, dances with its shoulders with shut eyes |
| `vibeHum` | Hums, its eyes follow something that passes, stretches, sighs |
| `vibePlay` | Balances a coin on its peak, nearly drops it, catches it, puts it away |
| `perk` once | Up on its toes, head tilted, one arm half up; stays so while the pointer does |
| `giggle` once | Squashed at once, springs back, laughs, wriggles |
| `dizzy` once | Reels in ever smaller circles, sits down, shakes its head |
| `gaze` | No film but a table of 9 × 9 directions; the panel picks the picture by the pointer |
| `nod`, `shrug` once | A firm nod with a salute; both arms open, head tilted |
| `think` | An arm at its chin, eyes up; they light up, and it looks at you |
| `count`, `juggle` | Touches four coins one by one; keeps three going, the last lands on its peak |
| `present`, `receive` | Points at what is below and to its right; catches a falling coin with both arms |
| `wow` once | Eyes down, leans in, a blink, wide eyes, the arms go up, on its toes with an open mouth. Not in use |

**`prefers-reduced-motion`**: the still picture, at once, no fade. The rule in `index.css` stops CSS animations, but neither a timer nor an animated
WebP: `mascot.tsx` asks the media query itself and doesn't follow the pointer then, a film sits in a `<source media="(prefers-reduced-motion: no-preference)">` over the still. The terminal
has `DIVERSIFY_REDUCED_MOTION=1`. It never moves to say "look here".

## Accessibility

- **In the product it is decoration**: `aria-hidden` or `alt=""`, because the heading or the line beside it says the same. If it is the only thing that
  says something, the words are missing: add them. It is never focusable and never a target.
- **Alone in a document it has a meaning**: say who, what it does, and why. "The diversify mascot, a small sky-blue octopus, asleep: the vault is locked."
  Not "cute octopus", not the name of the mood. A second picture of it on the same page has `alt=""`.
- A change of mood is not announced: the status text beside it is the live region.

## In PDFs and print

- At most one on a page and two in a document, on white, outside the text column or at the end of a section. Not beside a price, a percentage or the risk
  note ("Keep in mind").
- **The one-pager** (`node apps/web/scripts/one-pager/build.mjs`, `docs/diversify-how-it-works.pdf`): 3D `hello` in the upper right corner of page 1, `rest`
  in the engine's card on page 3. The diagram on page 1 is about amounts and stays without one.
- 3D: the 512 px files reach 43 mm at 300 dpi; for more, the originals (1024 px, not in git).
- In grey it still reads: crown 80%, body 74%, tentacles 64%, eyes 10% lightness.

## Telegram: stickers and emoji

32 moods in four packs, made by one command from the same puppet (`rig.py`), so they are the same character:

```bash
py -3 scripts/mascot/telegram/make.py --ffmpeg <ffmpeg>    # all of it, to scripts/mascot/telegram/out (not in git)
py -3 scripts/mascot/telegram/make.py --draft love wait    # a sheet of these moods, to look at
```

- **Stickers** are 512 px with a white edge, **emoji** 100 px without one. An emoji has its own framing: what flies about is larger and closer, because it is
  read at 20 px. Each has a still and a loop of 2.8 s; `make.py` names Telegram's limits and holds them.
- `moods.py` says what each does, its plain emoji and its place: Telegram shows eight in a row, so each eight belong together.
- The emoji are out: [moving](https://t.me/addemoji/kit_629e24c4a2_by_hlixli_mosaic_bot), [still](https://t.me/addemoji/kit_4e28d13541_by_hlixli_mosaic_bot).
  Their ids are in `published.json`. A changed picture is a new set, so look at every one before it goes out.
- They are for people's chats, so here it may have things, letters and brows that it never has in the panel. The panel and documents keep their 22 moods.
- **In the bot** it is on the portfolio picture (`card.py` writes its pixels), and in the test message and "Vault locked" as a custom emoji. Telegram shows that
  only when the bot's owner has Premium, else the plain emoji. Never beside an amount, a failure or a question.

## Do and don't

| Do | Don't |
|---|---|
| In the panel use `<Mascot>`, in a document the still from `docs/media/mascot` | Redraw, trace, recolour, mirror (the glint would change sides) or crop it |
| Choose the mood by what is happening | Choose it to cheer up a screen |
| Leave it out when room is short: figures matter more | Shrink it below its smallest size, or put it where there happens to be room |
| Keep it calm about failure: `partial`, `sad`, once | Repeat, enlarge or animate a failure |

## Making a 3D picture

**Stills** are the 14 approved ones in `docs/media/mascot`; the other eight are taken from their films. **Films** are made by code from the approved stills:
`rig.py` bends, squashes and moves their layers, `films/<mood>.py` says when; `preview.py <mood>` shows one on both grounds and checks it. So the character
can't drift, and a loop closes exactly. Take a picture only if all of this holds:

1. Four tentacles, counted: on the ground + raised = 4, and nothing hangs where the raised one was.
2. One glint in each eye, both in the upper left; no glint in closed or wide eyes.
3. Eyes level and of one size, centres 45% ± 3% of the head's width apart, except where the mood changes one of them.
4. A mouth and cheeks only in `hello`, `glad`, `happy`, `wow`. No letters or signs, no object but the glass, the pen or the coin.
5. Seen from the front, nothing cut off; in upright moods the head is as large and in the same place as in the master (± 3%).
6. Transparent corners, no glow or floor, checked on `#F8FAFD` and on `#070E1B`. In a loop also: no tear or gap where a layer bends.

## A new mood

1. There has to be an event that none of the 22 says. Try the closest one first; the owner agrees to a new one.
2. Build it in `clips.ts` from parts that exist: a state (one picture), something going on (`loop`, with a `still`) or an event (`lasts`, ends in a pose
   that can stay). A new part goes in `body.ts` and needs its own line under "Expression".
3. `apps/mcp/test/cli-mascot.test.ts` must pass as it is: different from all others by shape alone, two colours to a cell, marks beside the body.
4. Add a row here and in cli.md. If the words beside it don't already say what it shows, write them first.
5. 3D: `films/<mood>.py`, the check above, `cut.py <mood>`, `sheets.py <mood>`; for the screens before the app opens also `PANEL` in `cut.py` and
   `PictureMood` in `mascot-picture.tsx`.
