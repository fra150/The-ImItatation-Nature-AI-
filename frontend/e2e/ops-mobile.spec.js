import { test, expect } from '@playwright/test';
import { blockExternalRequests, CREDENTIALS, gotoOps, login, opsNavLink } from './helpers.js';

test('Console su telefono, risorse e navigazione senza scorrimento laterale', async ({page}) => {
  await page.setViewportSize({width: 375, height: 812});
  await blockExternalRequests(page);
  await login(page, CREDENTIALS.admin);
  await gotoOps(page, '/ops/resources');
  const nav = page.locator('.ops-nav');
  await expect(nav.getByRole('link')).toHaveCount(6);
  expect(await nav.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await expect(page.locator('.ops-territories article').first()).toBeVisible();
  const add = page.getByRole('button', { name: 'Nuova area' });
  await add.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.keyboard.press('Escape');
  await expect(add).toBeFocused();
  await page.getByRole('tab', {name:'Sensori'}).click();
  await expect(page.locator('.ops-table tbody tr').first()).toBeVisible();
  expect(await page.locator('.ops-table-wrap').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await opsNavLink(page,'Report & audit').click();
  await expect(page.getByRole('heading', {name:'Registro audit'})).toBeVisible();
  expect(await page.locator('.ops-content').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});
