const mongoose = require('mongoose');

const userSchema = new mongoose.Schema(
  {
    fullName: { type: String, required: true, trim: true, maxlength: 120 },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      match: [/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'Correo electrónico no válido'],
    },
    // Sin contraseña si la cuenta se creó con Google o Discord (puede crear una con «¿Olvidaste tu contraseña?»)
    password: { type: String, select: false },
    // Sube al cambiar la contraseña: invalida las sesiones abiertas antes
    tokenVersion: { type: Number, default: 0 },
    // Recuperación de contraseña: solo se guarda el hash del enlace
    resetTokenHash: { type: String, select: false },
    resetTokenExpires: { type: Date, select: false },
    // Solo para el admin: apodo y etiquetas para encontrar rápido al cliente (no los ve el cliente)
    adminAlias: { type: String, default: '', trim: true, maxlength: 80 },
    adminTags: {
      type: [String],
      default: [],
      // «premium» no se guarda a mano: es automática según el premium activo (ver toAdmin)
      set: (list) => [...new Set((list || []).map((t) => String(t).trim().replace(/^#/, '').toLowerCase()).filter((t) => t && t !== 'premium'))].slice(0, 20),
    },
    // Login social
    googleId: { type: String },
    discordId: { type: String },
    role: { type: String, enum: ['user', 'admin'], default: 'user' },
    balanceEurCents: { type: Number, default: 0, min: 0 },
    balanceCoins: { type: Number, default: 0, min: 0 },
    active: { type: Boolean, default: true },
    // Cliente premium (estrella junto al nombre). Lo marca el admin o se compra (1 mes).
    // premiumUntil = fecha en la que caduca; null = sin caducidad (puesto a mano por el admin)
    premium: { type: Boolean, default: false },
    premiumUntil: { type: Date, default: null },
    // Cupón premium: 1 por periodo de premium, para una entrada de evento (hasta 6 €).
    // Se sustituye por uno nuevo cada vez que se renueva el premium.
    coupon: {
      type: new mongoose.Schema(
        {
          code: { type: String, required: true },
          valueCents: { type: Number, required: true, min: 0 },
          issuedAt: { type: Date, default: Date.now },
          expiresAt: { type: Date, default: null }, // fin del premium con el que se dio (null = sin caducidad)
          usedAt: { type: Date, default: null },
          order: { type: mongoose.Schema.Types.ObjectId, ref: 'Order', default: null },
        },
        { _id: false }
      ),
      default: null,
    },
  },
  { timestamps: true }
);

userSchema.index({ googleId: 1 }, { unique: true, partialFilterExpression: { googleId: { $type: 'string' } } });
userSchema.index({ discordId: 1 }, { unique: true, partialFilterExpression: { discordId: { $type: 'string' } } });
userSchema.index({ resetTokenHash: 1 }, { sparse: true });

// ¿Puede usar ahora su cupón? (premium activo, sin usar y sin caducar)
userSchema.methods.couponAvailable = function couponAvailable() {
  const c = this.coupon;
  return Boolean(c && !c.usedAt && this.isPremium() && (!c.expiresAt || c.expiresAt > new Date()));
};

// ¿Es premium ahora mismo? (marcado y sin caducar)
userSchema.methods.isPremium = function isPremium() {
  return Boolean(this.premium) && (!this.premiumUntil || this.premiumUntil > new Date());
};

userSchema.methods.toPublic = function toPublic() {
  return {
    id: this._id,
    fullName: this.fullName,
    email: this.email,
    role: this.role,
    balanceEurCents: this.balanceEurCents,
    balanceCoins: this.balanceCoins,
    active: this.active,
    premium: this.isPremium(),
    premiumUntil: this.premium ? this.premiumUntil || null : null,
    coupon: this.coupon
      ? {
        code: this.coupon.code,
        valueCents: this.coupon.valueCents,
        expiresAt: this.coupon.expiresAt || null,
        usedAt: this.coupon.usedAt || null,
        available: this.couponAvailable(),
      }
      : null,
    linked: { google: Boolean(this.googleId), discord: Boolean(this.discordId) },
    createdAt: this.createdAt,
  };
};

// Lo mismo que toPublic más los datos internos que solo ve el admin
userSchema.methods.toAdmin = function toAdmin() {
  return {
    ...this.toPublic(),
    premiumFlag: Boolean(this.premium), // casilla del admin (aunque haya caducado)
    premiumUntil: this.premiumUntil || null,
    adminAlias: this.adminAlias || '',
    adminTags: this.adminTags || [],
  };
};

module.exports = mongoose.model('User', userSchema);
