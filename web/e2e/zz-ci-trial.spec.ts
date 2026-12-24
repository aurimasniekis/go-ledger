import { expect, test } from '@playwright/test'

test('deliberate failure: CI trial, never merge', async ({ page }) => {
  await page.goto('/')
  expect(1).toBe(2)
})
