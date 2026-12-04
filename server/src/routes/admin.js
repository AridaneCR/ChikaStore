const express = require('express');
const mongoose = require('mongoose');
const multer = require('multer');
const bcrypt = require('bcryptjs');
const Product = require('../models/Product');
const Order = require('../models/Order');
const User = require('../models/User');
const Movement = require('../models/Movement');
const { buildReport } = require('../services/report');
const TicketHolder = require('../models/TicketHolder');
const Notification = require('../models/Notification');
const { issueCoupon } = require('../services/premium');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const { changeStatus, updateItems } = require('../services/orderService');
const { HttpError } = require('../utils/money');
const { randomInternalEan13, normalizeBarcode, isValidBarcode, barcodeVariants } = require('../utils/barcode');
const { importProducts } = require('../services/productImport');

const router = express.Router();
router.use(requireAuth, requireAdmin);

router.param('id', (req, res, next, id) => {
  if (!mongoose.isValidObjectId(id)) return res.status(400).json({ error: 'Id no válido' });
  return next();
});

const TZ = process.env.STORE_TZ || 'Europe/Madrid';
const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const intOrUndef = (v) => (v === undefined || v === '' ? undefined : Number(v));

/* =============================== PRODUCTOS =============================== */

function productPayload(body) {
  const data = {};
  for (const k of ['name', 'description', 'category', 'imageUrl', 'active']) {
    if (body[k] !== undefined) data[k] = body[k];
  }
  if (body.coinsEnabled !== undefined) data.coinsEnabled = Boolean(body.coinsEnabled);
  if (body.premiumOnly !== undefined) data.premiumOnly = Boolean(body.premiumOnly);
  // Código de barras: '' o null lo quita
  if (body.barcode !== undefined) data.barcode = body.barcode === '' || body.barcode === null ? undefined : body.barcode;
  // Códigos adicionales (otros sabores/variantes que se venden como este producto)
  if (body.extraBarcodes !== undefined) {
    if (!Array.isArray(body.extraBarcodes)) throw new HttpError(400, 'Los códigos adicionales deben ser una lista');
    const list = [...new Set(body.extraBarcodes.map(normalizeBarcode).filter(Boolean))];
    const bad = list.find((c) => !isValidBarcode(c));
    if (bad) throw new HttpError(400, `El código ${bad} no es válido`);
    data.extraBarcodes = list;
  }
  if (body.tags !== undefined) {
    if (!Array.isArray(body.tags) || body.tags.some((t) => !Product.TAGS.includes(t))) {
      throw new HttpError(400, 'Etiquetas no válidas');
    }
    data.tags = [...new Set(body.tags)];
  }
  for (const k of ['priceEurCents', 'priceCoins']) {
    if (body[k] !== undefined) {
      const n = Number(body[k]);
      if (!Number.isInteger(n) || n < 0) throw new HttpError(400, `${k} debe ser un entero ≥ 0`);
      data[k] = n;
    }
  }
  if (body.stock !== undefined) {
    if (body.stock === null || body.stock === '') data.stock = null;
    else {
      const n = Number(body.stock);
      if (!Number.isInteger(n) || n < 0) throw new HttpError(400, 'El stock debe ser un entero ≥ 0');
      data.stock = n;
    }
  }
  return data;
}

router.get('/products', async (req, res) => {
  const { q, category, active } = req.query;
  const filter = {};
  if (q) {
    const term = String(q).trim();
    const codes = barcodeVariants(term);
    filter.$or = [{ name: { $regex: escapeRegex(term), $options: 'i' } }, { barcode: { $in: codes } }, { extraBarcodes: { $in: codes } }];
  }
  if (category) filter.category = category;
  if (active === 'true' || active === 'false') filter.active = active === 'true';
  filter.kind = { $nin: ['entrada', 'premium'] }; // entradas en Eventos; la suscripción premium es interna
  res.json(await Product.find(filter).sort({ name: 1 }).lean());
});

