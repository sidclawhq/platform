import { test as base, expect } from '@playwright/test';
import { selectors } from '../helpers/selectors';
import { withWorkspaceRole } from '../helpers/api';

const test = base.extend({
  page: async ({ page }, use) => withWorkspaceRole(page, 'viewer', use),
});

test.describe('RBAC - viewer', () => {
  test.use({ storageState: 'tests/browser/.auth/admin.json' });

  test('viewer cannot see create agent button', async ({ page }) => {
    await page.goto('/dashboard/agents');
    await expect(page.locator(selectors.agents.row).first()).toBeVisible();
    await expect(page.locator(selectors.agents.createButton)).toHaveCount(0);
  });

  test('viewer cannot see create policy button', async ({ page }) => {
    await page.goto('/dashboard/policies');
    await expect(page.locator(selectors.policies.card).first()).toBeVisible();
    await expect(page.locator(selectors.policies.createButton)).toHaveCount(0);
  });

  test('viewer cannot see approve/deny buttons on approval detail', async ({ page }) => {
    await page.goto('/dashboard/approvals');
    const cards = page.locator(selectors.approvals.queueCard);
    await expect(cards.first()).toBeVisible();
    await cards.first().click();
    await expect(page.locator(selectors.approvals.detailPanel)).toBeVisible();
    await expect(page.getByText(/permission to approve or deny requests/)).toBeVisible();
    await expect(page.locator(selectors.approvals.approveButton)).toHaveCount(0);
    await expect(page.locator(selectors.approvals.denyButton)).toHaveCount(0);
  });

  test('viewer cannot access settings page', async ({ page }) => {
    await page.goto('/dashboard/settings');
    await expect(page.getByText('Admin Access Required', { exact: true })).toBeVisible();
  });
});
