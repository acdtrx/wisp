# A sign-out ends the session on the server

Today `POST /api/auth/logout` clears the browser's cookies and nothing else: the session
is a signed token the server keeps no record of, so a copy of the cookie goes on working
until it expires, up to 7 days later. The user's requirement: a sign-out removes the
session on the server as well.

`docs/specs/AUTH.md` on this branch says the product as it will be (`git diff main --
docs/specs`).

## What changes

- **Each sign-in starts a session of its own**, by the password and by single sign-on
  alike, and the cookies re-issued during its use belong to that same session.
- **A sign-out ends that session on the server.** From then on every cookie of it is
  refused with `AUTH_INVALID`, on every route a session reaches (REST, the streams, the
  WebSocket upgrades), and the session's open streams and WebSockets are closed.
- **It stays ended across a restart of Wisp**, for as long as its cookie would have been
  valid.
- **Other sessions go on**: a sign-out in one browser leaves another browser signed in,
  with its streams open.
- **A change of the password** still ends every session and gives the browser that made
  it a new one, as now.
- **API tokens** are untouched.
- **A session from before the update** may be refused once, so that the user signs in
  again, if that is what keeps one shape of session in the code. Say in the changelog
  what an update does.

## Not in this work

- A list of sessions on the page, or ending another browser's session from it.
- Any change to what a session may reach, or to the tokens.

## Verification

Through the app's own surface, as `backend/src/app.test.js` and the route tests do:

- After a sign-out, the cookie that was signed out answers 401 `AUTH_INVALID` on a REST
  route, on a stream and on a WebSocket upgrade; so does a cookie of the same session
  issued before a re-issue.
- A second sign-in's session works before and after the first one's sign-out, and its
  open stream stays open while the first one's is closed.
- A session that was signed out is still refused by an app built again over the same
  config directory, as after a restart.
- A change of the password still ends the other sessions and keeps the changing
  browser's; a single sign-on login's session ends at its sign-out the same way.
- A record of ended sessions does not grow without bound: one is forgotten when its
  cookie would have expired.

And once against a running backend on this Mac (the dev stack), with `curl`: sign in,
sign out, and the kept cookie is refused.