// Un código (o su variante UPC/EAN) no puede estar en dos productos, ni repetido en el mismo
async function checkBarcodes(data, selfId) {
  const main = data.barcode ? normalizeBarcode(data.barcode) : null;
  if (data.extraBarcodes && main) data.extraBarcodes = data.extraBarcodes.filter((c) => c !== main);
  const all = [main, ...(data.extraBarcodes || [])].filter(Boolean);
  if (!all.length) return;
  const variants = [...new Set(all.flatMap(barcodeVariants))];
  const other = await Product.findOne(
    { _id: { $ne: selfId }, $or: [{ barcode: { $in: variants } }, { extraBarcodes: { $in: variants } }] },
    { name: 1, barcode: 1, extraBarcodes: 1 }
  ).lean();
  if (other) {
    const taken = new Set([other.barcode, ...(other.extraBarcodes || [])].flatMap((c) => (c ? barcodeVariants(c) : [])));
    const code = all.find((c) => barcodeVariants(c).some((v) => taken.has(v))) || all[0];
    throw new HttpError(409, `El código ${code} ya está en "${other.name}"`);
  }
}

router.post('/products', async (req, res) => {
  const payload = productPayload(req.body || {});
  await checkBarcodes(payload, null);
  const product = await Product.create(payload);
  res.status(201).json(product);
});

// Genera un EAN-13 interno que no use ningún otro producto
async function freeInternalBarcode() {
  for (let i = 0; i < 20; i += 1) {
    const code = randomInternalEan13();
    // eslint-disable-next-line no-await-in-loop
    if (!(await Product.exists({ $or: [{ barcode: code }, { extraBarcodes: code }] }))) return code;
  }
  throw new HttpError(503, 'No se pudo generar un código, inténtalo de nuevo');
}

// Importación masiva desde Excel/CSV: { rows: [{ columna: valor }], dryRun: true|false }
router.post('/products/import', async (req, res) => {
  const { rows, dryRun = true } = req.body || {};
  res.json(await importProducts(rows, { dryRun: dryRun !== false }));
});

router.post('/products/barcode/generate', async (req, res) => {
  res.json({ barcode: await freeInternalBarcode() });
});

// Asigna un código interno a todos los productos que no tengan
router.post('/products/barcode/fill', async (req, res) => {
  const missing = await Product.find({ barcode: { $exists: false } }, { _id: 1 }).lean();
  let filled = 0;
  for (const p of missing) {
    // eslint-disable-next-line no-await-in-loop
    await Product.updateOne({ _id: p._id, barcode: { $exists: false } }, { $set: { barcode: await freeInternalBarcode() } });
    filled += 1;
  }
  res.json({ filled });
});

router.patch('/products/:id', async (req, res) => {
  const payload = productPayload(req.body || {});
  // Para comprobar duplicados hace falta el código principal aunque no venga en la petición
  if (payload.extraBarcodes && !('barcode' in payload)) {
    const current = await Product.findById(req.params.id, { barcode: 1 }).lean();
    await checkBarcodes({ barcode: current?.barcode, extraBarcodes: payload.extraBarcodes }, req.params.id);
    if (current?.barcode) payload.extraBarcodes = payload.extraBarcodes.filter((c) => c !== current.barcode);
  } else {
    await checkBarcodes(payload, req.params.id);
  }
  const update = { ...payload };
  if ('barcode' in payload && payload.barcode === undefined) {
    delete update.barcode;
    update.$unset = { barcode: 1 };
  }
  const product = await Product.findByIdAndUpdate(req.params.id, update, {
    new: true,
    runValidators: true,
  });
  if (!product) throw new HttpError(404, 'Producto no encontrado');
  res.json(product);
});

// No se borra físicamente (los pedidos antiguos lo referencian): se desactiva
router.delete('/products/:id', async (req, res) => {
  const product = await Product.findByIdAndUpdate(req.params.id, { active: false }, { new: true });
  if (!product) throw new HttpError(404, 'Producto no encontrado');
  res.json(product);
});

