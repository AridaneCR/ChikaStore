const mongoose = require('mongoose');
const Order = require('../models/Order');
const Product = require('../models/Product');
const User = require('../models/User');
const Counter = require('../models/Counter');
const Movement = require('../models/Movement');
const TicketHolder = require('../models/TicketHolder');
const premium = require('./premium');
const Notification = require('../models/Notification');
const { generateOrderCode } = require('./orderCode');
const { coinsEarnedForCents, HttpError } = require('../utils/money');

const MAX_QTY_PER_ITEM = 99;

/* ---------- helpers de stock y saldo (operaciones atómicas) ---------- */

async function reserveStock(lines) {
  const done = [];
  for (const line of lines) {
    if (line.product.stock === null || line.product.stock === undefined) continue;
    // eslint-disable-next-line no-await-in-loop
    const ok = await Product.findOneAndUpdate(
      { _id: line.product._id, stock: { $gte: line.quantity } },
      { $inc: { stock: -line.quantity } }
    );
    if (!ok) {
      await releaseStock(done);
      throw new HttpError(409, `No hay stock suficiente de "${line.product.name}"`);
    }
    done.push({ productId: line.product._id, quantity: line.quantity });
  }
  return done;
}

async function releaseStock(reserved) {
  for (const r of reserved) {
    // eslint-disable-next-line no-await-in-loop
    await Product.updateOne({ _id: r.productId, stock: { $ne: null } }, { $inc: { stock: r.quantity } });
  }
}

async function chargeBalance(userId, field, amount) {
  if (amount === 0) return true;
  const res = await User.updateOne(
    { _id: userId, [field]: { $gte: amount } },
    { $inc: { [field]: -amount } }
  );
  return res.modifiedCount === 1;
}

async function credit(userId, field, amount) {
  if (amount) await User.updateOne({ _id: userId }, { $inc: { [field]: amount } });
}

/** Resta coins sin bajar de 0 (por si el usuario ya se gastó la recompensa). Devuelve lo restado. */
async function debitCoinsUpTo(userId, amount) {
  if (!amount) return 0;
  const user = await User.findById(userId, { balanceCoins: 1 });
  const take = Math.min(amount, user ? user.balanceCoins : 0);
  if (take > 0) await User.updateOne({ _id: userId }, { $inc: { balanceCoins: -take } });
  return take;
}

/* ---------------------------- creación ---------------------------- */

async function buildLines(rawItems, currency, { premium: isPremium = false, subscription = false } = {}) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw new HttpError(400, 'El carrito está vacío');
  }
  // Agrupa productos repetidos
  const qtyById = new Map();
  for (const it of rawItems) {
    const id = String(it.productId || '');
    const q = Number(it.quantity);
    if (!mongoose.isValidObjectId(id) || !Number.isInteger(q) || q < 1) {
      throw new HttpError(400, 'Producto o cantidad no válidos');
    }
    qtyById.set(id, (qtyById.get(id) || 0) + q);
  }

  const products = await Product.find({ _id: { $in: [...qtyById.keys()] }, active: true });
  if (products.length !== qtyById.size) {
    throw new HttpError(400, 'Algún producto ya no está disponible');
  }

  return products.map((product) => {
    const quantity = qtyById.get(String(product._id));
    if (quantity > MAX_QTY_PER_ITEM) throw new HttpError(400, `Máximo ${MAX_QTY_PER_ITEM} unidades por producto`);
    if (currency === 'COINS' && product.coinsEnabled === false) {
      throw new HttpError(400, `"${product.name}" no se puede pagar con CHIKACOINS. Quítalo del carrito o paga en euros.`);
    }
    if (product.kind === 'premium' && !subscription) {
      throw new HttpError(400, 'La suscripción premium se compra desde la Zona Premium');
    }
    if (product.premiumOnly && !isPremium) {
      throw new HttpError(403, `"${product.name}" es exclusivo para clientes premium`);
    }
    if (product.kind === 'entrada') {
      if (quantity > 1) throw new HttpError(400, `Solo se puede comprar una entrada por persona para "${product.name}"`);
      const end = product.event?.endsAt || product.event?.startsAt;
      if (end && new Date(end) < new Date()) throw new HttpError(400, `El evento "${product.name}" ya ha pasado`);
    }
    const unitPrice = currency === 'COINS' ? product.priceCoins : product.priceEurCents;
    return { product, quantity, unitPrice };
  });
}

