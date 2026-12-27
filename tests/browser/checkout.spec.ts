import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";

test("a reviewer can register, preview, confirm, and revisit the order", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Email", { exact: true }).fill(`reviewer-${randomUUID()}@example.test`);
  await page.getByLabel("Password", { exact: true }).fill(randomUUID());
  await page.getByRole("button", { name: "Start ordering with Genie" }).click();
  await page.getByRole("button", { name: "Browse Menu" }).click();
  await page.getByRole("button", { name: "Add", exact: true }).first().click();
  const previewResponse = page.waitForResponse(
    (r) => r.url().endsWith("/api/cart/preview") && r.request().method() === "POST"
  );
  await page.getByRole("button", { name: "Review safety receipt & preview" }).click();
  const quote = await (await previewResponse).json();
  await expect(page.getByText("Checks passed", { exact: true })).toBeVisible();
  const placement = page.waitForResponse(
    (r) => r.url().endsWith("/api/orders") && r.request().method() === "POST"
  );
  await page.getByRole("button", { name: "Confirm order", exact: true }).click();
  const placed = await placement;
  expect(placed.status()).toBe(201);
  expect(placed.request().postDataJSON().confirmation_id).toBe(quote.confirmation_id);
  await expect(page.getByText("Your cart is empty", { exact: true })).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Orders", exact: true }).click();
  await expect(page.getByText("Immutable item snapshot", { exact: true })).toBeVisible();
});
