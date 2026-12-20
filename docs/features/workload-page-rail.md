# The figures beside the groups

Agreed with the user on 2026-12-20, from the layouts compared that day (the right
column with the figures and an index was picked).

## What it is for

On a wide window a VM's or a container's page leaves both sides empty, and its figures
scroll away with the groups. With this feature the figures stand in a column of their
own at the right, always on screen, with the page's groups listed under them as links.
The groups themselves do not change.

## The specs it changes

Written by the design session with this file, and agreed with it:

- `specs/UI.md`, Workload pages: the layout (the two columns, the figures card, the
  index), and the Phones line.
- `specs/UI-VM.md` and `specs/UI-CONTAINER.md`, Figures: the card on a wide window, the
  row otherwise.

The builder edits none of these. It reports each sentence its work makes untrue, with
file and line.

## Decisions

- **The groups' column stays as it is**: its width, its cards and their order.
- **The second column is for wide windows only**, 1280 px and up, where the groups'
  column keeps a useful width beside it. Narrower, and on a phone, the page is today's.
- **The figures card is a second form of the same figures**, from the same items the
  row is built from: one place says what a VM's or a container's figures are.
- **The address has a copy button**, before it, so the address ends at the card's right
  edge with the other values.
- **A rate's unit follows its label** ("Disk MB/s"), so the numbers end at the right
  edge.
- **The index is plain links**: it does not mark the group in view.
- **The Host pages keep their full width**, and the New VM and New container forms the
  single column. The backlog's "Pages come in two widths" ends with this feature.

## Verification

- The frontend's unit tests for what is pure (which lines a card has for a set of
  figures).
- The pages themselves, driven in a browser against tini (`CODING-RULES.md` §14): the
  dev server proxied to tini's Wisp, with one throwaway VM and one throwaway container
  the builder makes and deletes when done. The user's own workloads there are not
  started, stopped or changed.

## Milestones

### 1. The figures stay on screen

- In a window 1440 px wide, a running VM's page shows a card titled "Right now" at the
  right of the groups; with the page scrolled to its end the card is where it was.
- The card shows the address with a copy button before it, the host name, the uptime,
  CPU with a meter as wide as the card, and "Disk MB/s" and "Net MB/s" each with its
  two rates. The values end at the card's right edge.
- A running container's card shows the address, the local name, the uptime, CPU, and
  memory: with a meter when the container has a memory limit, without one otherwise.
- The copy button puts the address on the clipboard and says "Copied".
- A stopped workload's card says "Stopped", a paused one's "Paused".
- When a figure goes from one digit to three, no label and no other value in the card
  changes its position.
- In a window 1100 px wide, and at a phone's width, the page is as before this feature:
  the figures above the groups, no second column.
- The Console tab, the Logs tab, the Host pages and the New VM and New container forms
  are as before.

### 2. The page's index

- Under the card, "On this page" lists the page's groups by title in the page's order:
  seven for a Linux VM with first boot setup, and for an app container the app's own
  groups first.
- A click on a title brings that group's card to the top of the page, or the page to
  its end when the group is near the bottom.
- Each link is reached with Tab, shows its focus, and is followed with Enter.