async function insertOrderWithUniqueIds(data) {
  // Reintenta si dos pedidos simultáneos chocan en el código (índice único)
  for (let attempt = 0; attempt < 8; attempt += 1) {
    // eslint-disable-next-line no-await-in-loop
    const [orderNumber, code] = await Promise.all([Counter.next('orderNumber'), generateOrderCode()]);
    try {
      // eslint-disable-next-line no-await-in-loop
      return await Order.create({ ...data, orderNumber, code });
    } catch (err) {
      if (err && err.code === 11000) continue;
      throw err;
    }
  }
  throw new HttpError(503, 'No se pudo generar un número de pedido, inténtalo de nuevo');
}

/**
 * Crea un pedido.
 * - COINS: se cobra del saldo de chikacoins y queda PAGADO (si no llega el saldo → error).
 * - EUR:   si el saldo en € cubre el total se cobra y queda PAGADO (+ chikacoins de recompensa);
 *          si no, queda SIN PAGAR y se paga en la tienda física.
 */
async function createOrder(userId, rawItems, currency, { premium: isPremium = false, subscription = false, useCoupon = false } = {}) {
  if (!['EUR', 'COINS'].includes(currency)) throw new HttpError(400, 'Moneda no válida');

  const lines = await buildLines(rawItems, currency, { premium: isPremium, subscription });
  const subtotal = lines.reduce((sum, l) => sum + l.unitPrice * l.quantity, 0);

  // Cupón premium: descuenta hasta su valor (6 €) en la entrada más cara del carrito
  let discount = null;
  if (useCoupon) discount = await claimCoupon(userId, lines, currency);
  const total = subtotal - (discount ? discount.amount : 0);

  let tickets = [];
  try {
    tickets = await claimTickets(userId, lines);
  } catch (err) {
    if (discount) await releaseCoupon(userId, discount.couponCode);
    throw err;
  }
  let reserved = [];
  try {
    reserved = await reserveStock(lines);
  } catch (err) {
    if (tickets.length) await TicketHolder.deleteMany({ _id: { $in: tickets } });
    if (discount) await releaseCoupon(userId, discount.couponCode);
    throw err;
  }
  let charged = null; // { field, amount }

  try {
    let status = 'sin_pagar';
    let paidWith = null;

    if (currency === 'COINS') {
      if (!(await chargeBalance(userId, 'balanceCoins', total))) {
        throw new HttpError(402, 'No tienes suficientes CHIKACOINS');
      }
      charged = { field: 'balanceCoins', amount: total };
      status = 'pagado';
      paidWith = 'coins';
    } else if (await chargeBalance(userId, 'balanceEurCents', total)) {
      charged = { field: 'balanceEurCents', amount: total };
      status = 'pagado';
      paidWith = 'saldo_eur';
    }

    const coinsEarned = currency === 'EUR' && status === 'pagado' ? coinsEarnedForCents(total) : 0;

    const order = await insertOrderWithUniqueIds({
      user: userId,
      items: lines.map((l) => ({
        product: l.product._id,
        name: l.product.name,
        imageUrl: l.product.imageUrl,
        quantity: l.quantity,
        unitPrice: l.unitPrice,
      })),
      currency,
      total,
      status,
      paidWith,
      paidAt: status === 'pagado' ? new Date() : null,
      coinsEarned,
      discount,
    });
    if (discount) await User.updateOne({ _id: userId, 'coupon.code': discount.couponCode }, { $set: { 'coupon.order': order._id } });

    const movements = [];
    if (charged) {
      movements.push({ user: userId, currency, amount: -total, type: 'compra', order: order._id });
    }
    if (coinsEarned) {
      await credit(userId, 'balanceCoins', coinsEarned);
      movements.push({ user: userId, currency: 'COINS', amount: coinsEarned, type: 'recompensa', order: order._id });
    }
    if (movements.length) await Movement.insertMany(movements);
    if (tickets.length) await TicketHolder.updateMany({ _id: { $in: tickets } }, { order: order._id });
    if (status === 'pagado') await premium.onPaid(order);
    await notifyPremiumOrder(userId, order, lines);

    return order;
  } catch (err) {
    if (charged) await credit(userId, charged.field, charged.amount);
    await releaseStock(reserved);
    if (tickets.length) await TicketHolder.deleteMany({ _id: { $in: tickets } });
    if (discount) await releaseCoupon(userId, discount.couponCode);
    throw err;
  }
}

/* ----------------------------- entradas ----------------------------- */

// Reserva la plaza de cada entrada del carrito para este usuario (una por evento).
async function claimTickets(userId, lines) {
  const claimed = [];
  for (const l of lines) {
    if (l.product.kind !== 'entrada') continue;
    try {
      // eslint-disable-next-line no-await-in-loop
      const h = await TicketHolder.create({ event: l.product._id, user: userId });
      claimed.push(h._id);
    } catch (err) {
      // eslint-disable-next-line no-await-in-loop
      if (claimed.length) await TicketHolder.deleteMany({ _id: { $in: claimed } });
      if (err && err.code === 11000) throw new HttpError(409, `Ya tienes una entrada para "${l.product.name}"`);
      throw err;
    }
  }
  return claimed;
}

