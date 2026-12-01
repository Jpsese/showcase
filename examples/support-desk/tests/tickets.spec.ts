import { test, expect } from '@playwright/test';

test.describe('tickets', () => {
  test('should create a support ticket', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'New ticket' }).click();

    const dialog = page.getByRole('dialog', { name: 'Create ticket' });
    await dialog.getByLabel('Customer name').fill('Ada Lovelace');
    await dialog.getByLabel('Email').fill('ada@example.com');
    await dialog.getByLabel('Subject').fill('Cannot export invoices to PDF');
    await dialog.getByLabel('Priority').selectOption('High');
    await dialog.getByLabel('Description').fill('Export button spins forever since this morning.');
    await dialog.getByRole('button', { name: 'Create ticket' }).click();

    await expect(page.getByRole('status')).toContainText('Ticket created');
    const row = page.getByRole('row', { name: /Cannot export invoices to PDF/ });
    await expect(row).toBeVisible();
    await expect(row).toContainText('High');
  });

  test('should filter tickets by priority', async ({ page }) => {
    await page.goto('/');
    await page.getByLabel('Filter by priority').selectOption('Urgent');
    await expect(page.getByRole('row')).toHaveCount(2);
  });
});
