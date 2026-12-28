# Telegram in Settings › Notifications

Status: built 2026-12-26. Code: `apps/web/src/features/settings/telegram-card.tsx` (the card), `telegram-setup.tsx` (the bot's form),
`telegram-bind.tsx` (the account's form, the bind step), `telegram-reports.tsx` (what is sent).

## Problem

A connected bot took 984 px on a 390 px phone and 700 px on a desktop, before the first report switch:

- seven rows of one weight, five of them for things done once a year (move, change, disconnect);
- the account was shown twice and clearly nowhere: a bare Telegram ID, and a username field that is not the account bound now but
  the one that may bind next;
- "Allowed to bind" and "Re-bind" were two halves of one act;
- the rows sat in a wrapper, so the card's edge-to-edge layout did not reach them: double padding and gaps.

## Structure

The card answers, in this order: does it work, what is left to do, who is it, what can I do.

1. Head: the state as a badge. A description only while nothing is set up.
2. A refused bot says why. An unopened bind link is the one next step, with the only primary button.
3. Two groups: **Bot** (picture, name and texts, each editable; its name opens the chat) and **Account** with "Change". Another bot is
   connected by disconnecting this one; there is no replacing a token in place.
4. One line of actions: "Send test", and "Disconnect bot" at the far end ("Cancel setup" while nobody is bound).

One view serves every state (waiting, connected, moving, refused): parts appear and go, nothing changes places. The account's "Change" opens a form in the
card, not a dialog: the master password is the dialog.

The reports are one list in the order money moves. Four headings over six rows said nothing the rows don't.

## Rules

- **The account shown is the one that is bound.** `boundUsername` is what Telegram said when the account bound or last wrote; `ownerUsername` is
  only who may bind next and is never shown as the recipient. The id stays beside the name: it is what the server checks.
- A new account is named and gets its link in one step. The link is asked for first and the username saved after, so a wrong password changes
  nothing. The account bound now keeps the reports until the link is opened.
- Not changed: every bind link needs the master password, the code is shown once and lives in the tab's memory, the token is write-only.
