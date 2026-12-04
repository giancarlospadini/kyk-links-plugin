---
description: Show click analytics for a KYK.it link
argument-hint: <link-id | search text> [days]
---

Report analytics for the link described by `$ARGUMENTS`.

- A number is the link id. Otherwise call `kyk_list_links` with `search` set to the text and pick
  the match, asking the user if several fit.
- A second number is the window in days (default 30).
- Call `kyk_link_analytics`, then summarise in prose: total vs unique clicks, trend, top countries,
  top devices, top referrers. No raw JSON unless asked.
- With no arguments, list the account's links with their click counts instead.
