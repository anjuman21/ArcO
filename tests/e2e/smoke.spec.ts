import { expect, test } from "@playwright/test";

/**
 * Smoke: one user message → one reply from every enabled participant, in one shared thread.
 * Without provider keys every participant is in demo mode, so each reply must be labelled Simulated.
 */
test("a message gets one simulated reply from each enabled participant", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));

  await page.goto("/workspace");
  const newRoom = page.getByRole("button", { name: "New room" });
  if (!(await newRoom.isVisible())) await page.getByRole("button", { name: /menu|navigation/i }).first().click();
  await page.getByRole("button", { name: "New room" }).click();
  await page.waitForURL(/\/workspace\/[0-9a-f-]{36}/);

  const box = page.getByPlaceholder(/^Message \d+ participants?…$/);
  await expect(box).toBeVisible();
  const enabled = Number((await box.getAttribute("placeholder"))!.match(/\d+/)![0]);
  expect(enabled).toBeGreaterThan(0);

  await box.fill("E2E smoke: give me one sentence each.");
  await page.getByRole("button", { name: "Send to all selected participants" }).click();

  const round = page.getByRole("region", { name: "Discussion round" }).last();
  await expect(round.getByText("E2E smoke: give me one sentence each.")).toBeVisible();
  await expect(round.getByText("Simulated", { exact: true })).toHaveCount(enabled, { timeout: 30_000 });
  expect(errors).toEqual([]);
});
