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
      set: (list) => [...new Set((list || []).map((t) => String(t).trim().toLowerCase()).filter(Boolean))].slice(0, 20),
    },
    // Login social
    googleId: { type: String },
    discordId: { type: String },
    role: { type: String, enum: ['user', 'admin'], default: 'user' },
    balanceEurCents: { type: Number, default: 0, min: 0 },
    balanceCoins: { type: Number, default: 0, min: 0 },
    active: { type: Boolean, default: true },
    // Cliente premium: lo marca el admin; sale una estrella junto a su nombre
    premium: { type: Boolean, default: false },
  },
  { timestamps: true }
);

userSchema.index({ googleId: 1 }, { unique: true, partialFilterExpression: { googleId: { $type: 'string' } } });
userSchema.index({ discordId: 1 }, { unique: true, partialFilterExpression: { discordId: { $type: 'string' } } });
userSchema.index({ resetTokenHash: 1 }, { sparse: true });

userSchema.methods.toPublic = function toPublic() {
  return {
    id: this._id,
    fullName: this.fullName,
    email: this.email,
    role: this.role,
    balanceEurCents: this.balanceEurCents,
    balanceCoins: this.balanceCoins,
    active: this.active,
    premium: Boolean(this.premium),
    linked: { google: Boolean(this.googleId), discord: Boolean(this.discordId) },
    createdAt: this.createdAt,
  };
};

// Lo mismo que toPublic más los datos internos que solo ve el admin
userSchema.methods.toAdmin = function toAdmin() {
  return { ...this.toPublic(), adminAlias: this.adminAlias || '', adminTags: this.adminTags || [] };
};

module.exports = mongoose.model('User', userSchema);
