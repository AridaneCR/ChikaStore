// Pruebas de extremo a extremo con una MongoDB en memoria.  Ejecuta: npm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const { MongoMemoryServer } = require('mongodb-memory-server');

process.env.JWT_SECRET = 'test-secret';
const { createApp } = require('../src/app');
const User = require('../src/models/User');
const Order = require('../src/models/Order');
const { generateOrderCode } = require('../src/services/orderCode');

let mongo;
let server;
let base;

async function call(path, { method = 'GET', body, token } = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json() };
}

before(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await Promise.all([User.init(), Order.init()]);
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}/api`;
});

after(async () => {
  server.close();
  await mongoose.disconnect();
  await mongo.stop();
});

test('flujo completo: registro, compra en coins y en euros, pago en tienda, cancelación', async () => {
  // Admin
  await User.create({ fullName: 'Admin', email: 'admin@test.com', password: await bcrypt.hash('adminadmin', 10), role: 'admin' });
  const adminLogin = await call('/auth/login', { method: 'POST', body: { identifier: 'admin@test.com', password: 'adminadmin' } });
  assert.equal(adminLogin.status, 200);
  const admin = adminLogin.data.token;

  // Correo no válido → error
  const bad = await call('/auth/register', { method: 'POST', body: { fullName: 'X', email: 'no-es-un-correo', password: '12345678' } });
  assert.equal(bad.status, 400);

  // Aunque alguien mande un DNI, no se guarda
  const reg = await call('/auth/register', { method: 'POST', body: { fullName: 'Ana Pérez', dni: '12345678Z', email: 'ana@test.com', password: '12345678' } });
  assert.equal(reg.status, 201);
  assert.equal(reg.data.user.dni, undefined);
  assert.equal((await User.collection.findOne({ email: 'ana@test.com' })).dni, undefined);
  const ana = reg.data.token;
  const anaId = reg.data.user.id;

  // Correo repetido → 409
  assert.equal((await call('/auth/register', { method: 'POST', body: { fullName: 'Ana 2', email: 'ANA@test.com', password: '12345678' } })).status, 409);

  // Login con el correo (sin distinguir mayúsculas)
  assert.equal((await call('/auth/login', { method: 'POST', body: { identifier: 'Ana@Test.com', password: '12345678' } })).status, 200);

  // Producto con dos precios
  const prod = await call('/admin/products', { method: 'POST', token: admin, body: { name: 'Poción', priceEurCents: 500, priceCoins: 600, stock: 10 } });
  assert.equal(prod.status, 201);
  const pid = prod.data._id;

  // Pagar con CHIKACOINS es solo para premium
  assert.equal((await call('/orders', { method: 'POST', token: ana, body: { currency: 'COINS', items: [{ productId: pid, quantity: 1 }] } })).status, 403);
  await call(`/admin/users/${anaId}`, { method: 'PATCH', token: admin, body: { premium: true } });

  // Compra en coins sin saldo → 402
  assert.equal((await call('/orders', { method: 'POST', token: ana, body: { currency: 'COINS', items: [{ productId: pid, quantity: 1 }] } })).status, 402);

  // Compra en euros sin saldo → SIN PAGAR
  const o1 = await call('/orders', { method: 'POST', token: ana, body: { currency: 'EUR', items: [{ productId: pid, quantity: 2 }] } });
  assert.equal(o1.status, 201);
  assert.equal(o1.data.status, 'sin_pagar');
  assert.equal(o1.data.total, 1000);
  assert.match(o1.data.code, new RegExp(`^${new Date().getFullYear()}-\\d{4}$`));

  // Admin lo marca pagado en tienda → +1000 CC (10 € × 100)
  const paid = await call(`/admin/orders/${o1.data._id}`, { method: 'PATCH', token: admin, body: { status: 'pagado' } });
  assert.equal(paid.data.status, 'pagado');
  assert.equal(paid.data.coinsEarned, 1000);
  let me = (await call('/auth/me', { token: ana })).data.user;
  assert.equal(me.balanceCoins, 1000);

  // Compra en coins → PAGADO automáticamente
  const o2 = await call('/orders', { method: 'POST', token: ana, body: { currency: 'COINS', items: [{ productId: pid, quantity: 1 }] } });
  assert.equal(o2.data.status, 'pagado');
  assert.equal(o2.data.coinsEarned, 0);
  assert.notEqual(o2.data.code, o1.data.code);
  assert.equal(o2.data.orderNumber, o1.data.orderNumber + 1);

  // Recarga de 20 € y compra en euros con saldo → PAGADO + recompensa
  await call(`/admin/users/${anaId}/topup`, { method: 'POST', token: admin, body: { currency: 'EUR', amount: 2000 } });
  const o3 = await call('/orders', { method: 'POST', token: ana, body: { currency: 'EUR', items: [{ productId: pid, quantity: 1 }] } });
  assert.equal(o3.data.status, 'pagado');
  assert.equal(o3.data.paidWith, 'saldo_eur');
  me = (await call('/auth/me', { token: ana })).data.user;
  assert.equal(me.balanceEurCents, 1500);
  assert.equal(me.balanceCoins, 1000 - 600 + 500);

  // Cancelar o2 (coins) → devuelve 600 CC y el stock
  await call(`/admin/orders/${o2.data._id}`, { method: 'PATCH', token: admin, body: { status: 'cancelado' } });
  me = (await call('/auth/me', { token: ana })).data.user;
  assert.equal(me.balanceCoins, 1500);

  // Stock: 10 - 2 - 1 - 1 + 1 = 7
  const list = await call('/admin/products', { token: admin });
  assert.equal(list.data[0].stock, 7);

  // El admin edita el usuario pero NO la contraseña
  await call(`/admin/users/${anaId}`, { method: 'PATCH', token: admin, body: { fullName: 'Ana P. Gómez', password: 'hackeada' } });
  assert.equal((await call('/auth/login', { method: 'POST', body: { identifier: 'ana@test.com', password: '12345678' } })).status, 200);

  // Estadísticas
  const stats = await call('/admin/stats?period=month', { token: admin });
  assert.equal(stats.status, 200);
  const summary = await call('/admin/summary', { token: admin });
  assert.equal(summary.data.today.eurCents, 1500);
  for (const period of ['day', 'month', 'year']) {
    // eslint-disable-next-line no-await-in-loop
    const ov = await call(`/admin/overview?period=${period}`, { token: admin });
    assert.equal(ov.status, 200);
    assert.equal(ov.data.revenueEurCents, 1500);
    assert.equal(ov.data.series.reduce((s, b) => s + b.eurCents, 0), 1500);
  }

  // Códigos de barras
  assert.equal((await call(`/admin/products/${pid}`, { method: 'PATCH', token: admin, body: { barcode: '8410076472862' } })).status, 400); // dígito de control mal
  assert.equal((await call(`/admin/products/${pid}`, { method: 'PATCH', token: admin, body: { barcode: '036000291452' } })).data.barcode, '036000291452');
  let scanned = await call('/products/barcode/0036000291452'); // el mismo UPC-A leído como EAN-13
  assert.equal(scanned.status, 200);
  assert.equal(scanned.data._id, pid);
  assert.equal((await call('/products/barcode/9999999999994')).status, 404);
  const p2 = await call('/admin/products', { method: 'POST', token: admin, body: { name: 'Dados', priceEurCents: 100, priceCoins: 100, barcode: '036000291452' } });
  assert.equal(p2.status, 409); // código repetido
  const p3 = await call('/admin/products', { method: 'POST', token: admin, body: { name: 'Dados', priceEurCents: 100, priceCoins: 100 } });
  assert.equal(p3.status, 201);
  const gen = await call('/admin/products/barcode/generate', { method: 'POST', token: admin });
  assert.match(gen.data.barcode, /^2\d{12}$/);
  const fill = await call('/admin/products/barcode/fill', { method: 'POST', token: admin });
  assert.equal(fill.data.filled, 1);
  scanned = await call(`/products/barcode/${(await call('/admin/products?q=Dados', { token: admin })).data[0].barcode}`);
  assert.equal(scanned.data.name, 'Dados');
  // Quitar el código
  assert.equal((await call(`/admin/products/${pid}`, { method: 'PATCH', token: admin, body: { barcode: '' } })).data.barcode, undefined);
  await call(`/admin/products/${p3.data._id}`, { method: 'DELETE', token: admin });

  // Importación masiva (Excel): vista previa y luego guardar
  const rows = [
    { 'Nombre *': 'EJEMPLO – Sobre de cartas', 'Precio € *': '5' },
    { 'Nombre *': 'Bolígrafo rúnico', 'Categoría': 'merchandising', 'Precio € *': '2,50', 'Stock': '10', 'Código de barras': '5901234123457', 'Etiquetas': 'nuevo' },
    { 'Nombre *': 'Poción', 'Precio € *': '6', 'Precio CC': '550' }, // ya existe → actualizar
    { 'Nombre *': 'Mal', 'Precio € *': 'gratis' },
  ];
  const preview = await call('/admin/products/import', { method: 'POST', token: admin, body: { rows } });
  assert.equal(preview.status, 200);
  assert.deepEqual(preview.data.summary, { create: 1, update: 1, error: 1, skip: 1 });
  assert.equal((await call('/products/barcode/5901234123457')).status, 404); // la vista previa no guarda
  const imported = await call('/admin/products/import', { method: 'POST', token: admin, body: { rows, dryRun: false } });
  assert.equal(imported.data.summary.create, 1);
  assert.equal(imported.data.summary.update, 1);
  const boli = await call('/products/barcode/5901234123457');
  assert.equal(boli.data.priceEurCents, 250);
  assert.equal(boli.data.priceCoins, 250); // sin precio CC → € × 100
  assert.equal(boli.data.category, 'Merchandising');
  const pocion = (await call('/admin/products?q=Poción', { token: admin })).data[0];
  assert.equal(pocion.priceEurCents, 600);
  assert.equal(pocion.priceCoins, 550);
  assert.equal((await call('/admin/products/import', { method: 'POST', token: admin, body: { rows: [{ Foo: 1 }] } })).status, 400);

  // Etiquetas y filtro por etiqueta
  await call(`/admin/products/${pid}`, { method: 'PATCH', token: admin, body: { tags: ['nuevo', 'oferta'] } });
  assert.equal((await call('/products?tag=oferta')).data.total, 1);
  assert.equal((await call('/products?tag=destacado')).data.total, 0);

  // El admin crea un usuario con saldo inicial, y ese usuario puede entrar
  const created = await call('/admin/users', { method: 'POST', token: admin, body: { fullName: 'Luis Pérez', email: 'luis@test.com', password: 'clave1234', balanceEurCents: 1000, balanceCoins: 300 } });
  assert.equal(created.status, 201);
  assert.equal(created.data.balanceEurCents, 1000);
  assert.equal(created.data.role, 'user');
  assert.equal((await call('/auth/login', { method: 'POST', body: { identifier: 'luis@test.com', password: 'clave1234' } })).status, 200);
  // Correo repetido → 409
  assert.equal((await call('/admin/users', { method: 'POST', token: admin, body: { fullName: 'X', email: 'luis@test.com', password: 'clave1234' } })).status, 409);
  // Un usuario normal no puede crear usuarios
  assert.equal((await call('/admin/users', { method: 'POST', token: ana, body: { fullName: 'X', email: 'x2@test.com', password: 'clave1234' } })).status, 403);

  // Un usuario normal no entra al panel
  assert.equal((await call('/admin/summary', { token: ana })).status, 403);
});

test('código de pedido: pasa a 5 dígitos cuando se agotan las 10.000 combinaciones', async () => {
  await Order.deleteMany({});
  const year = new Date().getFullYear();
  const user = new mongoose.Types.ObjectId();
  const product = new mongoose.Types.ObjectId();
  const docs = [];
  for (let n = 0; n < 10000; n += 1) {
    docs.push({
      orderNumber: 100000 + n, code: `${year}-${String(n).padStart(4, '0')}`, user, currency: 'EUR', total: 1,
      items: [{ product, name: 'x', quantity: 1, unitPrice: 1 }],
    });
  }
  await Order.insertMany(docs);

  const code = await generateOrderCode();
  assert.match(code, new RegExp(`^${year}-\\d{5}$`));
});

test('recuperar contraseña: enlace por correo, cambio y cierre de sesiones', async () => {
  const mailer = require('../src/utils/mailer');
  const sent = [];
  const original = mailer.sendMail;
  mailer.sendMail = async (m) => { sent.push(m); return { sent: true }; };
  try {
    const reg = await call('/auth/register', { method: 'POST', body: { fullName: 'Marta Ruiz', email: 'marta@test.com', password: 'vieja1234' } });
    const oldToken = reg.data.token;

    // Correo que no existe → misma respuesta y no se envía nada
    assert.equal((await call('/auth/forgot', { method: 'POST', body: { email: 'nadie@test.com' } })).status, 200);
    assert.equal((await call('/auth/forgot', { method: 'POST', body: { email: 'MARTA@test.com' } })).status, 200);
    await new Promise((r) => setTimeout(r, 20)); // el envío no se espera
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, 'marta@test.com');
    const token = sent[0].text.match(/restablecer\?token=([\w-]+)/)[1];

    assert.equal((await call('/auth/reset', { method: 'POST', body: { token, password: 'corta' } })).status, 400);
    assert.equal((await call('/auth/reset', { method: 'POST', body: { token: 'falso', password: 'nueva1234' } })).status, 400);
    const ok = await call('/auth/reset', { method: 'POST', body: { token, password: 'nueva1234' } });
    assert.equal(ok.status, 200);
    // El enlace solo vale una vez
    assert.equal((await call('/auth/reset', { method: 'POST', body: { token, password: 'otra12345' } })).status, 400);

    // La sesión antigua ya no vale; la nueva sí
    assert.equal((await call('/auth/me', { token: oldToken })).status, 401);
    assert.equal((await call('/auth/me', { token: ok.data.token })).status, 200);
    assert.equal((await call('/auth/login', { method: 'POST', body: { identifier: 'marta@test.com', password: 'vieja1234' } })).status, 401);
    assert.equal((await call('/auth/login', { method: 'POST', body: { identifier: 'marta@test.com', password: 'nueva1234' } })).status, 200);
  } finally {
    mailer.sendMail = original;
  }
});

test('login social: Google y Discord crean o vinculan la cuenta', async () => {
  process.env.GOOGLE_CLIENT_ID = 'google-client';
  process.env.DISCORD_CLIENT_ID = 'discord-client';
  process.env.DISCORD_CLIENT_SECRET = 'discord-secret';
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    const u = String(url);
    const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
    if (u.startsWith('https://oauth2.googleapis.com/tokeninfo')) {
      if (!u.includes('id_token=bueno')) return json({ error: 'invalid_token' }, 400);
      return json({ aud: 'google-client', iss: 'https://accounts.google.com', exp: String(Math.floor(Date.now() / 1000) + 3600), email_verified: 'true', email: 'Pablo@Gmail.com', sub: 'g-123', name: 'Pablo Gómez' });
    }
    if (u === 'https://discord.com/api/oauth2/token') return json({ access_token: 'dc-token' });
    if (u === 'https://discord.com/api/users/@me') return json({ id: 'd-456', email: 'marta@test.com', verified: true, username: 'marta' });
    return realFetch(url, opts);
  };
  try {
    assert.deepEqual((await call('/auth/providers')).data, { google: 'google-client', discord: true });

    // Google: credencial falsa → 401; buena → crea la cuenta sin contraseña
    assert.equal((await call('/auth/google', { method: 'POST', body: { credential: 'malo' } })).status, 401);
    const g = await call('/auth/google', { method: 'POST', body: { credential: 'bueno' } });
    assert.equal(g.status, 200);
    assert.equal(g.data.user.email, 'pablo@gmail.com');
    assert.equal(g.data.user.linked.google, true);
    // Segunda vez: misma cuenta
    assert.equal((await call('/auth/google', { method: 'POST', body: { credential: 'bueno' } })).data.user.id, g.data.user.id);
    // Sin contraseña no se puede entrar con contraseña
    assert.equal((await call('/auth/login', { method: 'POST', body: { identifier: 'pablo@gmail.com', password: 'loquesea1' } })).status, 401);

    // Discord: redirección con state + cookie, vuelta con código y canje por la sesión
    const start = await realFetch(`${base}/auth/discord?from=http://localhost:5173`, { redirect: 'manual' });
    assert.equal(start.status, 302);
    const auth = new URL(start.headers.get('location'));
    assert.equal(auth.host, 'discord.com');
    const state = auth.searchParams.get('state');
    const cookie = start.headers.get('set-cookie').split(';')[0];

    // Sin la cookie (otro navegador) → error
    const noCookie = await realFetch(`${base}/auth/discord/callback?code=abc&state=${state}`, { redirect: 'manual' });
    assert.match(noCookie.headers.get('location'), /#\/login\?error=/);

    const back = await realFetch(`${base}/auth/discord/callback?code=abc&state=${state}`, { redirect: 'manual', headers: { cookie } });
    const loc = back.headers.get('location');
    assert.match(loc, /^http:\/\/localhost:5173\/#\/social\?code=/);
    const code = decodeURIComponent(loc.split('code=')[1]);
    const ex = await call('/auth/social/exchange', { method: 'POST', body: { code } });
    assert.equal(ex.status, 200);
    // Vinculada a la cuenta existente con el mismo correo
    assert.equal(ex.data.user.email, 'marta@test.com');
    assert.equal(ex.data.user.linked.discord, true);
    // El código no se puede reutilizar
    assert.equal((await call('/auth/social/exchange', { method: 'POST', body: { code } })).status, 400);
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.GOOGLE_CLIENT_ID;
    delete process.env.DISCORD_CLIENT_ID;
    delete process.env.DISCORD_CLIENT_SECRET;
  }
});

