# Product usage data and diagnostics

In this build, the desktop app and the `t3` server send no product usage events or relay connection traces unless you opt in. Prompts, responses, file contents, and credentials are never included (unless you explicitly approve an [agent feedback](#agent-feedback) card with conversation text attached).

## Product usage events

Off unless you set `T3CODE_TELEMETRY_ENABLED=true` before the server starts and also set `T3CODE_TELEMETRY_KEY` and `T3CODE_TELEMETRY_HOST`. There is no built-in key or host, so nothing goes to `ingest.t3.codes` on its own.

When on, events go out under a hashed random install ID (plus a hashed T3 Connect account ID when signed in). The server does not read `~/.codex/auth.json`, `~/.claude.json`, or other tools' credential files, and clients do not send hashed account or device IDs. Events contain provider, catalog model name (non-catalog models report as custom), reasoning effort, permission mode, turn/request outcome, duration, release channel, and token counts.

## Disable telemetry

- **Server / CLI**: Telemetry stays off while `T3CODE_TELEMETRY_ENABLED` is unset or `false`. `DO_NOT_TRACK=1` keeps it off even when `T3CODE_TELEMETRY_ENABLED=true`.
- **Desktop app**: The app reads these variables from your shell profile (macOS/Linux) or user environment variables (Windows). Change them there and restart.
- **Managed policy**: Administrators can set `"telemetry": false` in [managed policy](./managed-policy.md#other-capabilities) for servers and desktop apps.
- **Mobile app**: **Send crash reports** in **Settings → About T3 Code → Diagnostics** is off until you turn it on. **Send connection traces** appears only when the build sets a trace URL, dataset, and token, and is then on until you turn it off; there is no built-in Axiom endpoint.

## Relay connection diagnostics

Off unless `T3CODE_TELEMETRY_ENABLED=true` and a trace URL, dataset, and token are configured. When on, T3 Connect sends connection timings, request paths, environment/thread IDs, and error types (no addresses, logs, or stack frames) to that receiver. Browsers opened from the server follow the server's setting. `DO_NOT_TRACK=1`, managed policy, and `T3CODE_OTEL_SDK_DISABLED` / `OTEL_SDK_DISABLED` also turn it off.

## Agent feedback

Ask your agent to report a T3 Code bug or missing capability to the T3 team. Choose how reports are sent in **Settings → Maintenance → Agent feedback**.

- **When I ask** (default) shows you a report when you ask for one. Nothing is sent until you approve it.
- **Off** disables feedback tools and `t3 feedback`.
- **Automatic** also lets agents report T3 Code problems on their own. These reports can include the problem kind, tool or command name, error code, provider, and model. They exclude report and conversation text. This mode enables `t3 feedback` CLI reporting (up to 10 reports per hour).

Approval cards show exact payloads (expected/actual/workaround, turn outline with no text, and optional **Include the conversation** up to 16 KB). File paths, usernames, hostnames, git remotes, and secret-like strings are scrubbed before saving, and reports use one-off random IDs. Inspect local reports with `t3 feedback list [--json]`.

## Agent activity for mobile notifications

**Settings → Sharing & access → Publish agent activity** sends project/thread titles, model names, and turn status to the T3 Connect relay for [mobile notifications and live activities](./mobile-notifications.md). This is independent of telemetry—turn it off directly on the host if you don't want it.

## Export diagnostics to your own OpenTelemetry receiver

Open **Settings → Maintenance → Diagnostics** (per environment) and enter OTLP HTTP endpoints (e.g. `http://localhost:4318/v1/traces`), save, and restart the server. Use **Test** to verify connectivity.

`T3CODE_OTLP_*_URL` and standard `OTEL_EXPORTER_OTLP_*` env vars override saved settings (use `T3CODE_OTLP_HEADERS` / `T3CODE_OTLP_PROTOCOL=http/protobuf` or the standard `OTEL_EXPORTER_OTLP_*` equivalents for auth and protobuf). Saved endpoints are sent without headers (neither `T3CODE_OTLP_HEADERS` nor `OTEL_EXPORTER_OTLP_*HEADERS`). For a collector that needs auth headers, set its endpoint with `T3CODE_OTLP_*_URL` plus `T3CODE_OTLP_HEADERS`, or with `OTEL_EXPORTER_OTLP_ENDPOINT` / `OTEL_EXPORTER_OTLP_<SIGNAL>_ENDPOINT` plus the matching `OTEL_EXPORTER_OTLP_[<SIGNAL>_]HEADERS`.