// Subida de imagen a Cloudinary (opcional; si no está configurado, usa una URL de imagen)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
  fileFilter: (req, file, cb) => cb(null, /^image\//.test(file.mimetype)),
});
router.post('/upload', upload.single('image'), async (req, res) => {
  const missing = ['CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET'].filter((k) => !String(process.env[k] || '').trim());
  if (missing.length) {
    throw new HttpError(501, `Cloudinary no está configurado (falta ${missing.join(', ')} en el servidor). Mientras tanto, pega una URL de imagen.`);
  }
  if (!req.file) throw new HttpError(400, 'No se recibió ninguna imagen (¿es un archivo de imagen?)');
  const { v2: cloudinary } = require('cloudinary'); // eslint-disable-line global-require
  cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME.trim(),
    api_key: process.env.CLOUDINARY_API_KEY.trim(),
    api_secret: process.env.CLOUDINARY_API_SECRET.trim(),
  });
  let result;
  try {
    result = await new Promise((resolve, reject) => {
      cloudinary.uploader
        .upload_stream({ folder: 'chikastore', resource_type: 'image' }, (err, r) => (err ? reject(err) : resolve(r)))
        .end(req.file.buffer);
    });
  } catch (err) {
    // Se explica el motivo en vez de un «Error interno»
    const msg = String(err?.message || err?.error?.message || err);
    console.error('Cloudinary:', err?.http_code || '', msg);
    if (err?.http_code === 401 || /api_key|api key|signature|cloud_name|cloud name/i.test(msg)) {
      throw new HttpError(502, `Cloudinary rechaza las claves (${msg}). Revisa CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY y CLOUDINARY_API_SECRET en Render.`);
    }
    if (/timeout|ETIMEDOUT|ECONNRESET/i.test(msg)) throw new HttpError(504, 'Cloudinary tardó demasiado. Prueba otra vez.');
    throw new HttpError(502, `Cloudinary no aceptó la foto: ${msg}`);
  }
  res.json({ url: result.secure_url });
});

/* ================================ EVENTOS ================================ */
// Cada evento es un producto de tipo «entrada» (se paga y se gestiona como un pedido normal)

const parseDate = (v, label) => {
  const d = new Date(v);
  if (!v || Number.isNaN(d.getTime())) throw new HttpError(400, `${label} no válida`);
  return d;
};

function eventPayload(body, current) {
  const data = productPayload(body);
  delete data.barcode;
  delete data.extraBarcodes;
  data.kind = 'entrada';
  data.category = 'Otros';
  const prev = current?.event || {};
  const ev = {
    startsAt: body.startsAt !== undefined ? parseDate(body.startsAt, 'Fecha de inicio') : prev.startsAt,
    endsAt: body.endsAt !== undefined ? (body.endsAt ? parseDate(body.endsAt, 'Fecha de fin') : null) : prev.endsAt || null,
    location: body.location !== undefined ? String(body.location).slice(0, 160) : prev.location || '',
    details: body.details !== undefined ? String(body.details).slice(0, 4000) : prev.details || '',
  };
  if (!ev.startsAt) throw new HttpError(400, 'Pon la fecha y hora del evento');
  if (ev.endsAt && ev.endsAt <= ev.startsAt) throw new HttpError(400, 'La hora de fin debe ser posterior al inicio');
  data.event = ev;
  return data;
}

router.get('/events', async (req, res) => {
  const events = await Product.find({ kind: 'entrada' }).sort({ 'event.startsAt': -1 }).lean();
  const sold = await TicketHolder.aggregate([
    { $match: { event: { $in: events.map((e) => e._id) } } },
    { $group: { _id: '$event', n: { $sum: 1 } } },
  ]);
  const count = new Map(sold.map((x) => [String(x._id), x.n]));
  res.json(events.map((e) => ({ ...e, sold: count.get(String(e._id)) || 0 })));
});

router.post('/events', async (req, res) => {
  const body = req.body || {};
  if (!body.name) throw new HttpError(400, 'Ponle un nombre al evento');
  const event = await Product.create(eventPayload(body));
  res.status(201).json({ ...event.toObject(), sold: 0 });
});

router.patch('/events/:id', async (req, res) => {
  const current = await Product.findOne({ _id: req.params.id, kind: 'entrada' });
  if (!current) throw new HttpError(404, 'Evento no encontrado');
  current.set(eventPayload(req.body || {}, current));
  await current.save();
  const sold = await TicketHolder.countDocuments({ event: current._id });
  res.json({ ...current.toObject(), sold });
});

