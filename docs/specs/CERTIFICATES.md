# Certificates

Wisp gets one TLS certificate for the host's domain from Let's Encrypt, by the DNS
challenge through Cloudflare, keeps it renewed, and hands it to the app containers that
serve HTTPS. Today that is the Caddy app
([CUSTOM-APPS.md](CUSTOM-APPS.md#app-caddy-reverse-proxy)).

- **Wisp gets the certificate and an app only loads it**, so a stock image is enough and
  the DNS token never enters a container.
- **One certificate per host**, for `<domain>` and `*.<domain>`.
- The ACME client is Wisp's own and follows the standard (RFC 8555), not what Let's
  Encrypt happens to do: it waits on each order's and authorization's status, uses the
  URLs the directory gives, and hands on the chain as delivered.
- Every date Wisp acts on is computed from the certificate it holds, never from an assumed
  lifetime.

## The certificate setting

Two values, `certificate` in `wisp-config.json`, edited in **Host → App Config →
Certificate**: the domain, and a Cloudflare API token that can read the zone and edit its
DNS records. The domain is a Cloudflare zone or a name inside one, taken trimmed and in
lower case. The token is write-only.

- **A save is checked before anything is stored**: the domain's form, then whether
  Cloudflare, asked with the token, has a zone that holds the domain. The refusals are
  `INVALID_SETTINGS`, `CERTIFICATE_TOKEN_REJECTED`, `CERTIFICATE_ZONE_NOT_FOUND` and
  `CERTIFICATE_DNS_UNAVAILABLE`. A token that can read but not edit passes, and fails the
  job.
- **A save starts [the job](#the-job) whenever Wisp holds no certificate for the saved
  domain.** A new token for a domain that has one is only stored. A save made during
  another domain's job gets its own job after it.
- **After a domain change the old certificate keeps serving** until the new one is issued:
  the apps serve under the domain of the certificate Wisp holds, not the one asked for.
- **Removing the setting** deletes the token, the certificate and its key, and
  [delivers](#delivery) that: the apps then serve no HTTPS site. The Let's Encrypt account
  is kept, and nothing is revoked.

## The job

`certificate-issue` gets the first certificate and every renewal. It is shared and
interruptible ([API.md](API.md#background-jobs)): after a cut, the check at the next start
runs it again if it is still due. A cut **Renew now** that was not due is not run again.

Its steps are `account` (which registers one the first time), `order`, `dns`, `validate`,
`finalize` and `deliver`. `dns` writes the challenge's TXT records at
`_acme-challenge.<domain>` and waits until the zone's own name servers answer with them.
Both it and `validate` are skipped while the authority still holds the domain as
validated.

- The certificate's key is new every time and never leaves Wisp but to an app container.
- Those TXT records are removed however the job ends, and those a cut job left by the next
  one. Wisp removes only records it wrote. When the setting is removed and Cloudflare
  refuses, they stay in the zone, for you to delete at `_acme-challenge.<domain>`: the log
  says only how many.
- A failure is `CERTIFICATE_ISSUE_FAILED`, naming the step, with the authority's or
  Cloudflare's own message. The certificate already held keeps serving.

## Renewal

- **A check runs at every start and once an hour.** It starts the job when Wisp holds no
  certificate for the domain, when the last attempt failed, or when the certificate is
  past two thirds of its own lifetime.
- **Until an attempt succeeds the host is flagged**: `certificateFailed` in the
  [`stats`](API.md#stats-topic-payload) topic, shown on the Host row. A third of the
  lifetime is left to notice it.
- **Renew now** starts the job whatever the dates say.
- The check also [delivers](#delivery) to any app container whose files are not the
  certificate Wisp holds. It compares the files, so nothing has to remember who missed a
  renewal.

## Delivery

An app gets the chain and the key as file mounts, the key a secret one
([CONTAINERS-CONFIG.md](CONTAINERS-CONFIG.md#secrets)). Delivery is that app's own config
save, run by Wisp ([CUSTOM-APPS.md](CUSTOM-APPS.md#live-reload)), so a running container
reloads without a restart, or is flagged for one when it cannot.

- It happens when a job got a certificate, when the setting is removed, on every save of
  the app's config, and in the hourly check.
- A container that is busy is skipped, and one whose save fails is logged. Neither fails
  the job, and the next check delivers again.
- A container made before Wisp held a certificate, without the mounts for it, is left
  alone until there is one to deliver.

## The record

`GET /api/settings/certificate` answers the setting without its token, the certificate
held with its dates, and the last attempt; the schema is in
`backend/src/routes/certificate.js`. It is announced on the
[`changes`](API.md#changes-topic-payload) topic when the setting changes and when an
attempt ends.

- `certificate.domain` differs from `domain` between a domain change and the new
  certificate.
- `lastAttempt.error` is `null` after a success and the [error
  body](ERROR-HANDLING.md#the-error-body) after a failure. An attempt for a domain no
  longer asked for is not recorded.

## Where it is stored

- What Wisp obtained is in `config/certificate.json`, owner-only: the account, the chain
  and key, the last attempt, and the TXT records still to remove. An update keeps it. It
  is read strictly at the start, like the settings
  ([CONFIGURATION.md](CONFIGURATION.md#strict-reading)).
- An app container's copy is among its own files, so **a container backup holds the
  certificate's key**.

## The certificate authority

Let's Encrypt's production directory. `WISP_ACME_DIRECTORY` in
[`runtime.env`](CONFIGURATION.md#optional-configruntimeenv) names another, for development
and tests: the staging directory issues certificates no browser trusts, at far higher rate
limits. An account belongs to its directory, so another directory means a new account.

Every request, to the authority and to Cloudflare, goes through the SSRF-guarded fetch.

## Not supported

- A DNS provider other than Cloudflare, or a challenge other than DNS.
- More than one domain per host.
- An authority that needs an account made beforehand.
- Revoking a certificate.
- HTTPS on Wisp's own port: Wisp is reached over HTTPS as a site of the Caddy app.
