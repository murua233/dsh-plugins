# DeepSeek balance

Shows a coin and the available balance for the current DeepSeek route below the composer, immediately before the context-usage percentage.

## When it is shown

- Only while the session's selected model comes from **DeepSeek account** (`deepseek-account`) or **DeepSeek API** (`deepseek-official`).
- Hidden automatically for third-party and local models (for example a local Qwen model).
- The dock row reads: the built-in activity statistics, the built-in usage statistics, this plugin's coin and balance, then the built-in context-occupancy percentage (for example `26%`).
- Available balance = top-up balance + bonus balance. Multiple currencies are listed side by side (`¥12.34 · $1.23`). Clicking the coin opens a details card with the top-up/bonus breakdown, the current session's total spend, today's usage, the update time, the billing phase and any failure reason, plus a "Refresh now" button; the hover tooltip is gone.
- The balance belongs to the DeepSeek account or API key as a whole, not to one model.
- When the DeepSeek API reports `is_available: false`, the pill adds an "Insufficient" marker beside the amount and explains it on hover.
- Before the coin, a 峰/谷 glyph marks the current DeepSeek billing phase: a red 峰 for peak hours (Beijing time on weekdays 09:00–12:00 and 14:00–18:00, excluding Chinese public holidays) and a green 谷 for every other time (including weekends and all-day public holidays); peak unit prices are about double the off-peak rate. The phase is computed from Beijing time, independent of the local clock.

## Per-row chips

- **Spend chip (cloud DeepSeek sessions only)**: every cloud assistant reply row carries the **whole-turn spend** — the sum of every model call in that turn (thinking, tool calls, follow-up generation after tool results, and the final answer), each priced at its own model/phase rate — right before the time label; clicking the coin opens the details card with the turn's cache-hit/miss/output breakdown and call count. Per-call detail stays in the host's `turns`; the page shows only the turn total so the last call's charge is never mistaken for the cost of the reply. Local rows show no amount.
- **Duration chip (all providers)**: every assistant message row carries a plain-text "took Xs" after the time label, including local and third-party sessions; it is read from the host session log's turn start/end events (whole-turn duration, shared by the steps of one turn) via the local sessionOnly route, never an external request.
- **Row alignment**: chips pair to message rows minute-by-minute from the session log, with virtualization-aware head/tail alignment; only mounted rows are scanned, so the chip count stays bounded on very long sessions.
- Billing tokens use DSH's disjoint `TokenUsage` fields: `inputTokens` is uncached input (charged at the cache-miss rate), `cacheReadTokens` is cache-hit input, `cacheWriteTokens` is charged on the miss side, and `outputTokens` uses the output rate. Prices come from the official model × Beijing peak/off-peak table; the auxiliary fallback prefers the official usage export rows (multiple rows of one token type collapse to their amount-weighted average price), then falls back to the built-in default (flash off-peak: miss input ¥1 per million, hit ¥0.02, output ¥4 — indicative only). Turns without a usage field or without a price are skipped; amounts are estimates and platform billing can lag.

## Refresh behavior

- Immediately when switching between the two DeepSeek providers (DeepSeek account ↔ DeepSeek API) or to/from DeepSeek; switching models inside the same DeepSeek provider shares the same wallet and needs no new lookup. The provider-level snapshot cache holds at most 4 entries; a cached snapshot is painted first on switch and refreshed in the background when older than 30 seconds or when the provider changed.
- The balance pill makes no periodic poll: it refreshes on cold start, provider switch, when the current session's `running` state turns from `true` to `false` (turn end), a click, and when the page becomes visible again, the window regains focus, or the network comes back.
- The per-row spend/duration data uses a separate `sessionOnly=1` sessionCost request that never calls the official balance or usage APIs (its price fallback only reads the already-cached export, no new request): it paints from the in-memory per-session cache first on switch, refreshes once at turn end (`running` true→false), self-heals with at most two retries per minute bucket, and keeps a 120s backstop poll. The main balance request no longer carries sessionId, so wallet/today-used and sessionCost each have one job. The Host dedupes bursts in a 700ms window and caches the fold by event count plus price signature; the renderer caps its session cache at 50 sessions / 200k entries (counting both `allTurns` and `turns`).
- When the window regains focus or the network comes back.
- Once when the turn really ends (host session `running` goes true → false); intermediate thinking and tool-call steps do not refresh.
- Clicking the coin toggles the details card (an outside click or Escape closes it); the card carries the manual "Refresh now" action. A failed refresh keeps the last good amount, adds a warning glyph beside it, and explains the failure in the details card or through the accessible label; with no earlier value the pill shows "Balance unavailable".