/* --------------------------- avisos admin --------------------------- */

// Un cliente premium ha reservado productos exclusivos premium → aviso para el admin
async function notifyPremiumOrder(userId, order, lines) {
  const exclusive = lines.filter((l) => l.product.premiumOnly);
  if (!exclusive.length) return;
  try {
    const user = await User.findById(userId, { fullName: 1 }).lean();
    const what = exclusive.map((l) => `${l.quantity > 1 ? `${l.quantity}× ` : ''}${l.product.name}`).join(', ');
    await Notification.create({
      type: 'premium_order',
      title: `★ ${user?.fullName || 'Un cliente premium'} ha reservado ${exclusive.length === 1 ? 'un producto premium' : `${exclusive.length} productos premium`}`,
      body: `${what} · pedido ${order.code}${order.status === 'pagado' ? ' (pagado)' : ' (pendiente de pago)'}`,
      user: userId,
      order: order._id,
      orderCode: order.code,
    });
  } catch (err) {
    console.error('No se pudo crear el aviso:', err.message); // el pedido sigue adelante
  }
}

/* -------------------------- cupón premium -------------------------- */

// Marca el cupón como usado (de forma atómica) y calcula el descuento
async function claimCoupon(userId, lines, currency) {
  const user = await User.findById(userId);
  if (!user || !user.couponAvailable()) throw new HttpError(400, 'No tienes ningún cupón premium disponible');
  const ticketLines = lines.filter((l) => l.product.kind === 'entrada' && l.unitPrice > 0);
  if (!ticketLines.length) throw new HttpError(400, 'El cupón premium solo sirve para entradas de eventos');
  const best = ticketLines.reduce((a, b) => (b.unitPrice > a.unitPrice ? b : a));
  // 1 € = 100 CC: el valor del cupón en céntimos es el mismo número en CHIKACOINS
  const amount = Math.min(user.coupon.valueCents, best.unitPrice);
  const code = user.coupon.code;
  const res = await User.updateOne({ _id: userId, 'coupon.code': code, 'coupon.usedAt': null }, { $set: { 'coupon.usedAt': new Date() } });
  if (res.modifiedCount !== 1) throw new HttpError(409, 'El cupón ya se ha usado');
  return { amount, couponCode: code, label: `Cupón premium · ${best.product.name}`, currency };
}

// Devuelve el cupón (si sigue siendo el actual del usuario)
async function releaseCoupon(userId, code) {
  if (!code) return;
  await User.updateOne({ _id: userId, 'coupon.code': code }, { $set: { 'coupon.usedAt': null, 'coupon.order': null } });
}

/* ------------------------- gestión (admin) ------------------------- */

const ALLOWED = {
  sin_pagar: ['pagado', 'cancelado'],
  pagado: ['entregado', 'cancelado', 'sin_pagar'],
  entregado: ['pagado'],
  cancelado: [],
};

async function changeStatus(orderId, newStatus, adminId) {
  const order = await Order.findById(orderId);
  if (!order) throw new HttpError(404, 'Pedido no encontrado');
  if (order.status === newStatus) return order;
  if (!(ALLOWED[order.status] || []).includes(newStatus)) {
    throw new HttpError(400, `No se puede pasar de "${order.status}" a "${newStatus}"`);
  }

  const userId = order.user;
  const movements = [];

  if (order.status === 'sin_pagar' && newStatus === 'pagado') {
    // Pagado en la tienda física
    order.paidWith = 'tienda';
    order.paidAt = new Date();
    if (order.currency === 'EUR') {
      order.coinsEarned = coinsEarnedForCents(order.total);
      await credit(userId, 'balanceCoins', order.coinsEarned);
      movements.push({ user: userId, currency: 'COINS', amount: order.coinsEarned, type: 'recompensa', order: order._id, by: adminId });
    }
  }

  if (order.status === 'pagado' && newStatus === 'sin_pagar') {
    if (order.paidWith !== 'tienda') {
      throw new HttpError(400, 'Solo se puede desmarcar un pago hecho en la tienda');
    }
    const taken = await debitCoinsUpTo(userId, order.coinsEarned);
    if (taken) movements.push({ user: userId, currency: 'COINS', amount: -taken, type: 'ajuste', order: order._id, by: adminId, note: 'Pago desmarcado' });
    order.coinsEarned = 0;
    order.paidWith = null;
    order.paidAt = null;
  }

  if (newStatus === 'cancelado') {
    await releaseStock(order.items.map((i) => ({ productId: i.product, quantity: i.quantity })));
    // Al cancelar, el cliente puede volver a comprar la entrada y recupera su cupón
    await TicketHolder.deleteMany({ order: order._id });
    if (order.discount?.couponCode) await releaseCoupon(userId, order.discount.couponCode);
    if (order.status === 'pagado') {
      // Devolución: lo pagado vuelve al saldo (coins → coins; € de saldo o tienda → saldo en €)
      const field = order.currency === 'COINS' ? 'balanceCoins' : 'balanceEurCents';
      await credit(userId, field, order.total);
      movements.push({ user: userId, currency: order.currency, amount: order.total, type: 'devolucion', order: order._id, by: adminId });
      const taken = await debitCoinsUpTo(userId, order.coinsEarned);
      if (taken) movements.push({ user: userId, currency: 'COINS', amount: -taken, type: 'ajuste', order: order._id, by: adminId, note: 'Recompensa retirada por cancelación' });
    }
  }

  const wasPaid = order.status === 'pagado' || order.status === 'entregado';
  order.status = newStatus;
  await order.save();
  if (movements.length) await Movement.insertMany(movements);
  // Suscripción premium: se activa al pagarla y se quita si se cancela o se desmarca el pago
  if (newStatus === 'pagado' && !wasPaid) await premium.onPaid(order);
  if (wasPaid && (newStatus === 'cancelado' || newStatus === 'sin_pagar')) await premium.onUnpaid(order);
  return order;
}

