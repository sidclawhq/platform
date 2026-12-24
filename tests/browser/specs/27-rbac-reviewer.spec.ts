import { test as base, expect } from '@playwright/test';
import { selectors } from '../helpers/selectors';
import { withWorkspaceRole } from '../helpers/api';

const test = base.extend({
  page: async ({ page }, use) => withWorkspaceRole(page, 'reviewer', use),
});

test.describe('RBAC - reviewer', () => {
  test.use({ storageState: 'tests/browser/.auth/admin.json' });

  test('reviewer has approve/deny buttons visible on approval detail', async ({ page }) => {
    await page.goto('/dashboard/approvals');
    const cards = page.locator(selectors.approvals.queueCard);
    await expect(cards.first()).toBeVisible();
    await cards.first().click();
    await expect(page.locator(selectors.approvals.detailPanel)).toBeVisible();
    await expect(page.locator(selectors.approvals.approveButton)).toBeVisible();
    await expect(page.locator(selectors.approvals.denyButton)).toBeVisible();
  });

  test('reviewer cannot see create agent button visible', async ({ page }) => {
    await page.goto('/dashboard/agents');
    await expect(page.locator(selectors.agents.row).first()).toBeVisible();
    await expect(page.locator(selectors.agents.createButton)).toHaveCount(0);
  });

  test('reviewer cannot see lifecycle controls visible on agent detail', async ({ page }) => {
    await page.goto('/dashboard/agents');
    const rows = page.locator(selectors.agents.row);
    await expect(rows.first()).toBeVisible();
    await rows.first().click();
    await page.waitForURL(/agents\/.+/);
    await expect(page.locator(selectors.agents.lifecycleBadge).first()).toBeVisible();
    const controls = [selectors.agents.suspendButton, selectors.agents.revokeButton, selectors.agents.reactivateButton];
    await expect(page.locator(controls.join(', '))).toHaveCount(0);
  });
});
