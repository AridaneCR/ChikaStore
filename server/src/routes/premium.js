const express = require('express');
const Order = require('../models/Order');
const User = require('../models/User');
const { requireAuth } = require('../middleware/auth');
const { createOrder } = require('../services/orderService');
const premium = require('../services/premium');
const { HttpError } = require('../utils/money');

const router = express.Router();
router.use(requireAuth);

async function pendingOrder(userId) {
  const id = await premium.premiumProductId();
  if (!id) return null;
  return Order.findOne({ user: userId, status: 'sin_pagar', 'items.product': id }, { code: 1, orderNumber: 1, total: 1, createdAt: 1 }).lean();
}

// Estado del premium del cliente y precio
router.get('/', async (req, res) => {
  const u = req.user;
  res.json({
    priceEurCents: premium.PRICE_CENTS(),
    months: premium.MONTHS,
    active: u.isPremium(),
    until: u.isPremium() ? u.premiumUntil || null : null,
    pendingOrder: await pendingOrder(u._id),
  });
});

// Comprar (o renovar) 1 mes de premium. Con saldo en € suficiente se paga y se activa al
// momento; si no, queda un pedido pendiente que se paga en la tienda.
router.post('/buy', async (req, res) => {
  const u = req.user;
  if (u.isPremium() && !u.premiumUntil) throw new HttpError(400, 'Tu premium no caduca: no hace falta renovarlo');
  const pending = await pendingOrder(u._id);
  if (pending) throw new HttpError(409, `Ya tienes un pedido de premium pendiente de pago (${pending.code}). Págalo en la tienda.`);

  const product = await premium.getPremiumProduct();
  const order = await createOrder(u._id, [{ productId: String(product._id), quantity: 1 }], 'EUR', { premium: u.isPremium(), subscription: true });
  const fresh = await User.findById(u._id);
  res.status(201).json({ order, user: fresh.toPublic() });
});

module.exports = router;