test('productos sin CHIKACOINS y quitar saldo desde el panel', async () => {
  await User.create({ fullName: 'Admin 2', email: 'admin2@test.com', password: await bcrypt.hash('adminadmin', 10), role: 'admin' });
  const admin = (await call('/auth/login', { method: 'POST', body: { identifier: 'admin2@test.com', password: 'adminadmin' } })).data.token;
  const reg = await call('/admin/users', { method: 'POST', token: admin, body: { fullName: 'Leo', email: 'leo@test.com', password: 'clave1234', balanceEurCents: 2000, balanceCoins: 5000, premium: true } });
  const leoId = reg.data.id;
  const leo = (await call('/auth/login', { method: 'POST', body: { identifier: 'leo@test.com', password: 'clave1234' } })).data.token;

  // Producto solo en euros (sin precio en CC)
  const p = await call('/admin/products', { method: 'POST', token: admin, body: { name: 'Caja de sobres', priceEurCents: 1000, coinsEnabled: false, stock: 5 } });
  assert.equal(p.status, 201);
  assert.equal(p.data.coinsEnabled, false);
  const pub = (await call('/products?q=Caja')).data.items[0];
  assert.equal(pub.coinsEnabled, false);

  const coinsOrder = await call('/orders', { method: 'POST', token: leo, body: { currency: 'COINS', items: [{ productId: p.data._id, quantity: 1 }] } });
  assert.equal(coinsOrder.status, 400);
  assert.match(coinsOrder.data.error, /no se puede pagar con CHIKACOINS/);
  assert.equal((await call('/products?q=Caja')).data.items[0].stock, 5); // no reserva stock
  assert.equal((await call('/orders', { method: 'POST', token: leo, body: { currency: 'EUR', items: [{ productId: p.data._id, quantity: 1 }] } })).status, 201);

  // Se puede volver a activar
  await call(`/admin/products/${p.data._id}`, { method: 'PATCH', token: admin, body: { coinsEnabled: true, priceCoins: 900 } });
  assert.equal((await call('/orders', { method: 'POST', token: leo, body: { currency: 'COINS', items: [{ productId: p.data._id, quantity: 1 }] } })).status, 201);

  // Quitar saldo: no puede dejarlo en negativo
  const tooMuch = await call(`/admin/users/${leoId}/topup`, { method: 'POST', token: admin, body: { currency: 'COINS', amount: -99999 } });
  assert.equal(tooMuch.status, 400);
  assert.match(tooMuch.data.error, /CHIKACOINS/);
  const coinsBefore = (await call('/auth/me', { token: leo })).data.user.balanceCoins;
  const minus = await call(`/admin/users/${leoId}/topup`, { method: 'POST', token: admin, body: { currency: 'COINS', amount: -100, note: 'Error de carga' } });
  assert.equal(minus.status, 200);
  assert.equal(minus.data.balanceCoins, coinsBefore - 100);
  const eur = await call(`/admin/users/${leoId}/topup`, { method: 'POST', token: admin, body: { currency: 'EUR', amount: -500 } });
  assert.equal(eur.status, 200);
  assert.equal(eur.data.balanceEurCents, 500); // 2000 - 1000 (pedido) - 500
});