// Asistentes: quién tiene entrada y en qué pedido
router.get('/events/:id/attendees', async (req, res) => {
  const holders = await TicketHolder.find({ event: req.params.id })
    .sort({ createdAt: 1 })
    .populate('user', 'fullName email adminAlias premium premiumUntil')
    .populate('order', 'orderNumber code status total currency')
    .lean();
  res.json(holders.map((h) => ({ id: h._id, at: h.createdAt, user: h.user, order: h.order })));
});

/* ================================= AVISOS ================================ */

// Últimos avisos y cuántos sin leer. ?after=<id> → solo los más nuevos que ese (para el sondeo)
router.get('/notifications', async (req, res) => {
  const filter = {};
  if (req.query.after && mongoose.isValidObjectId(req.query.after)) filter._id = { $gt: req.query.after };
  const [items, unread] = await Promise.all([
    Notification.find(filter).sort({ _id: -1 }).limit(30).lean(),
    Notification.countDocuments({ readAt: null }),
  ]);
  res.json({ items, unread });
});

// Marcar como leídos: { ids: [...] } o todos si no se indican
router.post('/notifications/read', async (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.filter((i) => mongoose.isValidObjectId(i)) : null;
  await Notification.updateMany({ readAt: null, ...(ids ? { _id: { $in: ids } } : {}) }, { $set: { readAt: new Date() } });
  res.json({ unread: await Notification.countDocuments({ readAt: null }) });
});

/* ================================ PEDIDOS ================================ */

router.get('/orders', async (req, res) => {
  const { status, currency, q, from, to, page = 1, limit = 50 } = req.query;
  const filter = {};
  if (status) filter.status = status;
  if (currency) filter.currency = currency;
  if (from || to) {
    filter.createdAt = {};
    if (from) filter.createdAt.$gte = new Date(from);
    if (to) filter.createdAt.$lte = new Date(`${to}T23:59:59.999`);
  }
  if (q) {
    const term = String(q).trim();
    const users = await User.find(
      {
        $or: [
          { fullName: { $regex: escapeRegex(term), $options: 'i' } },
          { email: { $regex: escapeRegex(term), $options: 'i' } },
          { adminAlias: { $regex: escapeRegex(term), $options: 'i' } },
          { adminTags: term.toLowerCase() },
        ],
      },
      { _id: 1 }
    ).lean();
    const or = [{ code: { $regex: escapeRegex(term) } }, { user: { $in: users.map((u) => u._id) } }];
    if (/^\d+$/.test(term)) or.push({ orderNumber: Number(term) });
    filter.$or = or;
  }
  const lim = Math.min(Number(limit) || 50, 200);
  const pg = Math.max(Number(page) || 1, 1);
  const [items, total] = await Promise.all([
    Order.find(filter)
      .sort({ createdAt: -1 })
      .skip((pg - 1) * lim)
      .limit(lim)
      .populate('user', 'fullName email adminAlias premium premiumUntil')
      .lean(),
    Order.countDocuments(filter),
  ]);
  res.json({ items, total, page: pg, pages: Math.ceil(total / lim) || 1 });
});

router.get('/orders/:id', async (req, res) => {
  const order = await Order.findById(req.params.id).populate('user', 'fullName email adminAlias premium premiumUntil').lean();
  if (!order) throw new HttpError(404, 'Pedido no encontrado');
  res.json(order);
});

// { status?, adminNote?, items?: [{ productId, quantity }] }
router.patch('/orders/:id', async (req, res) => {
  const { status, adminNote, items } = req.body || {};
  if (items) await updateItems(req.params.id, items);
  if (status) await changeStatus(req.params.id, status, req.user._id);
  if (adminNote !== undefined) await Order.updateOne({ _id: req.params.id }, { adminNote: String(adminNote) });
  const order = await Order.findById(req.params.id).populate('user', 'fullName email adminAlias premium premiumUntil').lean();
  if (!order) throw new HttpError(404, 'Pedido no encontrado');
  res.json(order);
});

/* ================================ USUARIOS =============================== */

