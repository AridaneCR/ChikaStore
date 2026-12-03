import { useEffect, useState } from 'react';
import { api } from '../api';
import CardArt from '../components/CardArt';
import Icon, { Coin } from '../components/Icon';
import { CodePill, Empty, Modal, PremiumStar, StatusBadge } from '../components/ui';
import { useAuth } from '../context/AuthContext';
import { useCart } from '../context/CartContext';
import { navigate } from '../router';
import { acceptsCoins, formatCoins, formatEur, formatEventDate, formatPrice, orderNo } from '../utils/format';

export default function Cart() {
  const { lines, setQty, clear, totals } = useCart();
  const { user, refresh } = useAuth();
  // Productos que solo se venden en euros: si hay alguno, no se puede pagar con CHIKACOINS
  const euroOnly = lines.filter((l) => !acceptsCoins(l.product));
  // Pagar con CHIKACOINS: solo clientes premium y si todo el carrito acepta CC
  const isPremium = Boolean(user?.premium);
  const coinsAllowed = isPremium && euroOnly.length === 0;
  const [currency, setCurrency] = useState(coinsAllowed ? 'COINS' : 'EUR');
  useEffect(() => {
    if (!coinsAllowed && currency === 'COINS') setCurrency('EUR');
  }, [coinsAllowed, currency]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(null);
  // Aviso de entradas no reembolsables antes de pagar
  const [confirmTickets, setConfirmTickets] = useState(false);
  const [accepted, setAccepted] = useState(false);
  // Cupón premium (6 € en una entrada): marcado por defecto si se puede usar
  const [useCoupon, setUseCoupon] = useState(true);

  if (!lines.length && !done) {
    return (
      <div className="page">
        <nav className="crumbs"><a href="#/">Tienda</a><span>/</span>Carrito</nav>
        <Empty icon="cart" title="Tu carrito está vacío"><a href="#/productos">Ver productos</a></Empty>
      </div>
    );
  }

  const coins = currency === 'COINS';
  const subtotal = coins ? totals.coins : totals.eurCents;
  // El cupón se aplica a la entrada más cara del carrito, hasta su valor (1 € = 100 CC)
  const couponTickets = lines.filter((l) => l.product.kind === 'entrada');
  const bestTicketPrice = Math.max(0, ...couponTickets.map((l) => (coins ? l.product.priceCoins : l.product.priceEurCents) || 0));
  const canUseCoupon = Boolean(user?.coupon?.available) && bestTicketPrice > 0;
  const couponOn = canUseCoupon && useCoupon;
  const discount = couponOn ? Math.min(user.coupon.valueCents, bestTicketPrice) : 0;
  const total = subtotal - discount;
  // Importe de cada forma de pago ya con el cupón (el cupón vale lo mismo en € y en CC)
  const ticketPrice = (field) => Math.max(0, ...couponTickets.map((l) => l.product[field] || 0));
  const couponFor = (field) => (canUseCoupon && useCoupon ? Math.min(user.coupon.valueCents, ticketPrice(field)) : 0);
  const coinsTotal = totals.coins - couponFor('priceCoins');
  const eurTotal = totals.eurCents - couponFor('priceEurCents');
  const balance = coins ? user.balanceCoins : user.balanceEurCents;
  const enough = balance >= total;
  const willBePaid = enough; // COINS sin saldo no deja comprar; EUR sin saldo queda pendiente
  const fmt = (v) => formatPrice(v, currency);

  const tickets = lines.filter((l) => l.product.kind === 'entrada');
  const startCheckout = () => {
    if (tickets.length) {
      setAccepted(false);
      setConfirmTickets(true);
    } else {
      checkout();
    }
  };

  const checkout = async () => {
    setConfirmTickets(false);
    setBusy(true);
    setError('');
    try {
      const order = await api('/orders', {
        method: 'POST',
        body: { currency, useCoupon: couponOn, items: lines.map((l) => ({ productId: l.product._id, quantity: l.quantity })) },
      });
      clear();
      await refresh();
      setDone(order);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page page-mid">
      <nav className="crumbs"><a href="#/">Tienda</a><span>/</span>Carrito</nav>
      <h1 className="page-title">Tu carrito <small>({totals.count} {totals.count === 1 ? 'artículo' : 'artículos'})</small></h1>

      <div className="cart-layout">
        <div className="cart-lines">
          {lines.map(({ product, quantity }) => (
            <div key={product._id} className="card cart-line">
              <div className="cart-thumb"><CardArt product={product} size={26} /></div>
              <div className="cart-info">
                <strong>{product.kind === 'entrada' && <Icon name="ticket" size={14} className="red" />} {product.name}</strong>
                {product.kind === 'entrada' && product.event?.startsAt && <small className="ticket-when">Entrada · {formatEventDate(product.event.startsAt)}</small>}
                <small>{formatEur(product.priceEurCents)}{acceptsCoins(product) ? ` · ${formatCoins(product.priceCoins)} CC` : ' · solo en €'} / ud.</small>
              </div>
              <div className="stepper">
                <button onClick={() => setQty(product._id, quantity - 1)} aria-label="Quitar uno">−</button>
                <span>{quantity}</span>
                <button onClick={() => setQty(product._id, quantity + 1)} aria-label="Añadir uno" disabled={product.kind === 'entrada'} title={product.kind === 'entrada' ? 'Una entrada por persona' : undefined}>+</button>
              </div>
              <strong className="cart-line-total">{fmt((coins ? product.priceCoins : product.priceEurCents) * quantity)}</strong>
              <button className="icon-btn ghost" onClick={() => setQty(product._id, 0)} aria-label={`Eliminar ${product.name}`}><Icon name="trash" size={18} /></button>
            </div>
          ))}
          <div className="notice notice-warn"><Icon name="store" size={18} /> Los pedidos se recogen en la tienda física. Te daremos un código para recogerlo.</div>
        </div>

        <aside className="card checkout">
          <h2>¿Cómo quieres pagar?</h2>

          <label className={`pay-option${coins ? ' selected' : ''}${coinsAllowed ? '' : ' disabled'}`}>
            <input type="radio" name="cur" checked={coins} disabled={!coinsAllowed} onChange={() => setCurrency('COINS')} />
            <span className="pay-head"><Coin size={16} /> CHIKACOINS</span>
            <span className="pay-total cc">{coinsAllowed ? formatCoins(coinsTotal) : '—'}</span>
            <small>
              {!isPremium
                ? <>Solo para clientes <strong>premium</strong> <PremiumStar user={{ premium: true }} size={13} />. Pregunta en la tienda cómo serlo.</>
                : !coinsAllowed
                ? <>No disponible: {euroOnly.map((l) => `«${l.product.name}»`).join(', ')} {euroOnly.length === 1 ? 'solo se vende' : 'solo se venden'} en euros.</>
                : user.balanceCoins >= coinsTotal
                ? <>Se descuenta de tu saldo. El pedido queda <strong className="green">pagado</strong> al instante.</>
                : <>No te llega el saldo: te faltan <strong>{formatCoins(coinsTotal - user.balanceCoins)} CC</strong>.</>}
            </small>
          </label>

          <label className={`pay-option${!coins ? ' selected' : ''}`}>
            <input type="radio" name="cur" checked={!coins} onChange={() => setCurrency('EUR')} />
            <span className="pay-head"><Icon name="wallet" size={16} className="blue" /> EUROS</span>
            <span className="pay-total">{formatEur(eurTotal)}</span>
            <small>
              {user.balanceEurCents >= eurTotal ? 'Se descuenta de tu saldo en €' : 'Pagas al recoger en tienda'} y ganas{' '}
              <strong className="cc">+{formatCoins(eurTotal)} CC</strong>.
            </small>
          </label>

          {canUseCoupon && (
            <label className="coupon-apply">
              <input type="checkbox" checked={useCoupon} onChange={(e) => setUseCoupon(e.target.checked)} />
              <span>
                <strong><PremiumStar user={{ premium: true }} size={14} /> Usar mi cupón premium</strong>
                <small>−{fmt(Math.min(user.coupon.valueCents, bestTicketPrice))} en la entrada · <span className="mono">{user.coupon.code}</span></small>
              </span>
            </label>
          )}

          <dl className="summary">
            <div><dt>Subtotal</dt><dd>{fmt(subtotal)}</dd></div>
            {discount > 0 && <div className="discount-row"><dt>Cupón premium</dt><dd>−{fmt(discount)}</dd></div>}
            <div><dt>Estado del pedido</dt><dd><StatusBadge status={willBePaid ? 'pagado' : 'sin_pagar'} user /></dd></div>
            <div><dt>Saldo tras la compra</dt><dd>{enough ? fmt(balance - total) : fmt(balance)}</dd></div>
          </dl>
          <div className="summary-total"><span>Total</span><strong>{fmt(total)}</strong></div>

          {error && <div className="alert">{error}</div>}

          <button className="btn btn-primary btn-lg btn-block" disabled={busy || (coins && !enough)} onClick={startCheckout}>
            {busy ? 'Procesando…' : coins ? 'Pagar con CHIKACOINS' : enough ? 'Pagar con saldo en €' : 'Reservar y pagar en tienda'}
          </button>
        </aside>
      </div>

      {confirmTickets && (
        <Modal title="Antes de comprar tu entrada" onClose={() => setConfirmTickets(false)}>
          <div className="form ticket-confirm">
            <ul className="ticket-confirm-list">
              {tickets.map(({ product }) => (
                <li key={product._id}><Icon name="ticket" size={16} className="red" /> <strong>{product.name}</strong>{product.event?.startsAt && <span className="muted"> · {formatEventDate(product.event.startsAt)}</span>}</li>
              ))}
            </ul>
            <div className="notice notice-warn">
              <Icon name="ticket" size={18} />
              <span>Las entradas <strong>no son reembolsables</strong>. Si no puedes asistir al evento, <strong>no se devuelve el dinero</strong> ni las CHIKACOINS.</span>
            </div>
            <label className="check"><input type="checkbox" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} /> Lo entiendo y acepto que la entrada no tiene devolución</label>
            <div className="form-actions">
              <button type="button" className="btn btn-light" onClick={() => setConfirmTickets(false)}>Volver</button>
              <button type="button" className="btn btn-primary" disabled={!accepted || busy} onClick={checkout}>Confirmar compra</button>
            </div>
          </div>
        </Modal>
      )}

      {done && (
        <Modal title="¡Pedido realizado!" onClose={() => navigate('/pedidos')}>
          <div className="order-done">
            <span className="done-icon"><Icon name="check" size={28} stroke={2.4} /></span>
            <p className="muted">Pedido {orderNo(done.orderNumber)}</p>
            <div className="order-code-big"><CodePill code={done.code} /></div>
            <p>
              {done.status === 'pagado'
                ? 'Está pagado. Enseña este código en la tienda para recogerlo.'
                : 'Está pendiente de pago. Ve a la tienda con este código para pagarlo y recogerlo.'}
            </p>
            {done.coinsEarned > 0 && <p className="earned"><Coin size={14} /> +{formatCoins(done.coinsEarned)} CHIKACOINS ganadas</p>}
            <button className="btn btn-primary btn-block" onClick={() => navigate('/pedidos')}>Ver mis pedidos</button>
          </div>
        </Modal>
      )}
    </div>
  );
}
