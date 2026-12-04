---
description: Generate a dynamic QR code for a URL or an existing KYK.it link
argument-hint: <url | link-id> [png|svg]
---

Produce a QR code for `$ARGUMENTS` following the `kyk-links` skill.

- A bare number is a KYK.it link id: pass it as `link_id` to `kyk_qr_code`.
- A URL that is not already a `kyk.it` short link: shorten it first with `kyk_shorten`, then build
  the QR on the resulting link id, so the printed code can be retargeted later. Say in one line
  that you did this.
- Honour a `png` or `svg` word in the arguments; default to `png` for screens, and recommend `svg`
  when the user mentions print, posters, labels or packaging.
- Report the file path, what the code encodes, and the link id to use for retargeting.