router.get('/users', async (req, res) => {
  const { q } = req.query;
  const filter = {};
  if (q) {
    const t = escapeRegex(String(q).trim());
    filter.$or = [
      { fullName: { $regex: t, $options: 'i' } },
      { email: { $regex: t, $options: 'i' } },
      { adminAlias: { $regex: t, $options: 'i' } },
      { adminTags: { $regex: t, $options: 'i' } },
    ];
    // Etiqueta automática «premium»: «premium», «#premium», «premiun»… → premium activos
    if (/^#?premi/i.test(String(q).trim())) {
      filter.$or.push({ premium: true, $or: [{ premiumUntil: null }, { premiumUntil: { $gt: new Date() } }] });
    }
  }
  const users = await User.find(filter).sort({ fullName: 1 }).limit(500);
  res.json(users.map((u) => u.toAdmin()));
});

router.get('/users/:id', async (req, res) => {
  const user = await User.findById(req.params.id);
  if (!user) throw new HttpError(404, 'Usuario no encontrado');
  const [orders, movements] = await Promise.all([
    Order.find({ user: user._id }).sort({ createdAt: -1 }).limit(300).lean(),
    // Historial de saldo: quién lo hizo (admin) y a qué pedido corresponde
    Movement.find({ user: user._id })
      .sort({ createdAt: -1 })
      .limit(500)
      .populate('by', 'fullName')
      .populate('order', 'orderNumber code')
      .lean(),
  ]);
  res.json({ user: user.toAdmin(), orders, movements });
});

// Crear usuario desde el panel: { fullName, email, password, role?, balanceEurCents?, balanceCoins? }
// El admin pone la contraseña inicial; después solo la cambia el propio usuario.
router.post('/users', async (req, res) => {
  const { fullName, email, password, role = 'user', note } = req.body || {};
  if (!fullName || !email || !password) {
    throw new HttpError(400, 'Nombre completo, correo y contraseña son obligatorios');
  }
  if (String(password).length < 8) throw new HttpError(400, 'La contraseña debe tener al menos 8 caracteres');
  if (!['user', 'admin'].includes(role)) throw new HttpError(400, 'Rol no válido');

  const balances = {};
  for (const field of ['balanceEurCents', 'balanceCoins']) {
    const v = intOrUndef(req.body[field]);
    if (v === undefined) continue;
    if (!Number.isInteger(v) || v < 0) throw new HttpError(400, 'El saldo inicial debe ser un entero ≥ 0');
    balances[field] = v;
  }

  const user = await User.create({
    fullName,
    email,
    role,
    password: await bcrypt.hash(String(password), 10),
    adminAlias: req.body.adminAlias || '',
    premium: Boolean(req.body.premium),
    premiumUntil: req.body.premiumUntil ? new Date(req.body.premiumUntil) : null,
    adminTags: Array.isArray(req.body.adminTags) ? req.body.adminTags : [],
    ...balances,
  });
  // Premium puesto a mano: también recibe su cupón
  if (user.isPremium()) {
    await issueCoupon(user);
    await user.save();
  }

  const movements = [];
  if (balances.balanceEurCents) movements.push({ user: user._id, currency: 'EUR', amount: balances.balanceEurCents, type: 'recarga', by: req.user._id, note: note || 'Saldo inicial' });
  if (balances.balanceCoins) movements.push({ user: user._id, currency: 'COINS', amount: balances.balanceCoins, type: 'ajuste', by: req.user._id, note: note || 'Saldo inicial' });
  if (movements.length) await Movement.insertMany(movements);

  res.status(201).json(user.toAdmin());
});