test('varios códigos de barras llevan al mismo producto', async () => {
  await User.create({ fullName: 'Admin 3', email: 'admin3@test.com', password: await bcrypt.hash('adminadmin', 10), role: 'admin' });
  const admin = (await call('/auth/login', { method: 'POST', body: { identifier: 'admin3@test.com', password: 'adminadmin' } })).data.token;

  // Bebida que engloba todos los sabores: un código principal y dos adicionales
  const drink = await call('/admin/products', { method: 'POST', token: admin, body: { name: 'Refresco 330 ml (todos los sabores)', priceEurCents: 150, barcode: '5449000000996', extraBarcodes: ['5449000131805', ' 5449000214911 ', '5449000131805'] } });
  assert.equal(drink.status, 201);
  assert.deepEqual(drink.data.extraBarcodes, ['5449000131805', '5449000214911']);

  // Cualquier código lleva al mismo producto
  for (const code of ['5449000000996', '5449000131805', '5449000214911']) {
    const r = await call(`/products/barcode/${code}`);
    assert.equal(r.status, 200);
    assert.equal(r.data._id, drink.data._id);
  }
  // Búsqueda en el panel por un código adicional
  assert.equal((await call('/admin/products?q=5449000214911', { token: admin })).data.length, 1);

  // Código no válido → 400; código de otro producto → 409
  assert.equal((await call(`/admin/products/${drink.data._id}`, { method: 'PATCH', token: admin, body: { extraBarcodes: ['5449000131806'] } })).status, 400); // dígito de control mal
  const other = await call('/admin/products', { method: 'POST', token: admin, body: { name: 'Agua', priceEurCents: 100, extraBarcodes: ['5449000131805'] } });
  assert.equal(other.status, 409);
  assert.match(other.data.error, /Refresco/);
  const other2 = await call('/admin/products', { method: 'POST', token: admin, body: { name: 'Agua', priceEurCents: 100, barcode: '5449000214911' } });
  assert.equal(other2.status, 409);

  // Quitar un código adicional
  const upd = await call(`/admin/products/${drink.data._id}`, { method: 'PATCH', token: admin, body: { extraBarcodes: ['5449000131805'] } });
  assert.equal(upd.status, 200);
  assert.deepEqual(upd.data.extraBarcodes, ['5449000131805']);
  assert.equal((await call('/products/barcode/5449000214911')).status, 404);
  // Y ya se puede usar en otro producto
  assert.equal((await call('/admin/products', { method: 'POST', token: admin, body: { name: 'Agua', priceEurCents: 100, extraBarcodes: ['5449000214911'] } })).status, 201);
});

