# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Optional passive protocol inspection: `PROTOCOL_INSPECTION=envelope` logs the
  frames that are not valid OCPP-J, `payload` also those sent the wrong way or
  whose payload its OCPP schema refuses. Frames are still forwarded unchanged.

### Changed

- Updated the runtime dependencies: `ws` 8.23.4, `mongodb` 7.10.1 and
  `@sentry/node` 11.29.0.

## [0.2.0] - 2026-11-19

Adds trace archiving to MongoDB, a live viewer, error reporting to Sentry,
session limits, prefix patterns in the routes file and an optional keepalive
ping to charge points, and bounds the memory a peer that floods or stops
reading can take. The image is published as
`ghcr.io/juherr/ocpp-gateway:0.2.0`.

**Upgrading from 0.1.0:**

- Rename any `chargers` key ending with `*` (or containing one): `*` now
  marks a prefix pattern, and a key with a `*` anywhere else fails the load.
- Building from source or the Docker image needs a GitHub token with
  `read:packages` in `GITHUB_TOKEN` (see Changed). Running the published
  image does not.

### Added

- Optional keepalive ping from the gateway to each charge point:
  `CHARGER_PING_INTERVAL` (seconds) keeps an idle charge point connected
  behind a proxy that closes idle WebSocket connections, such as Cloudflare,
  when the charge point cannot set its own `WebSocketPingInterval`. A charge
  point that sends nothing for 3 intervals is disconnected. The pings are not
  archived nor shown in the viewer, and their pongs never reach the CSMS. Off
  by default, as before.
- Prefix patterns in the routes file: a `chargers` key ending with `*`, such
  as `"ACME-*"`, routes every chargeBoxId starting with `ACME-`, so a family of
  charge points no longer has to be listed one by one. An exact chargeBoxId
  wins over a pattern, the longest matching prefix wins over a shorter one,
  and `default` applies when nothing matches. Also within a tenant.
- Optional limits on concurrent charger sessions: `MAX_SESSIONS` (live
  sessions), `MAX_PENDING_SESSIONS` (sessions whose primary CSMS link is still
  connecting, where the memory goes) and `MAX_SESSIONS_PER_SOURCE` (per client
  IP address). A connection over a limit is closed with `1013` (Try Again
  Later) before any CSMS is dialled; unrouted chargeBoxIds still get `1008` and
  never count; IPv6 clients are counted per /64. Rejections are logged per
  reason and source, throttled. Unlimited when unset, as before.
- `CLIENT_IP_HEADER` names the header a trusted reverse proxy puts the client's
  IP address in, so per-source limits do not see the whole fleet as one source.
  Once set, a connection where it is missing, duplicated or not a bare IP
  address is closed with `1008`.
