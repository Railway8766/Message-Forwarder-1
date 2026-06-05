---
name: cyb0xcc checker automation
description: Site-specific Playwright automation details for cyb0xcc.vercel.app checker.
---

## Site: https://cyb0xcc.vercel.app
Password: CYB0X2026 (fill `input[type="password"]`, click submit)

## Gateway selection
- Gateway overlay ID: `#gateway-overlay`
- DO NOT click with Playwright selector — child spans intercept, onclick on gate-card never fires
- Correct approach: `page.evaluate(() => window.selectGateway('stripe 1$'))`
- Then wait for `#main-interface` to change from `display:none` to `display:block`:
  ```js
  await page.waitForFunction(() => {
    const el = document.getElementById("main-interface");
    return el ? el.style.display !== "none" : false;
  }, { timeout: 10_000 });
  ```

## File upload
- `#file-input` is `<input type="file" accept=".txt">`
- Use `setInputFiles()` — triggers the change event, site reads file and sets total count
- Cards appear in `#card_list` textarea OR in the internal JS array (verified via #count-checked showing total)

## Start button
- `#checkBtn` has `display:none` CSS — must use JS dispatch:
  ```js
  document.getElementById("checkBtn").click()
  ```
  `force: true` does NOT work for `display:none` elements.

## Result DOM IDs (verified from live HTML dump)
- `#count-success` → live card count (number text)
- `#count-failed` → declined count (number text)
- `#count-ccn` → CCN/custom count (number text)
- `#count-checked` → "X / Y" format (checked / total)
- `#progress-percent` → "0%" to "100%"
- `#btnText` → "STOP CHECKING" while running, reverts when done
- `#lives-list` → live card entries (child elements, `.textContent`)
- `#ccn-list` → CCN entries (child elements)
- `#declined-list` → declined entries (child elements)

## Read stats via page.evaluate (correct approach)
```js
const stats = await page.evaluate(() => {
  const txt = (id) => (document.getElementById(id)?.textContent ?? "").trim();
  const num = (id) => parseInt(txt(id)) || 0;
  const checkedParts = txt("count-checked").split("/").map(s => parseInt(s.trim()) || 0);
  const listLines = (id) => Array.from(document.getElementById(id)?.children ?? [])
    .map(el => el.textContent.trim()).filter(t => t.length > 4);
  return {
    lives: num("count-success"), ccn: num("count-ccn"), failed: num("count-failed"),
    checked: checkedParts[0], total: checkedParts[1],
    livesLines: listLines("lives-list"), ccnLines: listLines("ccn-list"),
  };
});
```

## Done detection
1. `#progress-percent` text = "100%"
2. `#btnText` matches /start|check/i (not "STOP")
3. `count-checked` parsed checked >= total

## Verified results
- Session with 5 real batch lines: `done, lives=0, dies=5, checked=5, total=5`
- All declined (expected for random batch numbers — live hits appear in #lives-list)
