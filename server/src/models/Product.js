const mongoose = require('mongoose');
const { normalizeBarcode, isValidBarcode } = require('../utils/barcode');

const CATEGORIES = [
  'Sobres',
  'Fundas',
  'Accesorios TCG',
  'Bebidas',
  'Snacks',
  'Juegos de mesa',
  'Dados',
  'Merchandising',
  'Otros',
];
const TAGS = ['nuevo', 'destacado', 'oferta'];

const productSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    // Descripción corta que aparece bajo el nombre (ej. "100 fundas", "Lata")
    description: { type: String, default: '', maxlength: 300 },
    category: { type: String, enum: CATEGORIES, default: 'Otros' },
    tags: { type: [{ type: String, enum: TAGS }], default: [] },
    imageUrl: { type: String, default: '' },
    // Código de barras (EAN-13 del fabricante o uno interno generado por la tienda). Opcional y único.
    barcode: {
      type: String,
      default: undefined,
      set: normalizeBarcode,
      validate: { validator: (v) => v == null || isValidBarcode(v), message: 'Código de barras no válido' },
    },
    // Más códigos que llevan al mismo producto (p. ej. cada sabor de una bebida)
    extraBarcodes: {
      type: [String],
      default: [],
      set: (list) => [...new Set((list || []).map(normalizeBarcode).filter(Boolean))],
      validate: { validator: (list) => list.every(isValidBarcode), message: 'Algún código adicional no es válido' },
    },
    // Los dos precios los elige el admin de forma independiente
    priceEurCents: { type: Number, required: true, min: 0 },
    // Si está desactivado, el producto solo se vende en euros (se ignora priceCoins)
    coinsEnabled: { type: Boolean, default: true },
    priceCoins: { type: Number, default: 0, min: 0 },
    // null = sin control de stock (en las entradas: aforo que queda)
    stock: { type: Number, default: null, min: 0 },
    // 'entrada' = entrada para un evento: no sale en el catálogo, sino en Eventos, y solo se
    // puede comprar una por persona
    kind: { type: String, enum: ['producto', 'entrada', 'premium'], default: 'producto' },
    event: {
      type: new mongoose.Schema(
        {
          startsAt: { type: Date, required: true },
          endsAt: { type: Date, default: null },
          location: { type: String, default: '', trim: true, maxlength: 160 },
          details: { type: String, default: '', maxlength: 4000 },
        },
        { _id: false }
      ),
      default: undefined,
    },
    active: { type: Boolean, default: true },
    // Exclusivo para clientes premium: sale solo en la pestaña Premium y solo ellos pueden comprarlo
    premiumOnly: { type: Boolean, default: false },
  },
  { timestamps: true }
);

productSchema.index({ active: 1, category: 1 });
productSchema.index({ active: 1, tags: 1 });
productSchema.index({ kind: 1, 'event.startsAt': 1 });
productSchema.index({ barcode: 1 }, { unique: true, partialFilterExpression: { barcode: { $type: 'string' } } });
productSchema.index({ extraBarcodes: 1 }, { unique: true, partialFilterExpression: { 'extraBarcodes.0': { $exists: true } } });

module.exports = mongoose.model('Product', productSchema);
module.exports.CATEGORIES = CATEGORIES;
module.exports.TAGS = TAGS;
