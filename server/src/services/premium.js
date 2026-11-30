// Suscripción premium: se compra como un pedido normal de 15 € (1 mes) que se paga con
// el saldo en € o en la tienda. Al quedar PAGADO se activa (o se alarga) el premium.
const Product = require('../models/Product');
const User = require('../models/User');
const Order = require('../models/Order');

const PRICE_CENTS = () => Number(process.env.PREMIUM_PRICE_CENTS) || 1500;
const MONTHS = 1;

/** Suma meses sin saltar de mes (31 ene + 1 mes = 28/29 feb) */
function addMonths(date, months) {
  const d = new Date(date);
  const day = d.getDate();
  d.setMonth(d.getMonth() + months);
  if (d.getDate() < day) d.setDate(0);
  return d;
}

/** Producto interno «Suscripción Premium»: no sale en la tienda; se crea solo la primera vez */
async function getPremiumProduct() {
  return Product.findOneAndUpdate(
    { kind: 'premium' },
    {
      $set: { priceEurCents: PRICE_CENTS(), active: true, coinsEnabled: false, stock: null },
      $setOnInsert: { name: `Suscripción Premium · ${MONTHS} mes`, kind: 'premium', category: 'Otros', priceCoins: 0 },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );
}

async function premiumProductId() {
  const p = await Product.findOne({ kind: 'premium' }, { _id: 1 }).lean();
  return p ? String(p._id) : null;
}

async function isPremiumOrder(order) {
  const id = await premiumProductId();
  return Boolean(id) && order.items.some((i) => String(i.product) === id);
}

/** El pedido acaba de quedar pagado: activa o alarga el premium un mes */
async function onPaid(order) {
  if (!(await isPremiumOrder(order))) return;
  const user = await User.findById(order.user);
  if (!user) return;
  const now = new Date();
  const active = user.isPremium();
  if (active && !user.premiumUntil) return; // premium sin caducidad: no hay nada que alargar
  const base = active ? user.premiumUntil : now;
  const until = addMonths(base, MONTHS);
  const grant = { prevPremium: Boolean(user.premium), prevUntil: user.premiumUntil || null, until };
  user.premium = true;
  user.premiumUntil = until;
  await user.save();
  await Order.updateOne({ _id: order._id }, { $set: { premiumGrant: grant } });
}

/** El pedido deja de estar pagado (cancelado o pago desmarcado): se quita el mes */
async function onUnpaid(order) {
  const grant = order.premiumGrant;
  if (!grant || !grant.until) return;
  const user = await User.findById(order.user);
  if (user) {
    if (user.premiumUntil && new Date(user.premiumUntil).getTime() === new Date(grant.until).getTime()) {
      user.premium = grant.prevPremium;
      user.premiumUntil = grant.prevUntil;
    } else if (user.premiumUntil) {
      user.premiumUntil = addMonths(user.premiumUntil, -MONTHS); // se renovó después: se resta solo este mes
    }
    await user.save();
  }
  await Order.updateOne({ _id: order._id }, { $set: { premiumGrant: null } });
}

module.exports = { PRICE_CENTS, MONTHS, addMonths, getPremiumProduct, premiumProductId, onPaid, onUnpaid };
