# Custom apps

An app container is a container Wisp sets up from an app it knows: Caddy, Zot, Jellyfin or
Tiny Samba. The user edits the app's own config (`appConfig`), and the app's module makes
the container's env, mounts, files and devices from it. The apps are in
`lib/containerApps/`, their part of the page in `frontend/src/apps/`
([UI-CONTAINER.md](UI-CONTAINER.md#app-containers)).

- **`appConfig` is the source of truth**, in the record's `metadata` beside the app's id
  (`metadata.app`). Every save makes the rest again, so what the app makes is changed in
  no other way: an env change, a mount added, changed or removed, a mount's content, and
  the devices of an app that sets them are refused with `APP_CONFIG_ONLY`.
- **A save sends the whole config**, as an answer gave it with the changes made: what it
  leaves out goes back to empty or to its default, and a masked secret sent back keeps
  what is stored. A config the app does not take is `INVALID_APP_CONFIG`, naming the
  field.
- **containerManager knows nothing of apps.** It stores `metadata` as it is, and the app
  layer uses it as any caller does.
- The image is the user's to change. So are the settings no app derives: limits, network,
  services, start-up.
- When `metadata.app` names no app Wisp has, the mount routes work as on a plain
  container, but a `PATCH` of `envPatch` or `mounts` is still `APP_CONFIG_ONLY`, until the
  container is ejected.

## Eject

Eject turns an app container into a plain one, and there is no way back. The app's id and
config go; env, mounts, files, devices and services stay, and are edited by hand from then
on. A file the app declared secret is marked secret in the record, so it stays unreadable.

## Backend app module interface

An app is an entry in `appRegistry.js` (its name, default image, module, and
`requiresRoot` and `defaultServices` where it needs them) and a module:

| The module gives | |
|---|---|
| `getDefaultAppConfig({ containerName })` | The config of a container created without one |
| `validateAppConfig(appConfig, stored)` | The config to store, or `INVALID_APP_CONFIG`; `stored` is `null` at a create |
| `generateDerivedConfig(appConfig, { certificate })` | `{ env, mounts, mountContents, devices?, appConfig? }` |
| `getReloadCommand()` | The argv that makes the running app read its files again, or `null` |
| `maskSecrets(appConfig)` | Optional: the config as answers show it |
| `getSecretMountNames(appConfig)` | Optional: the file mounts that hold a secret |
| `getMountRenames(appConfig, stored)` | Optional: `{ "<old mount>": "<new mount>" }` |
| `requiresRestartForChange(stored, appConfig)` | Optional: whether a reload is not enough |
| `getPublishedLinks(appConfig, { certificate })` | Optional: [below](#getpublishedlinks) |
| `derivesDevices`, `usesHostCertificate`, `agentWritableAppConfigFields` | Optional flags |

What they have to keep:

- **`requiresRoot`** makes the container run as root. An app does not get it unless it
  needs it: a port or a system call only root has, or files the image itself keeps as
  root's. An image whose `USER` is root is no reason.
- **`defaultServices`** are the mDNS services a new container starts with. They are the
  user's afterwards, and a save does not bring them back.
- **`validateAppConfig` carries secrets forward.** A client sends back what it was shown,
  so a secret that is missing, blank or still masked keeps its stored value. A password's
  hash is taken from the stored config only, never from the client.
- **`generateDerivedConfig`** gives `env` and `mounts` in the record's form, each
  replacing the whole of what was there, and `mountContents`, the text of each file by its
  mount's name. `devices` counts only with `derivesDevices`, and nothing else may then set
  them. `appConfig` is given back when what is stored differs from what was checked, as
  Zot's hashed passwords do.
- **`getMountRenames`** is needed by an app whose mounts are named after something the
  user can rename. Without it a rename reads as a mount removed and another added, and the
  data is deleted.
- **`getSecretMountNames` lists every file the app writes a secret into.** Those are
  unreadable for every caller, and `0600` on disk. It runs at each read of a detail, so it
  is pure. The app's other files can be read.
- **`agentWritableAppConfigFields`** are the top-level keys an agent may change, through
  an `agent` token's `PATCH` and through MCP's `update_app_config` for every caller. Each
  replaces its key. An app without them is out of an agent's reach; a secret, a
  certificate or a sign-in setting never belongs in them.
- **`usesHostCertificate`** gives the module the certificate Wisp holds, or none, beside
  its config. Wisp saves the app again whenever that certificate changes
  ([CERTIFICATES.md](CERTIFICATES.md#delivery)). The certificate is never part of
  `appConfig`.

### getPublishedLinks

The addresses an app makes reachable, `[{ url, target?, label? }]`, for the Home page
([UI-HOST.md](UI-HOST.md#tab-home)). The Home page asks every app container, however many
there are of one app.

- It returns what the config proves is there, an empty list otherwise, and never throws.
- `target` is what the address leads to, when that is something else than this container;
  the tile then shows that workload's state. Without it the tile is this container's.
- `label` names the tile, which otherwise takes the workload's name.

## Live reload

What a save does while the container is on:

- **A save that needs a restart is not followed by a reload.** That is one that changes
  the env, the mounts or the devices, and any save while the container already waits for a
  restart. The running process lacks what the new files were written for, so a reload
  would fail. The save is kept and `pendingRestart` is set.
- **Otherwise the app's reload command runs in the container.** For an app without one, a
  changed file sets `pendingRestart`, and a save that changes nothing the container reads
  sets nothing.
- **A config the app refuses is rolled back**: the record, the files, the renamed mounts
  and the restart flag are as they were before the save, which fails with
  `APP_RELOAD_FAILED` and the app's own message. The app went on with its old config, so
  the disk matches what runs.
- A reload command that could not run at all says nothing about the config: the save is
  kept and `pendingRestart` is set.
- **The data of a mount the save drops is deleted only once the save stands.** A refused
  save costs no data.
- `requiresRestartForChange` names the fields a reload cannot apply: `pendingRestart` is
  then set after a reload that worked.

## App: Caddy Reverse Proxy

`caddy-reverse-proxy` serves sites over HTTPS with the host's certificate. Wisp gets and
renews it ([CERTIFICATES.md](CERTIFICATES.md)) and Caddy only loads it, so the stock image
is enough, and the app has no domain, token or certificate of its own.

```
{ hosts: [{ subdomain, target }] }
```

- `hosts` is the only key, and must be there. Each is a site,
  `https://<subdomain>.<domain>` under the certificate's domain, passed on to its
  `target`. `subdomain` is one DNS label, used once. Any other name under the domain is a
  404.
- **`target` is written into the Caddyfile as it is**, so only `host[:port]` and
  `scheme://host[:port][/path]` are taken.
- Sites can be saved while Wisp holds no certificate. None is served, or on the Home page,
  until it does.
- The two certificate files are always mounted, empty without a certificate, so that its
  arrival is a reload and not a restart.
- **The reload is forced**, because a renewal changes the certificate's files and not the
  Caddyfile.
- An agent may change `hosts`, which is all the config there is.

### Containers made before the host's certificate

Such a container has a certificate it got itself, and an image with Caddy's Cloudflare
module.

- It goes on serving with its own certificate, through restarts too, until Wisp first
  delivers one to it. That delivery changes its mounts, so it then asks for a restart, and
  serves Wisp's certificate after it.
- Its image serves Wisp's certificate as well, and Wisp does not change it. The page
  offers the stock one.

## App: Zot OCI Registry

`zot-registry` is a private image registry.

```
{ users: [{ username, password }],
  externalUrl,
  oidc: { enabled, name, issuer, clientId, clientSecret, scopes, usernameClaim } }
```

An answer has a user as `{ username, hasPassword }` and `clientSecret` as `{ isSet }`.

- **With no users and no sign-on the registry is open**: anyone may push and pull. With
  either, anyone may pull, and whoever signs in may push and delete.
- `users` are for `docker login` and the web page's password form. The list must be there.
  A `username` is letters, digits, `.`, `_` and `-`, starts with a letter or a digit, and
  is unique whatever its case. A user is sent with `password` when it is new, renamed or
  changed, and without one keeps its stored hash, which is found by the username.
- `externalUrl` is the `http` or `https` address where browsers reach the registry.
  Sign-on needs it: the address to register with the provider is
  `<externalUrl>/zot/auth/callback/oidc`.
- `oidc` is sign-on for the web page. While `enabled`, it needs the `issuer`'s URL,
  `clientId` and `clientSecret`, and `scopes` must hold `openid`; the default is `openid`,
  `profile`, `email`. `name` is what the sign-in button says. The values are kept while it
  is off, but a save without `oidc` clears them, the secret too.
- **A user is only a name.** Zot has no accounts: a password user and a sign-on user are
  the same person when the username and the value of `usernameClaim` are the same text.
  That is why the claim can be chosen, and why it is `preferred_username` here and not
  Zot's own `email`.
- **`docker login` cannot use sign-on.** A user without a password makes an API key in the
  web page and signs in with that. API keys are on whenever sign-on is.
- **The sign-on provider has to be up when Zot starts.** Zot exits otherwise, and the
  whole registry is down, passwords included. If it goes away later, passwords still work.
  A provider that is a container on the same host has to start first.
- Wisp makes the session keys once and never returns them, so browsers stay signed in
  through a restart. Turning sign-on off drops them.
- There is no live reload: a change needs a restart. `htpasswd` and the session keys are
  secret files, and `config.json` is while it holds the sign-on secret.

## App: Jellyfin

`jellyfin` is a media server. It does not run as root, and announces itself on the LAN its
own way, so it starts with no mDNS service.

```
{ libraries: [{ label, sourceId, subPath }], gpuEnabled, publishedUrl }
```

- `libraries` are media folders, each the `subPath` of a configured host mount
  (`sourceId`), at `/media/<label>` in the container. A `label` is one path segment, used
  once; `config` and `cache` are taken.
- `gpuEnabled` shares the host's first Intel or AMD GPU, and is refused on a host without
  one. Hardware acceleration is then turned on in Jellyfin itself. To choose among several
  GPUs, eject the app.
- `publishedUrl` is the address Jellyfin gives its clients, and the app's link on the Home
  page. A new container's is `http://<name>.local:8096`.
- Its config and cache are kept with the container. There is no live reload: a change
  needs a restart.

## App: Tiny Samba

`tiny-samba` is an SMB file server. It runs as root, which its port and its per-user
sessions need, and starts with an `_smb._tcp` service so that file browsers find it.

```
{ server: { workgroup, netbiosName, dataUid, minProtocol, iconModel },
  users: [{ name, password }],
  shares: [{ name, guest, source: { sourceId, subPath } | null,
             access: [{ user, level }], previousName }] }
```

An answer has `password` as `{ isSet }`, and no `previousName`.

- **`server` is needed at every save**, all but `iconModel`. `workgroup` and `netbiosName`
  are up to 15 letters, digits, `_` and `-`; `minProtocol` is `SMB1`, `SMB2` or `SMB3`.
- A user's `name` starts with a lowercase letter and goes on with those, digits, `.`, `_`
  and `-`. A share's is a lowercase DNS label.

- **A share is a folder**, kept with the container, or the `subPath` of a configured host
  mount (`sourceId`) when it has a `source`. In the container it is `/shares/<name>`.
- `server.dataUid` (0 to 65535) is the user that owns the shares' files in the container.
  On the host, those kept with the container belong to the Wisp user
  ([CONTAINERS-CONFIG.md](CONTAINERS-CONFIG.md#running-as-root)).
- A share is open to the users in its `access`, at least one, each with the `level` `rw`
  or `ro`, or to everyone, read only, with `guest`. A guest share keeps no `access`.
- A password is plain text or an NT hash (`$NT$` and 32 hex digits), and is stored as it
  was sent: Tiny Samba takes both. A user sent without one keeps the stored one, found by
  name.
- `server.iconModel` turns Apple's SMB extensions on, with the model a Mac shows as the
  server's icon (`TimeCapsule6,106` by default), or off with `-`. On a disk that cannot
  carry them Tiny Samba leaves them out for that share by itself.
- **What applies live**: users, passwords, who may use a share, `minProtocol` and
  `iconModel`. Adding, removing, renaming or moving a share changes the mounts and needs a
  restart, as do the workgroup, the NetBIOS name and `dataUid`.

**`previousName` says which share a row was.** It is sent on each share that was already
saved, with the name it was loaded under, and is never stored:

- With another `name` it is a rename, and the share's files move with it. A new share is
  sent without it.
- A saved share that no row names, by `previousName` or by `name`, is removed: the files
  of one kept with the container are deleted, those on a host mount are not touched.
- A share moved from the container to a host mount loses its files here, and nothing is
  copied. They stay when another share kept with the container takes over the old name in
  the same save.
- A rename onto the name of another saved share, or onto files left on disk under that
  name, is refused: remove or rename that one in a save of its own.