DeepSeek billing can lag, so the reading is a trigger-refreshed snapshot rather than a per-token live deduction.

## Data and privacy

- **DeepSeek account**: reads the Platform wallet through DSH's account service (`deepseekAccount.getBalance`) and combines its top-up and bonus wallets.
- **DeepSeek API**: authorizes with DSH's `deepseekAuth` using the existing API key and calls `GET /user/balance` on the connected official deployment.
- Both paths run in the Host; the browser receives only normalized currency amounts and an error code. Credentials never enter the client, the plugin configuration or a third party.
- The plugin registers one owner-only GET route, `/dsh-deepseek-balance/query`. The request must pass the Host's authenticated route admission and the Peer's principal must be `owner`. Responses use `Cache-Control: no-store`.
- It adds no Session records, makes no model calls and does not alter the conversation.

## Configuration

Set these fields in the plugin row's `config` in `cordis.patch.yml`:

| Field | Default | Range | Meaning |
| --- | --- | --- | --- |
| `requestTimeoutMs` | `15000` | 1000–60000 | Timeout for one balance lookup in milliseconds |

```yaml
- id: deepseek-balance
  name: '@local/deepseek-balance'
  config:
    requestTimeoutMs: 15000
```

## Limitations

- Only the two official DeepSeek provider ids are recognized. DeepSeek models reached through other compatible APIs such as OpenRouter, other third-party providers, or a local deployment never show this pill: those routes have no DeepSeek wallet to query.
- The account wallet and the API key balance are separate channels; which one appears depends on the provider selected for the session.
- A signed-in DeepSeek account or a configured DeepSeek API key is required. Signed-out, missing-key, expired-credential, rate-limited and timed-out lookups show the unavailable state with a reason on hover.
- Amounts are shown to the cent and truncated toward zero; a positive amount below one cent reads `<¥0.01`.
- Automatic polling only runs while the page is visible; hidden tabs do not keep polling.

## Debug log

- The Host appends **transient failures** (network errors, lookup timeouts, HTTP 5xx, malformed responses, internal errors) to `debug.log` in the plugin directory: UTC time, provider, error code, HTTP status and the connection-level detail (errno, cause code, message) for post-mortem diagnosis of the occasional "network error".
- The file is capped at 256KB and rotates once to `debug.log.1`; write failures are swallowed so they never affect the balance display.
- Not logged: signed-out, missing-key, expired-credential, rate-limited and unsupported-environment outcomes — they repeat on every refresh and already carry a reason in the UI.

## Development and tests

Built for DSH `0.3.0-rc.3`; there is no build step. `index.js` is the Host entry, `client.js` the browser entry, and `lib/` holds Host-side pure helpers and the lookup service.

```powershell
node --test test/*.test.mjs
node --check index.js
node --check client.js
```

Unit tests cover wallet normalization (top-up + bonus, multiple currencies, malformed data), both DeepSeek lookup paths, 401/429/timeout/network failures, concurrent coalescing and short caching, the peak/off-peak phase computation (half-open windows, weekends, public holidays, Beijing-time conversion), the query route's owner check, method check and parameter validation, and the debug log's writing, rotation and error-detail extraction.