test('el historial del cliente incluye los ajustes de saldo del admin', async () => {
  const admin = (await call('/auth/login', { method: 'POST', body: { identifier: 'admin3@test.com', password: 'adminadmin' } })).data.token;
  const u = await call('/admin/users', { method: 'POST', token: admin, body: { fullName: 'Nora', email: 'nora@test.com', password: 'clave1234', balanceEurCents: 1000 } });
  await call(`/admin/users/${u.data.id}/topup`, { method: 'POST', token: admin, body: { currency: 'EUR', amount: -300, note: 'Corrección' } });
  const d = (await call(`/admin/users/${u.data.id}`, { token: admin })).data;
  assert.equal(d.movements.length, 2);
  const minus = d.movements.find((m) => m.amount === -300);
  assert.equal(minus.note, 'Corrección');
  assert.equal(minus.by.fullName, 'Admin 3');
});

test('informe para PDF: pedidos y saldos del periodo', async () => {
  const admin = (await call('/auth/login', { method: 'POST', body: { identifier: 'admin3@test.com', password: 'adminadmin' } })).data.token;
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Madrid' }).format(new Date());
  for (const period of ['day', 'week', 'month', 'year']) {
    const r = await call(`/admin/report?period=${period}&date=${today}`, { token: admin });
    assert.equal(r.status, 200);
    assert.ok(r.data.orders.length > 0, `hay pedidos de hoy en ${period}`);
    assert.ok(r.data.users.length > 0);
    assert.ok(new Date(r.data.from) <= new Date() && new Date() < new Date(r.data.to));
  }
  // Un año sin actividad: sin pedidos, pero salen los usuarios con su saldo actual
  const old = await call('/admin/report?period=year&date=2001-05-05', { token: admin });
  assert.equal(old.data.orders.length, 0);
  assert.equal(old.data.summary.orders, 0);
  assert.ok(old.data.users.some((u) => u.balanceEurCents > 0));
  assert.equal((await call('/admin/report?period=quincena', { token: admin })).status, 400);
});

