import { test, expect } from '@playwright/test';
import { CREDENTIALS, blockExternalRequests, gotoOps, login } from './helpers.js';

test.beforeEach(async ({ page }) => {
  await blockExternalRequests(page);
});

test('Dashboard aggiorna gli incendi spenti e rimuove la stima di propagazione', async ({ page }) => {
  const fire = { id: 2456, location: 'Prova risoluzione', latitude: 42, longitude: 13, status: 'detected' };
  await page.route('**/api/fire-events', route => route.fulfill({ json: [fire] }));
  await page.route('**/api/fire-events/2456/spread', route => route.fulfill({
    json: { available: true, bearingDeg: 90, projectedDistanceMeters: 5000 },
  }));
  await login(page, CREDENTIALS.admin);
  const marker = page.locator('.map path[stroke="#f97316"]');
  await expect(marker).toHaveCount(2);
  await expect(page.getByText(/Prova risoluzione/)).toBeVisible();
  await page.evaluate(async (fire) => {
    const { socket } = await import('/src/socket.js');
    for (const listener of socket.listeners('fire:resolved')) listener(fire);
  }, { ...fire, status: 'extinguished' });
  await expect(page.getByText(/Prova risoluzione/)).toHaveCount(0);
  await expect(marker).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Scarica CSV (1)' })).toBeVisible();
});

test('Report non mostra righe precedenti se il filtro audit fallisce', async ({ page }) => {
  await login(page, CREDENTIALS.admin);
  await page.route('**/api/audit?*', route => {
    const filtered = new URL(route.request().url()).searchParams.has('action');
    return filtered
      ? route.fulfill({ status: 500, json: { message: 'Filtro non disponibile' } })
      : route.fulfill({ json: { items: [{ id: 1, actorUsername: 'TestPrecedente' }], count: 1 } });
  });
  await gotoOps(page, '/ops/reports');
  await expect(page.getByText('TestPrecedente')).toBeVisible();
  await page.locator('#audit-action-filter').fill('fire.update');
  await page.getByRole('button', { name: 'Aggiorna', exact: true }).click();
  await expect(page.getByText('Filtro non disponibile')).toBeVisible();
  await expect(page.getByText('TestPrecedente')).toHaveCount(0);
  await expect(page.locator('.ops-kpi').filter({ hasText: 'Eventi audit' })).toContainText('—');
});
