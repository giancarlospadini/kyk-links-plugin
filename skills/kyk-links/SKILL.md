---
name: kyk-links
description: Shorten URLs, build QR codes, and read click analytics with KYK.it. Use whenever the user wants a short link or a tracked link, a QR code for a URL, poster, menu, label, business card or packaging, a QR whose destination they can change later ("dynamic QR"), click or scan statistics for a link, or a batch of campaign links with UTM parameters.
---

# KYK.it short links and dynamic QR codes

Use the `kyk` MCP tools from this plugin. Never scrape the KYK.it website or call its
endpoints with `curl` — the tools handle auth, rate limits and error messages.

| Need | Tool |
|---|---|
| Shorten a URL | `kyk_shorten` (`with_qr: true` to get the QR in one step) |
| QR code as PNG / SVG / terminal preview | `kyk_qr_code` |
| List or search links | `kyk_list_links` |
| One link's details | `kyk_link_details` |
| Change destination, title, description | `kyk_update_link` |
| Clicks, countries, devices, referrers | `kyk_link_analytics` |
| Deactivate a link | `kyk_delete_link` (confirm with the user first; soft delete) |
| Check the token and account | `kyk_account` |

## The one rule that matters: dynamic QR

A QR code cannot be edited once it is printed. A **KYK.it short link can be retargeted at any
time**. So:

1. `kyk_shorten` the destination → you get a short link such as `https://kyk.it/promo26`.
2. `kyk_qr_code` with that link's `link_id` → the QR encodes the short link.
3. Later, `kyk_update_link` with a new `original_url` → every printed code now leads somewhere
   else, and the scans stay in the same analytics history.

Never encode a raw destination URL in a QR that will be printed, shared as an image, or put on
packaging. If the user asks for a QR of a long URL, shorten it first and say why in one line.
Encode a raw URL only when the user explicitly wants no redirect and no tracking.

## Practical defaults

- **Error correction**: `Q` (the tool's default) for anything printed or carrying a logo; `M` is
  fine for screens; use `H` for small labels, curved surfaces or rough print.
- **Size**: `scale: 8` gives a crisp on-screen code. For print, prefer `format: "svg"` — it scales
  to any size without blur. Rule of thumb for scanning: the printed code should be at least
  1/10th of the expected scan distance (2 cm code ≈ 20 cm reach).
- **Quiet zone**: leave the default 4 modules. Do not go lower for print.
- **Colour**: keep real contrast (dark modules dark, background light). Inverted or low-contrast
  codes fail on many scanners. `light: "transparent"` gives a PNG with an alpha background for
  layouts.
- **Custom codes**: short, lowercase, memorable (`custom_code: "menu"`); they are unique per
  domain, so a clash returns an error — suggest an alternative instead of retrying blindly.

## Campaigns and batches

When the user wants several links for one campaign:

- Put the tracking parameters on the **destination** URL (`?utm_source=poster&utm_medium=qr`),
  one short link per channel, so analytics separate the channels.
- Give each link a `title` naming the channel — it is the only label visible in listings later.
- Create them one tool call at a time and report the table of short URLs at the end. Mind the
  rate limit: 100 links/hour on an authenticated token.

## Reading analytics

`kyk_link_analytics` returns totals plus geography, device and referrer breakdowns. When the user
asks "how is it doing", fetch the window they mean (`days`, default 30), then summarise in prose:
total vs unique clicks, top countries, top referrers, and the trend. Do not dump the raw JSON
unless asked.

## Deleting is a deactivation

`kyk_delete_link` takes the link out of the account's list and makes its code resolve to the 404
page. The record and the clicks stay on the server. Say "deactivated" rather than "erased" when
reporting it, and never offer it as a way to erase data.

## Setup and failures

Everything except local QR generation needs an API token: KYK.it dashboard → **Settings** →
**API token**, pasted into the plugin configuration (or `KYK_API_TOKEN`). A free account at
<https://kyk.it/dashboard/register.html> is enough to start.

- `401` → token missing, wrong or revoked; point at the Settings tab.
- `429` → rate limit hit (10/hour anonymous, 100/hour with a token); wait or slow down.
- `400` on create → invalid URL, or Google Safe Browsing flagged the destination as unsafe. Report
  it plainly; do not retry with a tweaked URL to get around the check.
- Custom code taken → propose a free alternative.

QR generation runs entirely locally and works with no token at all.
