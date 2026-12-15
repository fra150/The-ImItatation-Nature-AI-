import { test, expect } from '@playwright/test';
import { CREDENTIALS, blockExternalRequests, gotoOps, login } from './helpers.js';

test('Connessioni simula drone e sensore senza scrivere sui dispositivi', async ({ page }) => {
  await blockExternalRequests(page);
  await login(page, CREDENTIALS.admin);
  const writes = [];
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().includes('/api/ops/devices/')) {
      writes.push(new URL(request.url()).pathname);
    }
  });
  await gotoOps(page, '/ops/resources');
  await page.getByRole('tab', {name:'Connessioni'}).click();
  await expect(page.getByText('Non configurato', {exact:true})).toBeVisible();
  await expect(page.getByText('drones/SKYDIO-01/telemetry')).toBeVisible();
  const start = page.getByRole('button', {name:'Avvia simulazione'});
  const stop = page.getByRole('button', {name:'Interrompi'});
  await start.click();
  await expect(page.getByText('Batteria %')).toBeVisible();
  await expect(page.locator('.device-log time').nth(1)).toBeVisible();
  await stop.click();
  await page.setViewportSize({width:375, height:812});
  await page.getByLabel('Tipo dispositivo').selectOption('sensors');
  await start.click();
  await expect(page.getByText('Temperatura °C')).toBeVisible();
  expect(await page.locator('.ops-content').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await stop.click();
  await page.getByLabel('Sorgente').selectOption('temperature');
  await expect(page.getByRole('button', { name:'Collega dispositivo' })).toBeDisabled();
  expect(writes.length).toBeGreaterThanOrEqual(3);
  expect([...new Set(writes)]).toEqual(['/api/ops/devices/preview']);
});
