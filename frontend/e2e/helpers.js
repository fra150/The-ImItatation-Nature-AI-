import { expect } from '@playwright/test';

export const CREDENTIALS = {
  admin: { username: 'francesco', password: 'Password123!' },
  viewer: { username: 'osservatore1', password: 'Password123!' },
};

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

// I test non devono dipendere da Internet: le tile OpenStreetMap (e qualunque
// altra richiesta esterna) vengono abortite, tutto il traffico locale passa.
export async function blockExternalRequests(page) {
  await page.route('**/*', (route) => {
    let hostname = '';
    try {
      hostname = new URL(route.request().url()).hostname;
    } catch {
      return route.abort();
    }
    if (LOCAL_HOSTS.has(hostname)) return route.continue();
    return route.abort();
  });
}

export async function login(page, { username, password }) {
  await page.goto('/login');
  await expect(page.getByRole('heading', { name: 'Fire Prevention' })).toBeVisible();

  await page.getByPlaceholder('Username').fill(username);
  await page.getByPlaceholder('Password').fill(password);
  await page.getByRole('button', { name: 'Login', exact: true }).click();

  // Login riuscito: la dashboard pubblica vive sulla root.
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('button', { name: 'Esci' })).toBeVisible();
}

export async function gotoOps(page, route = '/ops') {
  await page.goto(route);
  await expect(page.locator('.ops-sidebar')).toBeVisible();
  await expect(page.locator('h1.ops-title')).toBeVisible();
}

export function opsNavLink(page, name) {
  return page.locator('.ops-nav').getByRole('link', { name, exact: true });
}

// Legge l'href di un link reale (id/percorsi derivati dai dati seedati, non
// hardcodati) e verifica che non sia vuoto.
export async function hrefOf(locator) {
  const href = await locator.getAttribute('href');
  expect(href, 'href del link').toBeTruthy();
  return href;
}