// Edita cualquier dato del usuario MENOS la contraseña
router.patch('/users/:id', async (req, res) => {
  const body = req.body || {};
  const user = await User.findById(req.params.id);
  if (!user) throw new HttpError(404, 'Usuario no encontrado');

  for (const k of ['fullName', 'email', 'role', 'active', 'adminAlias']) {
    if (body[k] !== undefined) user[k] = body[k];
  }
  const wasPremium = user.isPremium();
  if (body.premium !== undefined) user.premium = Boolean(body.premium);
  if (body.premiumUntil !== undefined) {
    const d = body.premiumUntil ? new Date(body.premiumUntil) : null;
    if (d && Number.isNaN(d.getTime())) throw new HttpError(400, 'Fecha de fin de premium no válida');
    user.premiumUntil = d;
  }
  // Pasa a ser premium (a mano) → cupón nuevo. Si solo cambia la fecha, el cupón sigue y caduca con ella.
  if (!wasPremium && user.isPremium()) await issueCoupon(user);
  else if (user.coupon && !user.coupon.usedAt && body.premiumUntil !== undefined) user.coupon.expiresAt = user.premiumUntil || null;
  if (body.adminTags !== undefined) {
    if (!Array.isArray(body.adminTags)) throw new HttpError(400, 'Las etiquetas deben ser una lista');
    user.adminTags = body.adminTags;
  }
  if (String(user._id) === String(req.user._id) && (user.role !== 'admin' || user.active === false)) {
    throw new HttpError(400, 'No puedes quitarte el rol de admin ni desactivarte a ti mismo');
  }

  const movements = [];
  for (const [field, currency] of [['balanceEurCents', 'EUR'], ['balanceCoins', 'COINS']]) {
    const v = intOrUndef(body[field]);
    if (v === undefined) continue;
    if (!Number.isInteger(v) || v < 0) throw new HttpError(400, 'El saldo debe ser un entero ≥ 0');
    const diff = v - user[field];
    if (diff !== 0) {
      movements.push({ user: user._id, currency, amount: diff, type: 'ajuste', by: req.user._id, note: body.note || 'Ajuste manual' });
      user[field] = v;
    }
  }

  await user.save();
  if (movements.length) await Movement.insertMany(movements);
  res.json(user.toAdmin());
});

// Cupón premium nuevo para el cliente (anula el anterior). Solo si es premium.
router.post('/users/:id/coupon', async (req, res) => {
  const user = await User.findById(req.params.id);
  if (!user) throw new HttpError(404, 'Usuario no encontrado');
  if (!user.isPremium()) throw new HttpError(400, 'Solo los clientes premium tienen cupón');
  await issueCoupon(user);
  await user.save();
  res.json(user.toAdmin());
});

// Recarga de saldo: { currency: 'EUR'|'COINS', amount (céntimos o coins, puede ser negativo), note }
router.post('/users/:id/topup', async (req, res) => {
  const { currency, note } = req.body || {};
  const amount = Number(req.body?.amount);
  if (!['EUR', 'COINS'].includes(currency)) throw new HttpError(400, 'Moneda no válida');
  if (!Number.isInteger(amount) || amount === 0) throw new HttpError(400, 'Cantidad no válida');

  const field = currency === 'EUR' ? 'balanceEurCents' : 'balanceCoins';
  const cond = amount < 0 ? { [field]: { $gte: -amount } } : {};
  const user = await User.findOneAndUpdate({ _id: req.params.id, ...cond }, { $inc: { [field]: amount } }, { new: true });
  if (!user) {
    const exists = await User.exists({ _id: req.params.id });
    if (!exists) throw new HttpError(404, 'Usuario no encontrado');
    throw new HttpError(400, currency === 'EUR' ? 'No tiene tanto saldo en € para quitar' : 'No tiene tantas CHIKACOINS para quitar');
  }

  await Movement.create({
    user: user._id, currency, amount, type: amount > 0 ? 'recarga' : 'ajuste', by: req.user._id, note: note || '',
  });
  res.json(user.toAdmin());
});

/* ============================== ESTADÍSTICAS ============================= */

const PAID = ['pagado', 'entregado'];
const FORMATS = { day: '%Y-%m-%d', month: '%Y-%m', year: '%Y' };

// Resumen del panel: tarjetas + gráfico para el periodo elegido
//   day   → tarjetas de HOY y gráfico de los últimos 14 días
//   month → tarjetas del MES actual y gráfico por semanas (Sem 1…5)
//   year  → tarjetas del AÑO actual y gráfico por meses
const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

