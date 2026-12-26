import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";

test("a reviewer can register, preview, confirm, and revisit the order", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Email", { exact: true }).fill(`reviewer-${randomUUID()}@example.test`);
  await page.getByLabel("Password", { exact: true }).fill(randomUUID());
  await page.getByRole("button", { name: "Start ordering with Genie" }).click();
  await page.getByRole("button", { name: "Browse Menu" }).click();
  await page.getByRole("button", { name: "Add", exact: true }).first().click();
  await page.getByRole("button", { name: "Review safety receipt & preview" }).click();
  await expect(page.getByText("Checks passed", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Confirm order", exact: true }).click();
  await expect(page.getByText("Your cart is empty", { exact: true })).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Orders", exact: true }).click();
  await expect(page.getByText("Immutable item snapshot", { exact: true })).toBeVisible();
});