test('eventos: una sola entrada por persona y se libera al cancelar', async () => {
  const admin = (await call('/auth/login', { method: 'POST', body: { identifier: 'admin3@test.com', password: 'adminadmin' } })).data.token;
  const tomorrow = new Date(Date.now() + 864e5).toISOString();
  const ev = await call('/admin/events', { method: 'POST', token: admin, body: { name: 'Torneo de Commander', priceEurCents: 500, priceCoins: 500, stock: 2, startsAt: tomorrow, location: 'Tienda' } });
  assert.equal(ev.status, 201);
  assert.equal(ev.data.kind, 'entrada');
  // No sale en el catálogo pero sí en Eventos
  assert.equal((await call('/products?q=Commander')).data.total, 0);

  const reg = await call('/admin/users', { method: 'POST', token: admin, body: { fullName: 'Tina', email: 'tina@test.com', password: 'clave1234', balanceEurCents: 5000 } });
  const tina = (await call('/auth/login', { method: 'POST', body: { identifier: 'tina@test.com', password: 'clave1234' } })).data.token;
  assert.equal((await call('/orders', { method: 'POST', token: tina, body: { currency: 'EUR', items: [{ productId: ev.data._id, quantity: 2 }] } })).status, 400);
  const o1 = await call('/orders', { method: 'POST', token: tina, body: { currency: 'EUR', items: [{ productId: ev.data._id, quantity: 1 }] } });
  assert.equal(o1.status, 201);
  const again = await call('/orders', { method: 'POST', token: tina, body: { currency: 'EUR', items: [{ productId: ev.data._id, quantity: 1 }] } });
  assert.equal(again.status, 409);
  const list = (await call('/events', { token: tina })).data;
  assert.equal(list.find((e) => e._id === ev.data._id).owned, true);
  assert.equal((await call(`/admin/events/${ev.data._id}/attendees`, { token: admin })).data.length, 1);

  // Cancelar libera la entrada y la plaza
  await call(`/admin/orders/${o1.data._id}`, { method: 'PATCH', token: admin, body: { status: 'cancelado' } });
  assert.equal((await call('/events', { token: tina })).data.find((e) => e._id === ev.data._id).owned, false);
  assert.equal((await call('/orders', { method: 'POST', token: tina, body: { currency: 'EUR', items: [{ productId: ev.data._id, quantity: 1 }] } })).status, 201);
  assert.ok(reg.data.id);
});

