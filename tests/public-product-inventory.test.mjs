import test from "node:test";
import assert from "node:assert/strict";
import { productView } from "../netlify/functions/products.mjs";

const row = {
  id: "product-1",
  item_number: "1001",
  name: "قماش تجريبي",
  category: "رجالي",
  price: 4500,
  stock_qty: 12,
  reserved_qty: 3,
  low_stock_threshold: 5,
  purchase_price: 2800,
  status: "available",
  image_main_url: "https://ik.imagekit.io/example/main.webp",
  image_secondary_url: "https://ik.imagekit.io/example/second.webp",
};

test("public product payload exposes availability but no inventory quantities or costs", () => {
  const product = productView(row, false, false);
  assert.equal(product.status, "available");
  for (const field of ["stockQty", "availableQty", "reservedQty", "lowStockThreshold", "purchasePrice"]) {
    assert.equal(Object.hasOwn(product, field), false, `public payload must not include ${field}`);
  }
});

test("owner product payload retains inventory quantities and private cost only with finance permission", () => {
  const owner = productView(row, true, false);
  assert.equal(owner.stockQty, 12);
  assert.equal(owner.availableQty, 9);
  assert.equal(owner.reservedQty, 3);
  assert.equal(owner.lowStockThreshold, 5);
  assert.equal(Object.hasOwn(owner, "purchasePrice"), false);

  const financeOwner = productView(row, true, true);
  assert.equal(financeOwner.purchasePrice, 2800);
});

test("public availability is represented by status and not quantity", () => {
  const unavailable = productView({ ...row, stock_qty: 0 }, false, false);
  assert.equal(unavailable.status, "unavailable");
  assert.equal(Object.hasOwn(unavailable, "stockQty"), false);
});
