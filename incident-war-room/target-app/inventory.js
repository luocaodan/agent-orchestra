// Inventory service client — reserves stock for an order.

export async function reserveStock(items) {
  await sleep(15 + Math.random() * 15);
  return { reserved: items.length };
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}
