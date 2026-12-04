# KYK.it Short Links & Dynamic QR — Claude plugin

Create short links on [KYK.it](https://kyk.it), generate QR codes, and read click analytics
straight from Claude.

A QR code can't be edited once it's printed — but a short link can be retargeted any time. This
plugin builds every QR on top of a KYK.it short link, so a poster, menu, label or business card
keeps working when the destination changes, and all the scans land in one analytics history.

## Install

```bash
claude plugin marketplace add https://www.kyk.it/plugin/marketplace.json
claude plugin install kyk-links@kyk
```

From the GitHub repository instead:

```bash
claude plugin marketplace add giancarlospadini/kyk-links-plugin
claude plugin install kyk-links@kyk
```

Then paste your API token when Claude asks for it, or set it later with `/plugin`. The token is
free: create an account at <https://kyk.it/dashboard/register.html>, then **Dashboard → Settings →
API token**.

QR generation works with no token at all. Everything that touches links needs one.

## Use it

Just ask:

- "shorten https://example.com/a/very/long/landing-page and give me a QR for the poster"
- "make the QR for link 128 point at the January menu instead"
- "how many scans did the restaurant QR get last week, and from which countries?"
- "I need five links for the campaign, one per channel, with UTM tags"

Or use the commands:

| Command | What it does |
|---|---|
| `/kyk-links:shorten <url> [code]` | Short link, optionally with a vanity code and a QR |
| `/kyk-links:qr <url \| link-id> [png\|svg]` | QR code as PNG or print-ready SVG |
| `/kyk-links:stats <link-id \| text> [days]` | Clicks, countries, devices, referrers |

## Tools exposed to Claude

| Tool | Purpose |
|---|---|
| `kyk_shorten` | Create a short link (custom code, title, optional QR) |
| `kyk_qr_code` | QR as PNG, SVG or terminal ASCII; colours, scale, ECC level |
| `kyk_list_links` | List and search links with click counts |
| `kyk_link_details` | One link's details |
| `kyk_update_link` | Retarget a printed QR, or rename a link |
| `kyk_link_analytics` | Clicks, unique clicks, geography, devices, referrers |
| `kyk_delete_link` | Delete a link and its history |
| `kyk_account` | Check the token and the account |

## Configuration

| Setting | Default | Notes |
|---|---|---|
| `api_token` | — | From the KYK.it dashboard, Settings tab. Stored by Claude as a secret |
| `api_base_url` | `https://www.kyk.it/api/v1` | Only for self-hosted KYK instances |

Rate limits: 100 link creations per hour on an authenticated token, 10 per hour anonymous.
Destination URLs are checked against Google Safe Browsing server-side; flagged URLs are rejected.

## How it works

- `mcp/server.js` — MCP stdio server, plain JSON-RPC, no dependencies.
- `mcp/kyk.js` — REST client for the [KYK.it API](https://kyk.it/docs.html) (`fetch`, Node 18+).
- `mcp/qr.js` — QR encoder written from scratch: Reed-Solomon ECC, mask selection, PNG and SVG
  writers. Byte mode, versions 1–10, ECC levels L/M/Q/H. No npm dependencies, nothing leaves the
  machine when you generate a code. Output is verified module-for-module against the reference
  `qrcode` library and decodes with `jsQR`.

Only outbound host: `www.kyk.it`.

## Privacy

The plugin sends a URL to KYK.it only when you ask for a short link or read analytics, using your
own token. QR rendering is entirely local. See the
[privacy policy](https://kyk.it/privacy-policy.html) and
[terms](https://kyk.it/terms-of-service.html).

## Releasing

`marketplace.json` and `kyk-links-<version>.zip` in this folder are generated:

```bash
npm run release          # or: node scripts/release.js
```

The script rebuilds the archive (excluding itself and `marketplace.json`, so the build is
deterministic), writes the new sha256 into `marketplace.json`, and deletes archives of older
versions. Bump `version` in `.claude-plugin/plugin.json` first, run it, then upload the whole
folder — the two generated files sit next to the sources, so an FTP sync publishes them.

`.claude-plugin/marketplace.json` is the other catalog: it uses a relative source and serves the
GitHub install path. Both stay in sync by name and version.

## License

MIT — see [LICENSE](LICENSE).