test('apodo y etiquetas internas del cliente', async () => {
  const admin = (await call('/auth/login', { method: 'POST', body: { identifier: 'admin3@test.com', password: 'adminadmin' } })).data.token;
  const u = (await call('/admin/users?q=tina', { token: admin })).data[0];
  const upd = await call(`/admin/users/${u.id}`, { method: 'PATCH', token: admin, body: { adminAlias: 'Tina la de Commander', adminTags: ['Commander', 'jueves', 'commander'] } });
  assert.deepEqual(upd.data.adminTags, ['commander', 'jueves']);
  assert.equal((await call('/admin/users?q=la de commander', { token: admin })).data.length, 1);
  assert.equal((await call('/admin/users?q=jueves', { token: admin })).data.length, 1);
  // El cliente no ve sus etiquetas
  const tina = (await call('/auth/login', { method: 'POST', body: { identifier: 'tina@test.com', password: 'clave1234' } })).data.token;
  const me = (await call('/auth/me', { token: tina })).data.user;
  assert.equal(me.adminAlias, undefined);
  assert.equal(me.adminTags, undefined);
});

test('clientes premium', async () => {
  const admin = (await call('/auth/login', { method: 'POST', body: { identifier: 'admin3@test.com', password: 'adminadmin' } })).data.token;
  const u = await call('/admin/users', { method: 'POST', token: admin, body: { fullName: 'Pepa', email: 'pepa@test.com', password: 'clave1234', premium: true } });
  assert.equal(u.data.premium, true);
  const off = await call(`/admin/users/${u.data.id}`, { method: 'PATCH', token: admin, body: { premium: false } });
  assert.equal(off.data.premium, false);
  const pepa = (await call('/auth/login', { method: 'POST', body: { identifier: 'pepa@test.com', password: 'clave1234' } })).data;
  assert.equal(pepa.user.premium, false);
});

test('productos exclusivos premium', async () => {
  const admin = (await call('/auth/login', { method: 'POST', body: { identifier: 'admin3@test.com', password: 'adminadmin' } })).data.token;
  const p = await call('/admin/products', { method: 'POST', token: admin, body: { name: 'Playmat exclusivo', priceEurCents: 2000, premiumOnly: true } });
  assert.equal(p.data.premiumOnly, true);
  // No sale en el catálogo normal
  assert.equal((await call('/products?q=Playmat')).data.total, 0);

  await call('/admin/users', { method: 'POST', token: admin, body: { fullName: 'Normal', email: 'normal@test.com', password: 'clave1234' } });
  await call('/admin/users', { method: 'POST', token: admin, body: { fullName: 'Vip', email: 'vip@test.com', password: 'clave1234', premium: true } });
  const normal = (await call('/auth/login', { method: 'POST', body: { identifier: 'normal@test.com', password: 'clave1234' } })).data.token;
  const vip = (await call('/auth/login', { method: 'POST', body: { identifier: 'vip@test.com', password: 'clave1234' } })).data.token;

  assert.equal((await call('/products/premium', { token: normal })).status, 403);
  assert.equal((await call('/products/premium', { token: vip })).data.total, 1);
  assert.equal((await call('/products/premium', { token: admin })).status, 403); // solo premium, también para el admin

  const items = [{ productId: p.data._id, quantity: 1 }];
  assert.equal((await call('/orders', { method: 'POST', token: normal, body: { currency: 'EUR', items } })).status, 403);
  assert.equal((await call('/orders', { method: 'POST', token: vip, body: { currency: 'EUR', items } })).status, 201);
});

