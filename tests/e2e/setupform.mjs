/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text. Section 13 matters here: run a modified
 * version as a network service and its users are entitled to your source.
 */

/* The first screen: "activate the lock" looks and is unpressable until every
 * field is filled, the two passwords match and the terms are accepted.
 *
 *   node tests/e2e/_local-stack.mjs setupform
 */
import { chromium, webkit } from 'playwright';
import { createChecks } from './_check.mjs';

const { results, check } = createChecks({ maxDetail: 300, entry: (_name, ok) => Boolean(ok) });
const base = process.env.PKG_URL || 'http://localhost:8123';
for (const [name, engine] of [['chromium', chromium], ['webkit', webkit]]) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    await page.goto(`${base}/index.html`, { waitUntil: 'load' });
    await page.waitForTimeout(2500);
    await page.evaluate(() => { document.getElementById('mobileInstallGate')?.classList.add('hidden'); });
    const look = () => page.evaluate(() => { const b = document.getElementById('setupBtn'); const s = getComputedStyle(b); return { disabled: b.disabled, opacity: Number(s.opacity), cursor: s.cursor }; });
    const set = (values) => page.evaluate((v) => {
      for (const [id, value] of Object.entries(v)) {
        const el = document.getElementById(id);
        if (el.type === 'checkbox') el.checked = value;
        else if (el.tagName === 'SELECT') {
          /* The lists drop what another question has taken: the value, not the position. */
          const taken = ['secQ1', 'secQ2', 'secQ3'].filter((q) => q !== id).map((q) => document.getElementById(q).value);
          el.value = [...el.options].map((o) => o.value).find((v) => v && !taken.includes(v));
        } else el.value = value;
        el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }, values);
    const pale = (s) => s.disabled && s.opacity < 0.5 && s.cursor === 'not-allowed';
    let s = await look();
    check(`${name}: pale and unpressable on an empty form`, pale(s), JSON.stringify(s));
    await set({ setupPassword: 'Strong#Pass2026', confirmPassword: 'Strong#Pass2027', secQ1: 1, secQ2: 2, secQ3: 3, secA1: 'a', secA2: 'b', secA3: 'c', acceptTermsCheckbox: true });
    s = await look();
    check(`${name}: still pale while the passwords differ`, pale(s), JSON.stringify(s));
    await set({ confirmPassword: 'Strong#Pass2026', secA3: '' });
    check(`${name}: and while an answer is missing`, pale(await look()));
    await set({ secA3: 'c', acceptTermsCheckbox: false });
    check(`${name}: and while the terms are not accepted`, pale(await look()));
    await set({ acceptTermsCheckbox: true });
    if ((await look()).disabled) await set({ secQ1: 0, secQ2: 0, secQ3: 0 });
    s = await look();
    check(`${name}: full strength and pressable once everything is in order`, !s.disabled && s.opacity === 1, JSON.stringify(s));
  } finally {
    await browser.close();
  }
}
const failed = results.filter((ok) => !ok).length;
console.log(`\n===== ${failed} failed of ${results.length} =====`);
process.exitCode = failed ? 1 : 0;
