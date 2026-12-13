import { test, expect } from '@playwright/test';
import { CREDENTIALS, blockExternalRequests, login } from './helpers.js';

test.beforeEach(async ({ page }) => {
  await blockExternalRequests(page);
});

test('Mappa e livelli locali delle tre aree, storico e avvisi', async ({ page }) => {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await login(page, CREDENTIALS.admin);
  const relief = page.locator('.map .leaflet-image-layer');
  const select = page.getByLabel('Inquadra area');
  await expect(relief).toHaveAttribute('src', /etna.*webp/);
  const sensor = page.locator('.map .na-pin.sensors .na-dot').first();
  const toggle = page.locator('.na-legend').getByRole('button', { name: 'Sensori' });
  await expect(sensor).toBeVisible();
  await toggle.click();
  await expect(sensor).toHaveCount(0);
  await toggle.click();
  await select.selectOption({ label: 'Gennargentu' });
  await expect(relief).toHaveAttribute('src', /gennargentu.*webp/);
  await select.selectOption({ label: 'Aspromonte' });
  await expect(relief).toHaveAttribute('src', /aspromonte.*webp/);
  await expect(page.locator('.map .na-pin.archive')).toHaveCount(0);
  await page.getByRole('button', { name: 'Estinti' }).click();
  await page.locator('.na-pin.archive .na-dot').click();
  await expect(page.locator('.leaflet-popup')).toContainText('Versante est Aspromonte');
  await page.getByRole('button', { name: 'Espandi mappa' }).click();
  await expect(page.locator('#mappa')).toHaveClass(/expanded/);
  await page.keyboard.press('Escape');
  await expect(page.locator('#mappa')).not.toHaveClass(/expanded/);
  await page.getByRole('button', { name: /^Avvisi/ }).click();
  await page.getByRole('link', { name: /ASP-LIDAR-01/ }).click();
  await expect(page.getByRole('tab', {name:'Sensori'})).toHaveAttribute('aria-selected','true');
  expect(errors).toEqual([]);
});

test('Un errore parziale non azzera conteggi e permette di riprovare', async ({ page }) => {
  let failing = true;
  await page.route('**/sensors', route => failing ? route.fulfill({ status:503, json:{message:'Offline'} }) : route.continue());
  await login(page, CREDENTIALS.admin);
  await expect(page.getByRole('alert')).toContainText('Sensori');
  await expect(page.locator('.na-sensors')).toContainText('Non disponibile');
  await expect(page.locator('.na-fires')).toContainText('1 ad alta gravità');
  failing = false;
  await page.getByRole('button', { name:'Riprova' }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.locator('.na-sensors')).toContainText('3 attivi');
});

test('Telefono: navigazione, pannelli e dimensioni senza overflow', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await login(page, CREDENTIALS.viewer);
  await expect(page.locator('.map .leaflet-image-layer')).toBeVisible();
  for (const label of ['Sensori', 'Telemetria', 'Comandi', 'Satellite', 'Aree']) {
    await page.locator('.na-tool-tabs').getByRole('button', { name:label }).click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  }
  await page.getByRole('button', { name:'Menu', exact:true }).click();
  await page.getByRole('navigation').getByText('Flotta').click();
  await expect(page).toHaveURL(/ops\/fleet$/);
});