test('comprar premium: 15 € y 1 mes', async () => {
  const admin = (await call('/auth/login', { method: 'POST', body: { identifier: 'admin3@test.com', password: 'adminadmin' } })).data.token;
  // Con saldo: se paga y se activa al momento
  await call('/admin/users', { method: 'POST', token: admin, body: { fullName: 'Rica', email: 'rica@test.com', password: 'clave1234', balanceEurCents: 2000 } });
  const rica = (await call('/auth/login', { method: 'POST', body: { identifier: 'rica@test.com', password: 'clave1234' } })).data.token;
  assert.equal((await call('/premium', { token: rica })).data.priceEurCents, 1500);
  const buy = await call('/premium/buy', { method: 'POST', token: rica });
  assert.equal(buy.status, 201);
  assert.equal(buy.data.order.status, 'pagado');
  assert.equal(buy.data.user.premium, true);
  assert.equal(buy.data.user.balanceEurCents, 500);
  const days = (new Date(buy.data.user.premiumUntil) - Date.now()) / 864e5;
  assert.ok(days > 27 && days < 32);
  assert.equal((await call('/products/premium', { token: rica })).status, 200);
  // La suscripción no se puede comprar desde el carrito
  assert.equal((await call('/orders', { method: 'POST', token: rica, body: { currency: 'EUR', items: [{ productId: buy.data.order.items[0].product, quantity: 1 }] } })).status, 400);
  // Cancelar el pedido quita el premium
  await call(`/admin/orders/${buy.data.order._id}`, { method: 'PATCH', token: admin, body: { status: 'cancelado' } });
  assert.equal((await call('/auth/me', { token: rica })).data.user.premium, false);

  // Sin saldo: pedido pendiente; al pagarlo en tienda se activa
  await call('/admin/users', { method: 'POST', token: admin, body: { fullName: 'Pobre', email: 'pobre@test.com', password: 'clave1234' } });
  const pobre = (await call('/auth/login', { method: 'POST', body: { identifier: 'pobre@test.com', password: 'clave1234' } })).data.token;
  const p1 = await call('/premium/buy', { method: 'POST', token: pobre });
  assert.equal(p1.data.order.status, 'sin_pagar');
  assert.equal(p1.data.user.premium, false);
  assert.equal((await call('/premium/buy', { method: 'POST', token: pobre })).status, 409);
  assert.ok((await call('/premium', { token: pobre })).data.pendingOrder);
  await call(`/admin/orders/${p1.data.order._id}`, { method: 'PATCH', token: admin, body: { status: 'pagado' } });
  const me = (await call('/auth/me', { token: pobre })).data.user;
  assert.equal(me.premium, true);
  assert.ok(me.premiumUntil);

  // Caducado: deja de ser premium
  const u = await User.findOne({ email: 'pobre@test.com' });
  u.premiumUntil = new Date(Date.now() - 1000);
  await u.save();
  assert.equal((await call('/auth/me', { token: pobre })).data.user.premium, false);
  assert.equal((await call('/products/premium', { token: pobre })).status, 403);
});

test('etiqueta automática premium en el buscador de usuarios', async () => {
  const admin = (await call('/auth/login', { method: 'POST', body: { identifier: 'admin3@test.com', password: 'adminadmin' } })).data.token;
  const u = await call('/admin/users', { method: 'POST', token: admin, body: { fullName: 'Zeta Vip', email: 'zeta@test.com', password: 'clave1234', premium: true, adminTags: ['premium', 'jueves'] } });
  assert.deepEqual(u.data.adminTags, ['jueves']); // «premium» no se guarda a mano
  const found = (await call('/admin/users?q=premium', { token: admin })).data;
  assert.ok(found.some((x) => x.email === 'zeta@test.com'));
  assert.ok(found.every((x) => x.premium));
  assert.ok((await call('/admin/users?q=%23premiun', { token: admin })).data.some((x) => x.email === 'zeta@test.com'));
  // Si caduca, deja de salir
  await call(`/admin/users/${u.data.id}`, { method: 'PATCH', token: admin, body: { premiumUntil: new Date(Date.now() - 1000).toISOString() } });
  assert.ok(!(await call('/admin/users?q=premium', { token: admin })).data.some((x) => x.email === 'zeta@test.com'));
});

