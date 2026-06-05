---
name: cyb0xcc checker automation
description: Site-specific Playwright automation details for cyb0xcc.vercel.app checker.
---

## Site: https://cyb0xcc.vercel.app
Password: CYB0X2026 (fill `input[type="password"]`, click submit)

## Gateway selection page
- "SELECT GATEWAY" screen shows 5 cards: STRIPE AUTH (coming soon), stripe 1$ (ONLINE), PAYPAL $1 (coming soon), ADYEN AUTH (coming soon), SHOPIFY+00 (coming soon)
- Selector `:is(button, div, li, a, span):has-text("STRIPE")` returns 12 elements
- The ONLINE (active) one is `nth(1)` = "stripe 1$"
- Click it to open the checker panel

## Checker panel
- File input: `input[type="file"]` — use `setInputFiles()` with the coupon batch content
- Start button: `id="checkBtn"` but has `display:none` CSS — **must use JS dispatch**:
  ```js
  await page.evaluate(() => document.getElementById("checkBtn")?.click())
  ```
  `force: true` does NOT work for `display:none` elements — only JS dispatch works.

## Results
- Results boxes contain Live, Dead/Dies, Unknown sections
- Use `getBoxText(page, "live", "Live", "Lives")` etc. to extract
- Parse with `parseBoxLines(text)` — lines must have 5+ chars and contain a digit

## Done detection
- Check for `[class*="done"]` elements
- Check for 100% in progress bar
- Check if `checked >= total`

## Notes
- The page is a SPA — screenshots always show the gateway page as it's the visual "root"
- All checker content (results, file input) is in a hidden panel activated by clicking the gateway card
- `fullPage: true` screenshots still show gateway page because results panel is conditionally rendered
