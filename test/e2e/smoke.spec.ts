import { expect, test } from '@playwright/test';

test('the app shell loads and reaches the server', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.goto('/');
  await expect(page).toHaveTitle('HakDoc');
  const health = await page.evaluate(async () => (await fetch('/api/health')).json());
  expect(health.ok).toBe(true);
  expect(errors).toEqual([]);
});