test('cupón premium: 6 € en una entrada, uno por periodo y nuevo al renovar', async () => {
  const admin = (await call('/auth/login', { method: 'POST', body: { identifier: 'admin3@test.com', password: 'adminadmin' } })).data.token;
  const soon = new Date(Date.now() + 864e5).toISOString();
  const cara = (await call('/admin/events', { method: 'POST', token: admin, body: { name: 'Gran torneo', priceEurCents: 1000, priceCoins: 1000, startsAt: soon } })).data;
  const barata = (await call('/admin/events', { method: 'POST', token: admin, body: { name: 'Quedada', priceEurCents: 400, priceCoins: 400, startsAt: soon } })).data;

  await call('/admin/users', { method: 'POST', token: admin, body: { fullName: 'Cupi', email: 'cupi@test.com', password: 'clave1234', balanceEurCents: 10000 } });
  const cupi = (await call('/auth/login', { method: 'POST', body: { identifier: 'cupi@test.com', password: 'clave1234' } })).data.token;
  // Sin premium no hay cupón
  assert.equal((await call('/auth/me', { token: cupi })).data.user.coupon, null);
  assert.equal((await call('/orders', { method: 'POST', token: cupi, body: { currency: 'EUR', useCoupon: true, items: [{ productId: cara._id, quantity: 1 }] } })).status, 400);

  // Compra premium → cupón de 6 €
  await call('/premium/buy', { method: 'POST', token: cupi });
  const c1 = (await call('/auth/me', { token: cupi })).data.user.coupon;
  assert.equal(c1.valueCents, 600);
  assert.equal(c1.available, true);
  assert.match(c1.code, /^PREM-/);

  // No vale para productos normales
  const prod = (await call('/admin/products', { method: 'POST', token: admin, body: { name: 'Dado', priceEurCents: 200 } })).data;
  assert.equal((await call('/orders', { method: 'POST', token: cupi, body: { currency: 'EUR', useCoupon: true, items: [{ productId: prod._id, quantity: 1 }] } })).status, 400);

  // Se aplica a la entrada más cara: 10 € - 6 € = 4 € (+ 4 € de la barata = 8 €)
  const o = await call('/orders', { method: 'POST', token: cupi, body: { currency: 'EUR', useCoupon: true, items: [{ productId: cara._id, quantity: 1 }, { productId: barata._id, quantity: 1 }] } });
  assert.equal(o.status, 201);
  assert.equal(o.data.total, 800);
  assert.equal(o.data.discount.amount, 600);
  assert.equal((await call('/auth/me', { token: cupi })).data.user.coupon.available, false);
  // Ya usado
  const ev3 = (await call('/admin/events', { method: 'POST', token: admin, body: { name: 'Otra', priceEurCents: 500, startsAt: soon } })).data;
  assert.equal((await call('/orders', { method: 'POST', token: cupi, body: { currency: 'EUR', useCoupon: true, items: [{ productId: ev3._id, quantity: 1 }] } })).status, 400);

  // Cancelar el pedido devuelve el cupón
  await call(`/admin/orders/${o.data._id}`, { method: 'PATCH', token: admin, body: { status: 'cancelado' } });
  assert.equal((await call('/auth/me', { token: cupi })).data.user.coupon.available, true);

  // Entrada de 4 €: el descuento es 4 €, no 6 €
  const o2 = await call('/orders', { method: 'POST', token: cupi, body: { currency: 'EUR', useCoupon: true, items: [{ productId: barata._id, quantity: 1 }] } });
  assert.equal(o2.data.total, 0);
  assert.equal(o2.data.discount.amount, 400);

  // Renovar → cupón nuevo y disponible, con otro código
  await call('/premium/buy', { method: 'POST', token: cupi });
  const c2 = (await call('/auth/me', { token: cupi })).data.user.coupon;
  assert.notEqual(c2.code, c1.code);
  assert.equal(c2.available, true);
});

test('aviso al admin cuando un premium reserva un producto premium', async () => {
  const admin = (await call('/auth/login', { method: 'POST', body: { identifier: 'admin3@test.com', password: 'adminadmin' } })).data.token;
  const before = (await call('/admin/notifications', { token: admin })).data;
  const last = before.items[0]?._id;
  const excl = (await call('/admin/products', { method: 'POST', token: admin, body: { name: 'Carpeta dorada', priceEurCents: 1500, premiumOnly: true } })).data;
  const normal = (await call('/admin/products', { method: 'POST', token: admin, body: { name: 'Lápiz', priceEurCents: 100 } })).data;
  await call('/admin/users', { method: 'POST', token: admin, body: { fullName: 'Avisa Vip', email: 'avisa@test.com', password: 'clave1234', premium: true } });
  const vip = (await call('/auth/login', { method: 'POST', body: { identifier: 'avisa@test.com', password: 'clave1234' } })).data.token;

  // Producto normal: sin aviso
  await call('/orders', { method: 'POST', token: vip, body: { currency: 'EUR', items: [{ productId: normal._id, quantity: 1 }] } });
  assert.equal((await call(`/admin/notifications${last ? `?after=${last}` : ''}`, { token: admin })).data.items.length, 0);

  // Producto premium: aviso
  const o = await call('/orders', { method: 'POST', token: vip, body: { currency: 'EUR', items: [{ productId: excl._id, quantity: 2 }] } });
  const now = (await call(`/admin/notifications${last ? `?after=${last}` : ''}`, { token: admin })).data;
  assert.equal(now.items.length, 1);
  assert.match(now.items[0].title, /Avisa Vip/);
  assert.match(now.items[0].body, /2× Carpeta dorada/);
  assert.equal(now.items[0].orderCode, o.data.code);
  assert.ok(now.unread >= 1);
  const read = await call('/admin/notifications/read', { method: 'POST', token: admin, body: {} });
  assert.equal(read.data.unread, 0);
  // Un cliente no puede ver los avisos
  assert.equal((await call('/admin/notifications', { token: vip })).status, 403);
});
