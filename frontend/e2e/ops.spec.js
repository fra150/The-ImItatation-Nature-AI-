import { test, expect } from '@playwright/test';
import {
  CREDENTIALS,
  blockExternalRequests,
  gotoOps,
  hrefOf,
  login,
  opsNavLink,
} from './helpers.js';

test.describe('Console operativa /ops (tour admin)', () => {
  let pageErrors = [];

  test.beforeEach(async ({ page }) => {
    pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await blockExternalRequests(page);
    await login(page, CREDENTIALS.admin);
  });

  test.afterEach(() => {
    expect(pageErrors, `Errori JavaScript non gestiti: ${pageErrors.join(' | ')}`).toEqual([]);
  });

  test('Situazione, Incidenti e dettaglio incidente reale', async ({ page }) => {
    // 1. /ops — Situazione
    await gotoOps(page, '/ops');
    await expect(page.getByRole('heading', { name: 'Situazione operativa' })).toBeVisible();
    await expect(page.locator('.ops-kpi').first()).toBeVisible();

    // 2. /ops/incidents — Incidenti
    await opsNavLink(page, 'Incidenti').click();
    await expect(page).toHaveURL(/\/ops\/incidents$/);
    await expect(page.getByRole('heading', { name: 'Incidenti' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Elenco' })).toBeVisible();

    // 3. /ops/incidents/:id — id ricavato dalla prima riga reale.
    const firstRowLink = page.locator('table.ops-table tbody tr').first().getByRole('link').first();
    await expect(firstRowLink).toBeVisible();
    const location = await firstRowLink.locator('strong').innerText();
    const incidentHref = await hrefOf(firstRowLink);
    expect(incidentHref).toMatch(/\/ops\/incidents\/\d+$/);

    await page.goto(incidentHref);
    await expect(page).toHaveURL(/\/ops\/incidents\/\d+$/);
    await expect(page.locator('h1.ops-title')).toContainText(location);
    await expect(page.getByRole('heading', { name: 'Scheda incidente' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Mappa intervento' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Timeline eventi' })).toBeVisible();

    // 10. /ops/reports/incidents/:id — report stampabile dello stesso incidente.
    const reportHref = await hrefOf(page.getByRole('link', { name: /Stampa report/ }));
    expect(reportHref).toMatch(/\/ops\/reports\/incidents\/\d+$/);
    await page.goto(reportHref);
    await expect(page.getByRole('heading', { name: 'Report incidente' })).toBeVisible();
    await expect(page.getByText(/Rapporto incidente #\d+/)).toBeVisible();
  });

  test('Flotta e dettaglio drone reale', async ({ page }) => {
    // 4. /ops/fleet — Flotta
    await gotoOps(page, '/ops/fleet');
    await expect(page.getByRole('heading', { name: 'Flotta droni' })).toBeVisible();

    const firstCard = page.locator('.ops-drone-card').first();
    await expect(firstCard).toBeVisible();

    // 5. /ops/fleet/:id — id ricavato dalla prima card disponibile.
    const droneHref = await hrefOf(firstCard.getByRole('link', { name: 'Dettaglio' }));
    expect(droneHref).toMatch(/\/ops\/fleet\/\d+$/);

    await page.goto(droneHref);
    await expect(page).toHaveURL(/\/ops\/fleet\/\d+$/);
    await expect(page.locator('h1.ops-title')).not.toBeEmpty();
    await expect(page.getByRole('heading', { name: 'Telemetria', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: /Torna alla flotta/ })).toBeVisible();
  });

  test('Missioni e planner', async ({ page }) => {
    // 6. /ops/missions — Missioni
    await gotoOps(page, '/ops/missions');
    await expect(page.getByRole('heading', { name: 'Missioni', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Elenco missioni' })).toBeVisible();

    // 7. /ops/missions/new — planner
    await page.getByRole('link', { name: 'Nuova missione' }).click();
    await expect(page).toHaveURL(/\/ops\/missions\/new$/);
    await expect(page.getByRole('heading', { name: 'Nuova missione' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Percorso' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Dati missione' })).toBeVisible();
    await expect(page.getByText('Clicca sulla mappa per aggiungere un waypoint')).toBeVisible();
  });

  test('Risorse e Report & audit', async ({ page }) => {
    // 8. /ops/resources — Risorse
    await gotoOps(page, '/ops/resources');
    await expect(page.getByRole('heading', { name: 'Risorse' })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Aree' })).toBeVisible();
    await page.getByRole('tab', { name: 'Sensori' }).click();
    await expect(page.getByRole('heading', { name: 'Sensori sul campo' })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Utenti' })).toBeVisible();

    // 9. /ops/reports — Report & audit
    await opsNavLink(page, 'Report & audit').click();
    await expect(page).toHaveURL(/\/ops\/reports$/);
    await expect(page.getByRole('heading', { name: /Report\s*&\s*audit/ })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Registro audit' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Report incidenti' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Esportazioni' })).toBeVisible();
  });
});