// Informe para exportar a PDF: ?period=day|week|month|year&date=AAAA-MM-DD
router.get('/report', async (req, res) => {
  res.json(await buildReport(String(req.query.period || 'month'), req.query.date));
});

router.get('/overview', async (req, res) => {
  const period = ['day', 'month', 'year'].includes(req.query.period) ? req.query.period : 'month';
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const prefix = { day: today, month: today.slice(0, 7), year: today.slice(0, 4) }[period];

  // Claves del gráfico
  let keys;
  let labels;
  if (period === 'day') {
    keys = [];
    for (let i = 13; i >= 0; i -= 1) {
      const d = new Date(`${today}T12:00:00Z`);
      d.setUTCDate(d.getUTCDate() - i);
      keys.push(d.toISOString().slice(0, 10));
    }
    labels = keys.map((k) => `${k.slice(8)}/${k.slice(5, 7)}`);
  } else if (period === 'month') {
    const [y, m] = today.split('-').map(Number);
    const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
    keys = Array.from({ length: Math.ceil(days / 7) }, (_, i) => String(i + 1));
    labels = keys.map((k) => `Sem ${k}`);
  } else {
    keys = Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, '0'));
    labels = MONTHS;
  }

  const since = new Date(Date.now() - 400 * 864e5);
  const dateStr = (field) => ({ $dateToString: { format: '%Y-%m-%d', date: field, timezone: TZ } });

  const [paid] = await Order.aggregate([
    { $match: { status: { $in: PAID }, paidAt: { $gte: since } } },
    { $addFields: { d: dateStr('$paidAt') } },
    {
      $facet: {
        scope: [
          { $match: { d: { $regex: `^${prefix}` } } },
          {
            $group: {
              _id: null,
              eurCents: { $sum: { $cond: [{ $eq: ['$currency', 'EUR'] }, '$total', 0] } },
              coins: { $sum: { $cond: [{ $eq: ['$currency', 'COINS'] }, '$total', 0] } },
            },
          },
        ],
        series: [
          { $match: { currency: 'EUR', d: period === 'day' ? { $gte: keys[0] } : { $regex: `^${prefix}` } } },
          {
            $group: {
              _id:
                period === 'day'
                  ? '$d'
                  : period === 'month'
                    ? { $toString: { $ceil: { $divide: [{ $toInt: { $substrBytes: ['$d', 8, 2] } }, 7] } } }
                    : { $substrBytes: ['$d', 5, 2] },
              eurCents: { $sum: '$total' },
            },
          },
        ],
      },
    },
  ]);

  const [created] = await Order.aggregate([
    { $match: { status: { $ne: 'cancelado' }, createdAt: { $gte: since } } },
    { $addFields: { d: dateStr('$createdAt') } },
    { $match: { d: { $regex: `^${prefix}` } } },
    {
      $group: {
        _id: null,
        total: { $sum: 1 },
        eur: { $sum: { $cond: [{ $eq: ['$currency', 'EUR'] }, 1, 0] } },
        coins: { $sum: { $cond: [{ $eq: ['$currency', 'COINS'] }, 1, 0] } },
      },
    },
  ]);

  const [pending] = await Order.aggregate([
    { $match: { status: 'sin_pagar' } },
    { $group: { _id: null, eurCents: { $sum: '$total' }, orders: { $sum: 1 } } },
  ]);

  const byKey = new Map((paid?.series || []).map((s) => [String(s._id), s.eurCents]));
  res.json({
    period,
    today,
    revenueEurCents: paid?.scope?.[0]?.eurCents || 0,
    coinsRedeemed: paid?.scope?.[0]?.coins || 0,
    orders: { total: created?.total || 0, eur: created?.eur || 0, coins: created?.coins || 0 },
    pending: { orders: pending?.orders || 0, eurCents: pending?.eurCents || 0 },
    series: keys.map((k, i) => ({ key: k, label: labels[i], eurCents: byKey.get(k) || 0 })),
  });
});

