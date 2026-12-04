---
description: Shorten a URL with KYK.it, optionally with a custom code and a QR code
argument-hint: <url> [custom-code]
---

Shorten the URL given in `$ARGUMENTS` using the `kyk_shorten` tool.

- First argument: the destination URL. Second argument, if present: the custom code.
- If `$ARGUMENTS` is empty, ask which URL to shorten and stop.
- If the user's text asks for a QR code too, pass `with_qr: true`.
- Report the short URL, its numeric link id, and that the destination can be retargeted later
  with `kyk_update_link`.