- Optional trace archiving to MongoDB (`TRACE_ENABLED`, `TRACE_MONGODB_URI`,
  `TRACE_MONGODB_DATABASE`, `TRACE_RETENTION_DAYS`, `TRACE_QUEUE_MAX`). Every
  OCPP frame received from a charger, the primary or a secondary CSMS is
  stored once as an [Open OCPP Trace](https://github.com/open-ocpp-trace/specification)
  v1.1 record, with its tenant, gateway session, source, each destination's
  delivery outcome (queued, submitted, written, failed, dropped) and the CALL
  it answers. Traces expire through a MongoDB TTL index; nothing is written
  while that index cannot be created, and it is recreated before the next
  write if the collection is dropped while the gateway runs (a collection
  created beforehand, e.g. capped, is kept; a drop racing a write can still
  let one batch in before the index is back). Archiving never
  delays forwarding: writes are batched in the background, bounded in memory,
  and dropped (counted and logged) when MongoDB is unavailable. Disabled by
  default; the MongoDB driver is not even loaded then.
- `TRACE_REQUIRE_CAPPED` (off by default): only write traces into an existing
  capped `ocpp_traces` collection, created by the operator, and never create
  it, so that a dropped collection stops archiving instead of coming back
  uncapped. Required wherever that cap is what bounds the archive's disk usage.
- Per-tenant switch for trace archiving: `"trace": false` on a tenant of the
  routes file (or at its root, for connections without a tenant) relays that
  scope as before but keeps its frames out of the archive. Every scope is
  archived by default; the choice is made when a charger connects and follows
  routes file hot reloads for new connections. The excluded scopes are logged
  at startup and on reload (`untraced`).
- Per-tenant switch for the live trace viewer: `"viewer": false` on a
  tenant of the routes file (or at its root, for connections without a tenant)
  keeps that scope out of the viewer, independently of `"trace"`. Every scope
  is shown by default.
- Backends accept a stable `id` (`{ "id": "csms-a", "url": "…" }`), naming the
  logical CSMS in traces instead of its URL. Required on every backend when
  trace archiving is enabled; validated whenever present (format, unique within
  a route, one server — scheme, host, port — per id within the global routes or
  a tenant).
- `docker-compose.mongo.yml`, a Compose overlay running a local MongoDB for
  trace archiving.
- Optional error reporting to Sentry (`SENTRY_DSN`, `SENTRY_ENVIRONMENT`,
  `SENTRY_RELEASE`): crashes, startup failures, failed routes reloads,
  WebSocket server errors and trace archiving outages are sent as Sentry
  events, errors only (no tracing, no logs, no request data, credentials in
  URLs masked). Charger and CSMS connection errors stay in the logs. Disabled
  by default; the Sentry SDK is not even loaded then. A full trace queue is
  reported too, once per saturation episode, and is now logged as an error;
  so is a full delivery-update queue, which used to drop outcomes silently.
- Optional live trace viewer server (`VIEWER_ENABLED`, `VIEWER_USERNAME`,
  `VIEWER_PASSWORD`, `VIEWER_HOST`, `VIEWER_PORT`,
  `VIEWER_MAX_BUFFERED_MESSAGES`, `VIEWER_MAX_CLIENTS`,
  `VIEWER_CLIENT_IP_HEADER`): a read-only HTTP server on its own port
  (`127.0.0.1:9001` by default), every route behind HTTP Basic
  authentication, with a per-source limit on failed attempts (`429`), a
  strict Content Security Policy and `Cache-Control: no-store`. Independent
  of trace archiving and MongoDB.
- Live stream of OCPP frames for the trace viewer: `GET /events`, a
  Server-Sent Events stream of every frame received while a browser is
  connected (charger, primary and secondary CSMS), shown once whatever the
  number of destinations, followed by its delivery updates. There is no
  history and no MongoDB involved: events carry no id, and `Last-Event-ID`
  resumes nothing. A browser that falls behind loses events,
  reported by a `gap` event, and is disconnected if it does not catch up;
  each stream's memory is bounded, `VIEWER_MAX_CLIENTS` streams at most.
  Forwarding never waits for a browser.
- Live trace page, served by the viewer: every frame in reception order with
  its charge point, action (the correlated CALL's for a response), type,
  direction, tenant, source and a delivery status kept up to date; a detail
  panel with the Open OCPP Trace fields, the formatted payload (its JSON
  syntax-highlighted up to 256 KiB, with Prism bundled in the page), the
  gateway's metadata, each destination's delivery (`written` is not an
  acknowledgement) and the raw frame, both copyable. It shows its connection
  state, reconnects by itself with a growing delay (wrong credentials stop
  it), and marks every interruption as a possible gap, never claiming to
  have recovered it. The browser keeps the last
  `VIEWER_MAX_BUFFERED_MESSAGES` messages, and at most 64 MiB of raw frames.
- Filters, pause and export on the live trace page: combinable filters
  (tenant including none, charge point, session, direction, type, action,
  source, message id, delivery status, and a free-text search over metadata
  only, never payloads nor raw frames) applied to kept and new messages
  alike; pause and resume, with the frames received meanwhile held within
  the same bounds and counted; clear, which never affects the gateway nor
  the archive; and JSON Lines export of the filtered or all trace records,
  exactly as streamed and validated with the Open OCPP Trace SDK (a record
  that is not valid v1.1 is left out, and the count shown), unparsed frames
  in a separate file, after a warning that the file holds raw, unmasked
  OCPP data.
- An experimental second viewer page at `/next/`, beside the existing one,
  showing the same live stream in the
  [Open OCPP Trace viewer](https://github.com/open-ocpp-trace/viewer):
  records untouched, delivery updates applied in place, gaps for dropped
  events, interruptions and gateway restarts, and the viewer's own filters,
  pause and JSON Lines export. Same authentication and security headers;
  relative URLs, so it works under a reverse proxy's base path. Built on
  the viewer's 0.1.0 release.

### Changed

- A `chargers` key ending with `*` in the routes file is now a prefix pattern,
  no longer an exact chargeBoxId, and a `*` anywhere else in a key fails the
  load. Rename such keys before upgrading.
- **Building from source or the Docker image now needs a GitHub token with
  `read:packages`** in `GITHUB_TOKEN`: the gateway uses the
  [Open OCPP Trace SDK](https://github.com/open-ocpp-trace/sdk)
  (`@open-ocpp-trace/core`, `@open-ocpp-trace/jsonl`), published to GitHub
  Packages, whose registry requires authentication even for public packages.
  Pass it to `docker build` as a secret
  (`--secret id=github_token,env=GITHUB_TOKEN`); `docker-compose.yml` (and
  so Coolify) reads it from the environment at build time. The SDK is bundled,
  so the published image and running the gateway need no token.
- OCPP frames are no longer parsed for debug logging unless `LOG_LEVEL` is
  `debug`, sparing the forwarding path that work on large frames.
- The Docker image and `npm start` run Node with `--enable-source-maps`, so
  stack traces (in logs and in Sentry) point to the TypeScript sources.
- A `.dockerignore` keeps `.git`, `node_modules` and local secrets (`.env`,
  `routes.json`, Wrangler files) out of the Docker build context, for Compose
  and the Cloudflare container alike.
- The Cloudflare example builds its image from its own Dockerfile, the root
  runtime stage around a `dist/` bundled on the host, since `wrangler` cannot
  pass the build secret the root Dockerfile now needs.
- On shutdown, charger sessions are torn down immediately instead of after
  each charger's close handshake, so upstream links close sooner.
- Runtime dependencies updated: `ws` 8.23.0, `mongodb` 7.9.0 and
  `@sentry/node` 11.14.0.
- The Docker image, CI and local development (`mise.toml`) run Node 26, the
  current LTS. Node 24 remains supported (`engines`).

### Fixed

- A charge point that stops reading its connection while it keeps sending
  requests can no longer make the gateway run out of memory, taking every
  other session down with it. The CSMS's answers used to pile up in the
  gateway without limit. Now no message is sent on a link that already holds
  more than `MAX_BUFFERED_BYTES` not yet written out (new, default 1 MiB or
  `MAX_MESSAGE_BYTES`, whichever is larger). Instead, a charge point or primary link ends the session,
  logged once as a warning. A secondary link is reconnected instead, with its
  messages queued meanwhile, so the charge point and the primary do not
  notice. In the trace archive, the message that finds a charge point or
  primary link over the bound is `dropped` with the new reason
  `link-saturated`; on a secondary it is queued and replayed once the link
  is back, as during any outage. Messages already waiting on a cut link are
  `failed`, as on any link that goes away.
- `primary disconnected` is logged at info level, no longer as a warning,
  when the gateway closed the primary link itself because the session ended.
  It is still a warning when the primary link goes away on its own.
- Secondaries no longer receive the charger's responses (`CALLRESULT`,
  `CALLERROR`). Those answer the primary's commands, so a secondary got
  replies to requests it never sent, logged as protocol errors or matched
  against an unrelated pending request with the same message id. They now go
  to the primary only; everything else is still mirrored, including frames
  the gateway cannot classify. Same fix as
  [joulo-nl/joulo-ocpp-proxy#51](https://github.com/joulo-nl/joulo-ocpp-proxy/pull/51).
- A gateway whose port is already taken exits with code 1, instead of
  stopping with code 0 as if it had shut down normally.
- A connection the gateway refuses (no chargeBoxId, ambiguous host, no route,
  or now a session limit) no longer crashes the gateway when the client sends
  a malformed frame before answering the close, and no longer buffers what
  the client keeps sending: its socket is cut once it sends more than a close
  frame, or one second after the close.

### Security

- A routes file with a JSON syntax error no longer has an excerpt of its
  content quoted in the error (logged, and now reported): it may hold backend
  credentials.
- `ws` 8.23.0 caps the pongs it sends automatically, so a secondary CSMS
  that floods pings while not reading can no longer exhaust the gateway's
  memory: past 60 unsent pongs, the gateway drops that secondary link and
  reconnects it as after any other failure.
- A charge point that floods pings while not reading its socket can no longer
  exhaust the gateway's memory with the primary CSMS's pongs, which `ws`'s cap
  does not cover: pings and pongs are forwarded end to end. Past 60 forwarded
  pings or pongs not yet written out to the charger or the primary, the
  gateway cuts the charge point's connection and ends its session, with one
  warning. As with `ws`, a burst of more than 60 pings received at once ends
  the session too.

## [0.1.0] - 2026-10-06

First release of **ocpp-gateway**, a fork of
[joulo-ocpp-proxy](https://github.com/joulo-nl/joulo-ocpp-proxy) (MIT). The
defining change is per-chargeBoxId routing in place of the upstream's single
global primary/secondary configuration. The image is published as
`ghcr.io/juherr/ocpp-gateway:0.1.0`.

### Added

- Multi-tenant routing: an optional `tenants` map in the routes file gives each
  tenant its own `default`/`chargers` routes. The tenant is resolved from the
  hostname the charger dialled — a subdomain of `TENANT_BASE_DOMAIN`
  (`acme.ocpp.example.com` → `acme`) or an explicit per-tenant `hostnames`
  entry (custom domains). Sessions are keyed by `(tenantId, chargeBoxId)`, so
  two tenants can each have a `CP-001`. A tenant never falls back to the global
  routes; unknown tenants and unmatched chargers are closed with `1008`. Without
  `TENANT_BASE_DOMAIN`, routes files without `tenants` behave as before.
- `TENANT_HOST_HEADER` to read the dialled hostname from a header set by a
  trusted reverse proxy (e.g. `x-forwarded-host`) instead of `Host`; any other
  forwarded-host header is ignored.
- Connections whose host header (`Host`, or the trusted header) is missing or
  sent more than once are closed with `1008` before any upstream is dialled
  (fail closed): they never reach the global routes with the charger's
  credentials.
- Cloudflare deployment example (`deploy/cloudflare/`): a minimal Worker in
  front of a Cloudflare Container running the unchanged image, which strips
  client-supplied internal headers and injects the trusted hostname.
  `wrangler deploy` fails while the `ROUTES_JSON` secret is unset, the
  gateway's logs reach the Cloudflare dashboard (observability), and an
  end-to-end smoke test runs against the Worker + Container under
  `wrangler dev`, in CI too (`cloudflare-smoke` job).
- Per-chargeBoxId routing table loaded from a JSON file (`ROUTES_FILE`, default
  `./routes.json`): a required `default` route and optional exact-match
  `chargers` overrides, each with one `primary` and any number of read-only
  `secondaries`. The gateway **fails to start** if the file is missing or
  invalid.
- Hot reload of the routing table: the file is watched and reloaded on change;
  a failed reload keeps the previous table in effect. Existing charger sessions
  keep the route they connected with.
- `GET /healthz` health-check endpoint returning `200 ok`.
- Structured route logging on connect (chargeBoxId, resolved primary and
  secondaries).
- Per-backend `appendChargeBoxId` option in the routing table: a `primary` or
  `secondary` may be written as `{ "url": "...", "appendChargeBoxId": false }`
  to connect to a fixed CSMS endpoint URL as-is. A bare URL string keeps
  appending the chargeBoxId. This is the fork's counterpart to upstream's
  `PRIMARY_CSMS_APPEND_CHARGE_POINT_ID` / `SECONDARY_CSMS_APPEND_CHARGE_POINT_ID`.
- `LISTEN_HOST` to bind the gateway to one address or hostname (e.g.
  `127.0.0.1` behind a local reverse proxy). Unset, it listens on all
  interfaces as before.
- OCPP frame debug logging (from upstream): at `LOG_LEVEL=debug`, frames are
  logged as `[OCPP CALL|RESULT|ERROR] (<id>): <payload>`, truncated to
  `LOG_DEBUG_MESSAGE_MAX_LENGTH` characters (default `120`; set it empty to
  disable truncation).
- Multi-arch Docker image (`linux/amd64`, `linux/arm64`) published to GitHub
  Container Registry, with semver-pinned tags (never `latest`).
- Dependabot configuration for npm, GitHub Actions, and Docker dependencies.
- Conventional-commit linting (commitlint) and Git hooks (husky + lint-staged):
  format and lint staged files on commit, validate the commit message, and run
  the test suite on push.
- This changelog.

### Changed

- The default `docker-compose.yml` no longer publishes port `9000` on the host,
  so it can be used behind Coolify's proxy without reserving a host port. For
  local access, start the gateway with
  `docker compose -f docker-compose.yml -f docker-compose.local.yml up -d`.
- Replaced the upstream global `PRIMARY_CSMS_URL` / `SECONDARY_CSMS_URLS`
  environment configuration with the per-chargeBoxId routing table. Each
  upstream target URL is built as `<baseUrl>/<chargeBoxId>` (query parameters
  are kept), unless the backend opts out with `appendChargeBoxId: false`.
- Backend URLs in the routing table are validated when the table loads: they
  must parse and use `ws:`, `wss:`, `http:` or `https:`.
- Stricter environment parsing (from upstream): an invalid `PORT`, `LOG_LEVEL`
  or `LOG_DEBUG_MESSAGE_MAX_LENGTH` now stops the gateway at startup with a
  message naming the variable, instead of silently falling back.
- Synced with upstream `joulo-ocpp-proxy` up to `7750259` (merged, not
  rebased; later syncs are `git merge upstream/main`). CI commit linting only
  checks the fork's own first-parent commits.
- Renamed the project from `joulo-ocpp-proxy` to `ocpp-gateway`.
- Switched the toolchain to Vite+ (Oxlint + Oxfmt for lint/format, `vp pack`
  for bundling to `dist/index.cjs`); `tsc --noEmit` is kept as a separate
  type-check gate.
- Pinned the Node version with mise (`mise.toml`, Node 24 LTS) as the single
  source of truth for local dev, CI (`jdx/mise-action`), and the Docker images.

### Fixed

- Charger messages sent before the gateway's link to the primary CSMS is open
  (typically the `BootNotification` sent right after the handshake) are no
  longer silently dropped: they are queued (bounded, oldest dropped first,
  with a warning) and delivered in order once the link opens. Chargers no
  longer wait for a call timeout to boot after every (re)connect.

- A backend URL the WebSocket client refuses to dial (e.g. a typo such as
  `htps://`, or a `#fragment`) no longer crashes the whole gateway on the first
  charger connection: such a secondary is skipped (and logged), and such a
  primary closes the charger session like an unreachable CSMS.

- Charger reconnect loop caused by a stale session (from upstream): when a
  charger reconnects with an id that still has a live session, the old session
  and its upstream links are torn down first, since some CSMS reject a second
  connection for the same charge point. Unlike upstream, the old session is
  only replaced when the new connection sends the same `Authorization` header,
  so knowing a chargeBoxId is not enough to disconnect a live charger.
- Duplicate pongs (from upstream): `autoPong` is disabled on the charger server
  and the primary socket, so ping/pong frames are only forwarded end-to-end.
- Failed sends to a secondary are now logged as warnings instead of being
  silently ignored (from upstream).

### Security

- WebSocket messages are capped at `MAX_MESSAGE_BYTES` (default 1 MiB, instead
  of the `ws` default of 100 MiB), on the charger side and on every upstream
  CSMS link. An oversized message closes that connection with `1009` and is
  never forwarded nor queued: a charger is disconnected, a primary ends the
  session, a secondary reconnects. Values outside `1`–`2147483647` (the range
  `ws` can enforce) stop the gateway at startup. 1 MiB is a security default,
  not an OCPP limit: raise it for large vendor-specific `DataTransfer` payloads.
- Upstream replay queues (primary while connecting, each secondary while
  disconnected) are bounded by total size as well as count: 1 MiB or
  `MAX_MESSAGE_BYTES`, whichever is larger, instead of up to 100 maximum-size
  messages (~100 MiB) per queue. The oldest messages are dropped first, with a
  warning; a single maximum-size message is always queued.
- Backend URLs are redacted wherever the gateway logs them or echoes them in a
  routes file error: userinfo, query parameter values and the fragment are
  masked, so credentials in a CSMS URL never reach the logs (now collected by
  Cloudflare observability in the Cloudflare example).

### Preserved

- OCPP 1.6 / 2.0.1 sub-protocol negotiation, with the negotiated sub-protocol
  propagated to every upstream.
- Bidirectional primary link; read-only secondary mirrors whose responses are
  never returned to the charger.
- HTTP Basic Auth (`Authorization` header) forwarded as-is to all upstreams.
- Secondary resilience: auto-reconnect, keepalive ping with pong-timeout
  detection, and a bounded per-secondary replay queue.
- MIT license and upstream attribution.

[Unreleased]: https://github.com/juherr/ocpp-gateway/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/juherr/ocpp-gateway/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/juherr/ocpp-gateway/releases/tag/v0.1.0
