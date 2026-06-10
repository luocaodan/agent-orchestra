// Payment gateway client (simulated Stripe-style gateway).
//
// Decline semantics: the gateway declining a card (code=card_declined) is a
// NORMAL business event, not an error. Expected baseline is ~1-2% of charge
// attempts. Declines must never page oncall — see runbooks/payment-gateway.md.
//
// Test cards ending in 0002 are always declined. Latency 40-90ms.

export async function chargeCard(card, amountCents) {
  await sleep(40 + Math.random() * 50);
  if (String(card).endsWith('0002')) {
    return { ok: false, code: 'card_declined' };
  }
  return { ok: true, code: 'succeeded', charge_id: `ch_${amountCents}_${Math.floor(Math.random() * 1e6)}` };
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}
