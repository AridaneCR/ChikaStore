// Suscripción premium: se compra como un pedido normal de 15 € (1 mes) que se paga con
// el saldo en € o en la tienda. Al quedar PAGADO se activa (o se alarga) el premium.
const Product = require('../models/Product');
const User = require('../models/User');
const Order = require('../models/Order');

const PRICE_CENTS = () => Number(process.env.PREMIUM_PRICE_CENTS) || 1500;
const MONTHS = 1;
const COUPON_CENTS = () => Number(process.env.PREMIUM_COUPON_CENTS) || 600;
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function randomCode() {
  let s = '';
  for (let i = 0; i < 8; i += 1) s += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)];
  return `PREM-${s.slice(0, 4)}-${s.slice(4)}`;
}

/** Da al usuario un cupón nuevo (sustituye al anterior). No guarda: hay que hacer user.save() */
async function issueCoupon(user) {
  let code = randomCode();
  // eslint-disable-next-line no-await-in-loop
  for (let i = 0; i < 5 && (await User.exists({ 'coupon.code': code })); i += 1) code = randomCode();
  user.coupon = { code, valueCents: COUPON_CENTS(), issuedAt: new Date(), expiresAt: user.premiumUntil || null, usedAt: null, order: null };
  return user.coupon;
}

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
  const prevCoupon = user.coupon ? (user.coupon.toObject ? user.coupon.toObject() : { ...user.coupon }) : null;
  const grant = { prevPremium: Boolean(user.premium), prevUntil: user.premiumUntil || null, until, prevCoupon };
  user.premium = true;
  user.premiumUntil = until;
  // Cada compra o renovación trae un cupón nuevo (el anterior deja de valer)
  await issueCoupon(user);
  grant.coupon = user.coupon.code;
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
      // Vuelve el cupón que tenía antes (el de este pago se anula)
      if (user.coupon && user.coupon.code === grant.coupon) user.coupon = grant.prevCoupon || null;
    } else if (user.premiumUntil) {
      user.premiumUntil = addMonths(user.premiumUntil, -MONTHS); // se renovó después: se resta solo este mes
    }
    await user.save();
  }
  await Order.updateOne({ _id: order._id }, { $set: { premiumGrant: null } });
}

module.exports = { PRICE_CENTS, COUPON_CENTS, issueCoupon, MONTHS, addMonths, getPremiumProduct, premiumProductId, onPaid, onUnpaid };
