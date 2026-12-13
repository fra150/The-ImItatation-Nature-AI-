import { test, expect } from '@playwright/test';
import { CREDENTIALS, blockExternalRequests, login, opsNavLink } from './helpers.js';

test.describe('Autenticazione e gating ruoli', () => {
  test.beforeEach(async ({ page }) => {
    await blockExternalRequests(page);
  });

  test('rotta /ops protetta: senza sessione si torna al login', async ({ page }) => {
    await page.goto('/ops');
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByPlaceholder('Username')).toBeVisible();
  });

  test('admin: login, dashboard, console /ops e logout', async ({ page }) => {
    await login(page, CREDENTIALS.admin);

    // Atterraggio sulla dashboard pubblica (root).
    await expect(page).toHaveURL(/\/$/);
    const opsLink = page.getByRole('link', { name: /Centro operativo/ });
    await expect(opsLink).toBeVisible();

    // La sessione sopravvive alla navigazione: l'access token è in memoria e
    // il refresh token in cookie HttpOnly.
    await opsLink.click();
    await expect(page).toHaveURL(/\/ops$/);
    await expect(page.getByRole('heading', { name: 'Situazione operativa' })).toBeVisible();

    await page.getByRole('button', { name: 'Esci' }).click();
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByPlaceholder('Username')).toBeVisible();
  });

  test('credenziali errate: errore visibile e nessuna sessione', async ({ page }) => {
    await page.goto('/login');
    await page.getByPlaceholder('Username').fill(CREDENTIALS.admin.username);
    await page.getByPlaceholder('Password').fill('Password-sbagliata!');
    await page.getByRole('button', { name: 'Login', exact: true }).click();

    await expect(page.locator('.error')).toContainText(/Nome utente o password errati/i);
    await expect(page).toHaveURL(/\/login$/);

    // Nessun token (né access né refresh) finisce in localStorage.
    const stored = await page.evaluate(() => ({
      token: localStorage.getItem('token'),
      refreshToken: localStorage.getItem('refreshToken'),
    }));
    expect(stored.token).toBeNull();
    expect(stored.refreshToken).toBeNull();
  });

  test('viewer: console consultabile, mutazioni e audit bloccati', async ({ page }) => {
    await login(page, CREDENTIALS.viewer);

    await page.goto('/ops');
    await expect(page.getByRole('heading', { name: 'Situazione operativa' })).toBeVisible();
    await expect(page.locator('.ops-user')).toContainText('osservatore1');

    // Gating UI: il viewer non vede il pulsante di segnalazione incendio.
    await opsNavLink(page, 'Incidenti').click();
    await expect(page.getByRole('heading', { name: 'Incidenti' })).toBeVisible();
    await expect(page.getByRole('button', { name: /Segnala incendio/ })).toHaveCount(0);

    // Gating UI: il registro audit è riservato agli amministratori.
    await opsNavLink(page, 'Report & audit').click();
    await expect(page.getByRole('heading', { name: /Report\s*&\s*audit/ })).toBeVisible();
    await expect(page.getByText('Accesso riservato agli amministratori')).toBeVisible();

    // Gating UI: il planner è in sola lettura.
    await page.goto('/ops/missions/new');
    await expect(page.getByRole('heading', { name: 'Nuova missione' })).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: 'Sola lettura' })).toBeVisible();

    // Gating backend: una mutazione con un access token viewer deve rispondere
    // 403. Il token non è leggibile da localStorage (vive in memoria): lo
    // otteniamo da un login API esplicito, come farebbe un client.
    const status = await page.evaluate(async (creds) => {
      const loginRes = await fetch('http://127.0.0.1:3001/auth/login', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(creds),
      });
      const { token } = await loginRes.json();
      const response = await fetch('http://127.0.0.1:3001/api/incidents', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({}),
      });
      return response.status;
    }, CREDENTIALS.viewer);
    expect(status).toBe(403);
  });
});

test('un refresh con 503 conserva la sessione e consente un nuovo tentativo', async ({ page }) => {
  await blockExternalRequests(page);
  await login(page, CREDENTIALS.admin);
  await page.route('**/auth/refresh', route => route.fulfill({ status: 503, json: {} }), { times: 1 });
  const result = await page.evaluate(async () => {
    const client = await import('/src/api.js');
    const before = client.getAccessToken();
    const first = await client.restoreSession();
    const retained = Boolean(before) && before === client.getAccessToken() && !!localStorage.getItem('user');
    const second = await client.restoreSession();
    return { first, retained, recovered: Boolean(second?.token) };
  });
  expect(result).toEqual({ first: null, retained: true, recovered: true });
});