// GET /stats?period=day|month|year&from=YYYY-MM-DD&to=YYYY-MM-DD
router.get('/stats', async (req, res) => {
  const period = FORMATS[req.query.period] ? req.query.period : 'day';
  const now = new Date();
  const defaultFrom = {
    day: new Date(now.getFullYear(), now.getMonth(), now.getDate() - 29),
    month: new Date(now.getFullYear(), now.getMonth() - 11, 1),
    year: new Date(now.getFullYear() - 4, 0, 1),
  }[period];
  const from = req.query.from ? new Date(req.query.from) : defaultFrom;
  const to = req.query.to ? new Date(`${req.query.to}T23:59:59.999`) : now;

  const series = await Order.aggregate([
    { $match: { status: { $in: PAID }, paidAt: { $gte: from, $lte: to } } },
    {
      $group: {
        _id: { $dateToString: { format: FORMATS[period], date: '$paidAt', timezone: TZ } },
        eurCents: { $sum: { $cond: [{ $eq: ['$currency', 'EUR'] }, '$total', 0] } },
        coins: { $sum: { $cond: [{ $eq: ['$currency', 'COINS'] }, '$total', 0] } },
        orders: { $sum: 1 },
      },
    },
    { $sort: { _id: 1 } },
  ]);

  res.json({ period, from, to, series: series.map((s) => ({ bucket: s._id, eurCents: s.eurCents, coins: s.coins, orders: s.orders })) });
});

// Resumen: hoy / este mes / este año + pendientes + top clientes
router.get('/summary', async (req, res) => {
  const fmt = (d, f) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, ...f }).format(d);
  const now = new Date();
  const today = fmt(now, { year: 'numeric', month: '2-digit', day: '2-digit' });
  const month = today.slice(0, 7);
  const year = today.slice(0, 4);

  const [buckets] = await Order.aggregate([
    { $match: { status: { $in: PAID }, paidAt: { $gte: new Date(now.getFullYear() - 1, 0, 1) } } },
    {
      $addFields: {
        d: { $dateToString: { format: '%Y-%m-%d', date: '$paidAt', timezone: TZ } },
        eur: { $cond: [{ $eq: ['$currency', 'EUR'] }, '$total', 0] },
        coin: { $cond: [{ $eq: ['$currency', 'COINS'] }, '$total', 0] },
      },
    },
    {
      $facet: {
        today: [{ $match: { d: today } }, { $group: { _id: null, eurCents: { $sum: '$eur' }, coins: { $sum: '$coin' }, orders: { $sum: 1 } } }],
        month: [{ $match: { d: { $regex: `^${month}` } } }, { $group: { _id: null, eurCents: { $sum: '$eur' }, coins: { $sum: '$coin' }, orders: { $sum: 1 } } }],
        year: [{ $match: { d: { $regex: `^${year}` } } }, { $group: { _id: null, eurCents: { $sum: '$eur' }, coins: { $sum: '$coin' }, orders: { $sum: 1 } } }],
      },
    },
  ]);

  const pick = (arr) => ({ eurCents: arr?.[0]?.eurCents || 0, coins: arr?.[0]?.coins || 0, orders: arr?.[0]?.orders || 0 });

  const [pending] = await Order.aggregate([
    { $match: { status: 'sin_pagar' } },
    { $group: { _id: null, eurCents: { $sum: '$total' }, orders: { $sum: 1 } } },
  ]);

  const topCustomers = await Order.aggregate([
    { $match: { status: { $in: PAID }, currency: 'EUR' } },
    { $group: { _id: '$user', eurCents: { $sum: '$total' }, orders: { $sum: 1 } } },
    { $sort: { eurCents: -1 } },
    { $limit: 5 },
    { $lookup: { from: 'users', localField: '_id', foreignField: '_id', as: 'user' } },
    { $unwind: '$user' },
    { $project: { _id: 0, userId: '$_id', fullName: '$user.fullName', eurCents: 1, orders: 1 } },
  ]);

  const [users, products] = await Promise.all([
    User.countDocuments({ role: 'user' }),
    Product.countDocuments({ active: true }),
  ]);

  res.json({
    today: pick(buckets?.today),
    month: pick(buckets?.month),
    year: pick(buckets?.year),
    pending: { eurCents: pending?.eurCents || 0, orders: pending?.orders || 0 },
    topCustomers,
    users,
    products,
  });
});

module.exports = router;