/** Modifica las cantidades de un pedido SIN PAGAR (cantidad 0 = quitar el producto). */
async function updateItems(orderId, newItems) {
  const order = await Order.findById(orderId);
  if (!order) throw new HttpError(404, 'Pedido no encontrado');
  if (order.status !== 'sin_pagar') {
    throw new HttpError(400, 'Solo se pueden modificar los productos de pedidos sin pagar');
  }

  const wanted = new Map();
  for (const it of newItems || []) {
    const q = Number(it.quantity);
    if (!Number.isInteger(q) || q < 0 || q > MAX_QTY_PER_ITEM) throw new HttpError(400, 'Cantidad no válida');
    wanted.set(String(it.productId), q);
  }
  // Entradas de este pedido: máximo 1; si se quitan, el cliente puede volver a comprarla
  const ticketIds = new Set((await TicketHolder.find({ order: order._id }, { event: 1 }).lean()).map((h) => String(h.event)));
  for (const [id, q] of wanted) {
    if (ticketIds.has(id) && q > 1) throw new HttpError(400, 'Solo se puede tener una entrada por persona');
  }

  const reserved = [];
  const released = [];
  try {
    for (const item of order.items) {
      const key = String(item.product);
      if (!wanted.has(key)) continue;
      const diff = wanted.get(key) - item.quantity;
      if (diff > 0) {
        // eslint-disable-next-line no-await-in-loop
        const res = await Product.updateOne(
          { _id: item.product, stock: { $gte: diff } },
          { $inc: { stock: -diff } }
        );
        if (res.modifiedCount === 1) {
          reserved.push({ productId: item.product, quantity: diff });
        } else {
          // eslint-disable-next-line no-await-in-loop
          const p = await Product.findById(item.product, { stock: 1 });
          const unlimited = p && (p.stock === null || p.stock === undefined);
          if (!unlimited) throw new HttpError(409, `No hay stock suficiente de "${item.name}"`);
        }
      } else if (diff < 0) {
        released.push({ productId: item.product, quantity: -diff });
      }
    }
  } catch (err) {
    await releaseStock(reserved);
    throw err;
  }

  const items = order.items
    .map((i) => {
      const key = String(i.product);
      return wanted.has(key) ? { ...i.toObject(), quantity: wanted.get(key) } : i.toObject();
    })
    .filter((i) => i.quantity > 0);

  if (items.length === 0) {
    await releaseStock(reserved);
    throw new HttpError(400, 'El pedido no puede quedarse vacío; cancélalo en su lugar');
  }

  await releaseStock(released);
  const removedTickets = [...ticketIds].filter((id) => wanted.get(id) === 0);
  if (removedTickets.length) await TicketHolder.deleteMany({ order: order._id, event: { $in: removedTickets } });
  order.items = items;
  const subtotal = items.reduce((s, i) => s + i.unitPrice * i.quantity, 0);
  // Si ya no queda ninguna entrada, el cupón vuelve al cliente
  if (order.discount && removedTickets.length && removedTickets.length === ticketIds.size) {
    await releaseCoupon(order.user, order.discount.couponCode);
    order.discount = null;
  }
  order.total = Math.max(0, subtotal - (order.discount ? order.discount.amount : 0));
  await order.save();
  return order;
}

module.exports = { createOrder, changeStatus, updateItems };
