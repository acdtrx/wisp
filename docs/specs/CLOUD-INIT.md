# First boot setup (cloud-init)

How Wisp sets up a Linux guest: a host name, a user with a password and SSH keys, and
packages. The fields and their limits are the schema's (`routes/schemas.js`), the routes
are in [API-VMS.md](API-VMS.md), and the form is in [UI-VM.md](UI-VM.md).

## What the guest gets

- Wisp writes a seed disk that cloud-init in the guest reads at boot, attached as a CD in
  slot `sde`. Only a VM of the `linux` profile takes one.
- The host name is the VM's when none is given. The user has passwordless `sudo`.
- The guest agent and avahi are installed unless turned off. avahi is how the guest
  announces its own `.local` name ([VM-MANAGEMENT.md](VM-MANAGEMENT.md#local-dns-mdns)).
  It is set up with `publish-aaaa-on-ipv4=no`, as on the host
  ([CONTAINERS-NETWORK.md](CONTAINERS-NETWORK.md)).
- **An edit reaches a guest that has booted.** cloud-init runs its work once per instance
  id, and Wisp derives the id from the VM's name, what the seed says and the first
  adapter's MAC. A seed that says the same for the same adapter keeps its id and runs
  nothing again; any edit makes a new one, and the whole setup runs at the next boot. So
  everything the generated setup does must be safe to run again.
- The password is set for a user that already exists too. A password that was removed is
  locked in the guest at its next boot.
- The seed says nothing of the network. The guest takes cloud-init's own default, DHCP on
  its first adapter; a further adapter is set up in the guest.
- **The guest knows its adapter by the MAC**, and writes its network settings only for a
  new instance id, which is why the id follows that MAC. A restore, whose adapters get new
  MACs, makes a new id by itself. After an edit of the first adapter's MAC the setup is
  saved again, and until then the guest may have no address.
- Everything in the seed is written by a YAML serializer, so a field's text cannot add a
  key.

## What is stored

- In the VM's directory: `cloud-init.json`, the setup, and `cloud-init.iso`, the seed
  built from it. Both are owner-only, because both hold the password's hash.
- The password is stored as a SHA-512 crypt hash, never as text, and no read returns
  either.
- A save that leaves the password as it was uses the stored hash again.
- What a backup holds of it, and what a restored VM runs again:
  [BACKUPS.md](BACKUPS.md#cloud-init-seed-iso).
- A VM's SSH keys are its own copy, one per line. Wisp's list of keys can change without
  changing any VM ([SETTINGS.md](SETTINGS.md)).

## Saving, switching off, removing

- A setup sent with a create is written into the new VM's directory, so a create that
  fails leaves none of it.
- Saving builds the seed and puts it in `sde`. A VM made without a setup gets the slot in
  its saved definition, and one that is on then needs a stop and a start. A seed that
  cannot be attached fails the save.
- Switching off (`enabled: false`) takes the seed out and keeps the settings. The fields
  sent with it are saved over the stored ones, except the password, which is ignored.
- Removing deletes the setup and the seed. The guest keeps what it already applied.
- **`cloud-init.json` changes before `sde` does**: the change to `sde` makes every open
  page read the VM again, and that read must find the new setup. If taking the seed out
  then fails, it stays attached while the page shows the setup off or gone; saving or
  switching off again puts it right.
