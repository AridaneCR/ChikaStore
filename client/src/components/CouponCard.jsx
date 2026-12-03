import { formatEur } from '../utils/format';
import { PremiumStar } from './ui';

const date = (d) => new Date(d).toLocaleDateString('es-ES', { day: 'numeric', month: 'long', year: 'numeric' });

// Cupón premium del cliente: 6 € de descuento en una entrada de evento
export default function CouponCard({ coupon, compact = false }) {
  if (!coupon) return null;
  const used = Boolean(coupon.usedAt);
  const expired = !used && !coupon.available;
  return (
    <div className={`coupon-card${coupon.available ? '' : ' used'}${compact ? ' compact' : ''}`}>
      <PremiumStar user={{ premium: true }} size={26} />
      <span className="coupon-value">{used || expired ? '—' : `−${formatEur(coupon.valueCents)}`}</span>
      <span className="coupon-info">
        <strong>Cupón premium · <span className="mono">{coupon.code}</span></strong>
        <small>
          {used
            ? `Usado el ${date(coupon.usedAt)}. Tendrás uno nuevo al renovar el premium.`
            : expired
              ? 'Caducado. Tendrás uno nuevo al renovar el premium.'
              : `Hasta ${formatEur(coupon.valueCents)} de descuento en una entrada de evento${coupon.expiresAt ? ` · válido hasta el ${date(coupon.expiresAt)}` : ''}. Se aplica en el carrito.`}
        </small>
      </span>
    </div>
  );
}
