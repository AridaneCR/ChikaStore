const mongoose = require('mongoose');

// Avisos para el administrador (p. ej. un premium ha reservado un producto exclusivo)
const notificationSchema = new mongoose.Schema(
  {
    type: { type: String, required: true }, // 'premium_order'
    title: { type: String, required: true, maxlength: 200 },
    body: { type: String, default: '', maxlength: 500 },
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    order: { type: mongoose.Schema.Types.ObjectId, ref: 'Order', default: null },
    orderCode: { type: String, default: '' },
    readAt: { type: Date, default: null },
  },
  { timestamps: true }
);

notificationSchema.index({ createdAt: -1 });
notificationSchema.index({ readAt: 1 });

module.exports = mongoose.model('Notification', notificationSchema);
