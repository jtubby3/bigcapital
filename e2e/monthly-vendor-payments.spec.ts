import { test, expect } from "@playwright/test";

test("resizing preserves a vendor draft, invoice PDF and remittance", async ({
  page,
}) => {
  const invoice = await page.context().newPage();
  await invoice.setContent("<h1>Test invoice INV-23</h1><p>Total $125.00</p>");
  const pdf = await invoice.pdf();
  await invoice.close();
  const supplier = "Resize test supplier";
  const settings = {
    delivery: false,
    cod: false,
    rate: 0,
    method: "check",
    frequency: "monthly",
  };
  let reads = 0;
  await page.route("**/api/monthly-vendor-payments/**", async (route) => {
    const request = route.request();
    if (request.method() === "PUT")
      return route.fulfill({
        json: { version: request.postDataJSON().version + 1 },
      });
    if (request.method() !== "GET") return route.abort();
    reads++;
    const month = new URL(request.url()).pathname.split("/").pop();
    const date = month + "-01";
    const draft = {
      ...settings,
      date,
      account: 0,
      reference: "",
      version: 0,
      rows: [
        {
          id: 23,
          kind: "bill",
          date,
          number: "INV-23",
          due: 12500,
          credit: 0,
          comment: "",
          selected: true,
          partial: false,
          warning: "",
        },
      ],
    };
    await route.fulfill({
      json: {
        currency: "USD",
        accounts: [],
        vendors: [
          {
            id: 1,
            name: supplier,
            company: "Test",
            active: true,
            supported: true,
            paid: false,
            settings,
            draft,
          },
        ],
      },
    });
  });
  await page.route("**/api/bills/23", (route) =>
    route.fulfill({
      json: {
        id: 23,
        attachments: [{ key: "original-23", origin_name: "INV-23.pdf" }],
      },
    }),
  );
  await page.route("**/api/attachments/original-23", (route) =>
    route.fulfill({ body: pdf, contentType: "application/pdf" }),
  );
  const resize = async (width: number) => {
    await page.setViewportSize({ width, height: 900 });
    await expect(page.locator(".mobile-dashboard__header")).toHaveCount(
      width <= 767 ? 1 : 0,
    );
  };
  await page.goto("/monthly-vendor-payments");
  await page.getByRole("button", { name: supplier }).click();
  const check = page.getByLabel("Check number");
  await check.fill("TEST-42");
  await resize(390);
  await expect(check).toHaveValue("TEST-42");
  const attachment = page.waitForResponse("**/api/attachments/original-23");
  await page.locator(".mp-root tbody tr").first().locator("td").nth(1).click();
  const frame = page.locator('iframe[title="INV-23.pdf"]');
  await expect(frame).toBeVisible();
  // Validate the delivered bytes without re-fetching a blob URL under CSP.
  expect((await (await attachment).body()).equals(pdf)).toBe(true);
  const url = await frame.getAttribute("src");
  expect(url).toMatch(/^blob:/);
  await resize(1440);
  await expect(frame).toHaveAttribute("src", url!);
  await expect(frame).toBeVisible();
  await page.getByRole("button", { name: "Close", exact: true }).last().click();
  await page.getByRole("button", { name: "Print remittance" }).click();
  for (const width of [767, 768]) {
    await resize(width);
    await expect(
      page.getByRole("dialog", { name: "Print preview" }),
    ).toContainText("TEST-42");
    await expect(page.getByText("DRAFT", { exact: true })).toBeVisible();
  }
  expect(reads).toBe(1);
});
