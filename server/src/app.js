const express = require('express');
const cors = require('cors');
const helmet = require('helmet');

const authRoutes = require('./routes/auth');
const productRoutes = require('./routes/products');
const orderRoutes = require('./routes/orders');
const adminRoutes = require('./routes/admin');
const eventRoutes = require('./routes/events');
const premiumRoutes = require('./routes/premium');
const { allowedOrigins } = require('./utils/origins');

function createApp() {
  const app = express();

  // En Render (y casi cualquier hosting) la app va detrás de un proxy: así Express ve la IP
  // real del cliente y el límite de intentos de login no se comparte entre todos los usuarios.
  app.set('trust proxy', Number(process.env.TRUST_PROXY ?? 1));

  // Orígenes permitidos (CLIENT_URL, separados por comas)
  const origins = allowedOrigins();
  if (process.env.NODE_ENV !== 'test') console.log('🌐 CORS permitido para:', origins.join(', '));
  app.use(helmet());
  app.use(cors({ origin: origins }));
  app.use(express.json({ limit: '5mb' })); // 5 MB: importaciones de cientos de productos

  app.get('/api/health', (req, res) => res.json({ ok: true, name: 'ChikakuShop' }));
  app.use('/api/auth', authRoutes);
  app.use('/api/products', productRoutes);
  app.use('/api/orders', orderRoutes);
  app.use('/api/events', eventRoutes);
  app.use('/api/premium', premiumRoutes);
  app.use('/api/admin', adminRoutes);

  app.use((req, res) => res.status(404).json({ error: 'Ruta no encontrada' }));

  // Manejador de errores central (Express 5 captura los errores de funciones async)
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err.status) return res.status(err.status).json({ error: err.message });
    // Subida de fotos (multer)
    if (err.name === 'MulterError') {
      if (err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'La foto pesa demasiado (máximo 15 MB)' });
      return res.status(400).json({ error: `No se pudo leer el archivo: ${err.message}` });
    }
    if (err.name === 'ValidationError') {
      return res.status(400).json({ error: Object.values(err.errors).map((e) => e.message).join('. ') });
    }
    if (err.name === 'CastError') return res.status(400).json({ error: 'Dato no válido' });
    if (err.code === 11000) {
      const field = Object.keys(err.keyPattern || {})[0];
      if (field === 'barcode' || field === 'extraBarcodes') return res.status(409).json({ error: 'Ya hay otro producto con ese código de barras' });
      const names = { email: 'correo electrónico' };
      return res.status(409).json({ error: `Ya existe una cuenta con ese ${names[field] || field}` });
    }
    console.error(err);
    return res.status(500).json({ error: 'Error interno del servidor' });
  });

  return app;
}

module.exports = { createApp };
