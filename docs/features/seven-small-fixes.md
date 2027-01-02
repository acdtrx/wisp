# Seven small fixes

Seven entries leave the backlog in one pass. Each is small and stands alone: build each
as its own commit. The specs already describe the result (branch `small-fixes-3`, the
commit before this brief); `docs/specs/*`, the rule docs and `docs/BACKLOG.md` are not
the builder's to edit. Add one line per fix to `CHANGELOG.md`, under Bug Fixes in the top
section.

The bar for all seven is `docs/wisp.md`, "Wisp manages what it made": fix what can happen
to a host that only Wisp and its own services touch. Build nothing for a state that
needs a file changed by hand or another tool, and keep each fix as small as its
behaviour.

## 1. A cut or failed update download leaves no tarball

Today a release whose download or unpacking fails, or is cut by a stop of Wisp, leaves
`wisp-<version>.tar.gz` (and its `.sha256`) in `/var/lib/wisp/updates` until that same
version is downloaded again.

After: a download that fails removes what it wrote, and Wisp's start removes any release
tarball and checksum file left in that folder. The staged trees are not touched at the
start: a rolled-back release's tree stays for a look until the next download
(`docs/specs/UPDATES.md`, Rollback and Timeouts).

## 2. A `.local` name whose registration timed out is tried again

Today a registration with avahi that ran into the call's time limit stays unpublished
until the container's address changes, its Local DNS is switched or avahi restarts
(`backend/src/lib/mdns/linux/avahi.js`: the wanted entry stays in the map with no group).

After: such a registration, of an address or of a service, is tried again every half
minute until it holds or the name is withdrawn (`docs/specs/CONTAINERS-NETWORK.md`,
Publishing). Only the time limit is retried: a registration avahi refused is left as it
is. The journal gets a line when a registration first fails and when it holds again,
not one per attempt. The retry keeps nothing alive at Wisp's stop.

## 3. A USB device the guest gives up late leaves the list

Today a detach from a VM that is on returns when libvirt accepts it. A guest may release
the device later; the VM's list then still shows it until a reload, because nothing
listens for libvirt's `DeviceRemoved`.

After: Wisp follows `DeviceRemoved` on the VMs that are on, and announces the VM's change
as every other write to its devices does, so an open page reads the list again
(`docs/specs/VM-MANAGEMENT.md`, USB devices). The per-domain listener for the guest
agent's events is the model.

## 4. A card's lock gives its reason on a tap

Today the lock by a card's title (`frontend/src/components/shared/Card.jsx`) carries its
reason as a `title`, which a touch device never shows.

After: a tap, a click or the keyboard opens the reason in a popover, and hover still
shows it, exactly as the help icon beside it does (`HelpIcon.jsx`). One implementation
serves both icons.

## 5. A no-progress watchdog fires at its limit

Today `createStallWatchdog` (`backend/src/lib/storage/stallWatchdog.js`) checks every
quarter of its limit, at most every 15 s, so a 60 s limit can end at 75 s.

After: it fires when its limit has passed since the last progress it saw, and not up to
a check later. A probe is still read no more often than now.

## 6. The first figures after a pause in watching have no rates

Today the host's, a VM's and a container's rates are computed against the previous
sample however old it is, so a page opened an hour after the last one closed shows, for
one tick, rates averaged over that hour.

After: a previous sample from before a pause in watching is not used, and the first
figures after it carry no rates, as the first after Wisp's start do (`null`;
`docs/specs/HOST-MONITORING.md`, `API-VMS.md`, `API-CONTAINERS.md`). The three samplers
keep one rule for what counts as a pause.

## 7. `WISP_CONFIG_PATH` moves `backup-status.json` too

Today `backend/src/lib/backupStatus.js` names the install's `config/` by a relative path,
where every other file Wisp writes there is beside `CONFIG_PATH`
(`docs/specs/CONFIGURATION.md`). In development and tests the backup status is then
written into the checkout's own `config/`.

After: it is beside `CONFIG_PATH` as the others are.

## Done when

- `npm run check` passes, with a test for each fix that a test can hold.
- The report names, for each fix, the commit, what was decided, and anything found and
  left.
