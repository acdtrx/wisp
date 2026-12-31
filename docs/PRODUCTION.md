# Production

What a project facing real users or a network adds to the rules.

## Security

- Rate-limit authentication and other sensitive endpoints.
- Make sessions `HttpOnly`, `Secure`, `SameSite` cookies; reject cross-site requests on
  state-changing routes. Store passwords only as a slow hash.
- Set the standard security headers; keep CORS off, since the app serves its own client.
  Cap request bodies and uploads.
- Block requests to private and loopback addresses when the URL comes from user input.

Where Wisp departs `[PROJECT]`:

- The session cookie is `Secure` only on a request that came over HTTPS: a plain-HTTP
  install on a LAN has to keep its sign-in ([`specs/AUTH.md`](specs/AUTH.md)).
- Private addresses are allowed in two places. The OIDC issuer, which only the operator
  sets, may be on the LAN; it is fetched with `fetchOperatorEndpoint`. A container image
  may come from a registry on the LAN or on the host itself; containerd pulls it.

## Backups `[PROJECT]`

- Wisp backs up its workloads ([`specs/BACKUPS.md`](specs/BACKUPS.md)). It does not back
  up its own `config/`: a host that is lost is set up again by hand.

## Deploys `[PROJECT]`

- Every install, update and dev deploy puts the same tarball on a host
  (`scripts/stage-release.sh`) and runs its installer and setup
  ([`specs/DEPLOYMENT.md`](specs/DEPLOYMENT.md)). Hosts never build.
- Deploy a checkout to a host with `scripts/push.sh user@host /opt/wisp`.
- Cut a release with `scripts/release.sh <version>`, which checks, bumps the version,
  folds the changelog, commits and tags. Pushing the tag to `github` builds and publishes
  it.
- A host updates itself from the published release, with a way back
  ([`specs/UPDATES.md`](specs/UPDATES.md)). A change to the install layout, stored state,
  a privileged helper or a systemd unit has to reach a host through that update:
  - a file a host must keep lives in `config/` or outside the install folder: an update
    replaces the rest;
  - stored data changes shape through a state migration, and a file mode or owner only
    root can change through a setup step;
  - a new file outside the folders that ship is named in `stage-release.sh`, and only
    files git tracks ship.
