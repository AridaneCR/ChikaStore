import { useCallback, useEffect, useState } from 'react';
import { api, qs } from '../api';
import Icon, { Coin } from '../components/Icon';
import CouponCard from '../components/CouponCard';
import ProductCard from '../components/ProductCard';
import { CodePill, Empty, Modal, PremiumStar, Spinner } from '../components/ui';
import { useAuth } from '../context/AuthContext';
import { formatEur } from '../utils/format';
import { useAddToCart } from './Shop';

const longDate = (d) => new Date(d).toLocaleDateString('es-ES', { day: 'numeric', month: 'long', year: 'numeric' });
const addMonths = (date, n) => {
  const d = new Date(date);
  const day = d.getDate();
  d.setMonth(d.getMonth() + n);
  if (d.getDate() < day) d.setDate(0);
  return d;
};

// Ventana para comprar o renovar 1 mes de premium
function BuyPremium({ info, onClose, onDone }) {
  const { user } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const price = info.priceEurCents;
  const withBalance = user.balanceEurCents >= price;
  const renewing = info.active && info.until;
  const newUntil = addMonths(renewing ? info.until : new Date(), info.months);

  const buy = async () => {
    setBusy(true);
    setError('');
    try {
      const res = await api('/premium/buy', { method: 'POST' });
      onDone(res);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  return (
    <Modal title={renewing ? 'Renovar premium' : 'Hazte premium'} onClose={onClose}>
      <div className="form">
        <div className="premium-offer">
          <PremiumStar user={{ premium: true }} size={28} />
          <div><strong>{info.months} mes de premium</strong><span>{formatEur(price)}</span></div>
        </div>
        {withBalance ? (
          <p>Se descontarán <strong>{formatEur(price)}</strong> de tu saldo en euros y el premium {renewing ? 'se alarga' : 'se activa al momento'} hasta el <strong>{longDate(newUntil)}</strong>.</p>
        ) : (
          <p>Se crea un pedido de <strong>{formatEur(price)}</strong> que pagas en la tienda. El premium se activa cuando lo pagues y dura <strong>{info.months} mes</strong> desde ese día.</p>
        )}
        {error && <div className="alert">{error}</div>}
        <div className="form-actions">
          <button type="button" className="btn btn-light" onClick={onClose}>Cancelar</button>
          <button type="button" className="btn btn-premium" disabled={busy} onClick={buy}>
            {busy ? 'Un momento…' : withBalance ? `Pagar ${formatEur(price)} con mi saldo` : 'Reservar y pagar en tienda'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

function Upsell({ info, onBuy }) {
  return (
    <div className="card premium-locked">
      <PremiumStar user={{ premium: true }} size={40} />
      <h2>Esta zona es solo para clientes premium</h2>
      <ul className="premium-perks">
        <li><Icon name="star" size={16} /> Productos exclusivos que solo pueden comprar los premium</li>
        <li><Coin size={16} /> Pagar tus pedidos con CHIKACOINS</li>
        <li><Icon name="ticket" size={16} /> Un cupón de 6 € para una entrada de evento cada mes</li>
        <li><PremiumStar user={{ premium: true }} size={16} /> Estrella dorada junto a tu nombre</li>
      </ul>
      {!info ? <Spinner /> : info.pendingOrder ? (
        <div className="notice notice-warn">
          <Icon name="store" size={18} />
          <span>Tienes un pedido de premium pendiente: <CodePill code={info.pendingOrder.code} />. Págalo en la tienda y se activará al momento.</span>
        </div>
      ) : (
        <>
          <div className="premium-price"><strong>{formatEur(info.priceEurCents)}</strong><span>/ {info.months} mes</span></div>
          <button className="btn btn-premium btn-lg" onClick={onBuy}><PremiumStar user={{ premium: true }} size={18} /> Hazte premium</button>
          <small className="muted">Sin renovación automática: dura {info.months} mes desde la compra y puedes renovarlo cuando quieras.</small>
        </>
      )}
    </div>
  );
}

// Pestaña exclusiva para clientes premium: productos marcados como «Solo premium»
export default function PremiumZone() {
  const { user, refresh } = useAuth();
  const onAdd = useAddToCart();
  const isPremium = Boolean(user?.premium);
  const [info, setInfo] = useState(null);
  const [data, setData] = useState(null);
  const [page, setPage] = useState(1);
  const [buying, setBuying] = useState(false);
  const [result, setResult] = useState(null);

  const loadInfo = useCallback(() => {
    api('/premium').then(setInfo).catch(() => setInfo(null));
  }, []);
  useEffect(loadInfo, [loadInfo]);

  useEffect(() => {
    if (!isPremium) return;
    setData(null);
    api(`/products/premium${qs({ page, limit: 24 })}`).then(setData).catch(() => setData({ items: [], total: 0, pages: 1 }));
  }, [isPremium, page]);

  const done = async (res) => {
    setBuying(false);
    setResult(res);
    await refresh();
    loadInfo();
  };

  return (
    <div className="page">
      <nav className="crumbs"><a href="#/">Tienda</a><span>/</span>Premium</nav>
      <section className="premium-hero">
        <PremiumStar user={{ premium: true }} size={34} />
        <div>
          <h1 className="display">Zona Premium</h1>
          <p>
            {isPremium
              ? user.premiumUntil ? <>Tu premium está activo hasta el {longDate(user.premiumUntil)}.</> : 'Tu premium está activo.'
              : 'Productos exclusivos para clientes premium.'}
          </p>
        </div>
        {isPremium && user.premiumUntil && info && !info.pendingOrder && (
          <button className="btn btn-dark premium-renew" onClick={() => setBuying(true)}>Renovar 1 mes · {formatEur(info.priceEurCents)}</button>
        )}
      </section>

      {isPremium && user.coupon && <div className="profile-coupon"><CouponCard coupon={user.coupon} /></div>}

      {!isPremium ? (
        <Upsell info={info} onBuy={() => setBuying(true)} />
      ) : !data ? <Spinner /> : data.items.length === 0 ? (
        <Empty icon="star" title="Todavía no hay productos exclusivos">Vuelve pronto: aquí aparecerán las novedades solo para premium.</Empty>
      ) : (
        <>
          <div className="product-grid">{data.items.map((p) => <ProductCard key={p._id} product={p} onAdd={onAdd} />)}</div>
          {data.pages > 1 && (
            <div className="pager">
              <button className="btn btn-light" disabled={page <= 1} onClick={() => setPage(page - 1)}>Anterior</button>
              <span>Página {data.page} de {data.pages}</span>
              <button className="btn btn-light" disabled={page >= data.pages} onClick={() => setPage(page + 1)}>Siguiente</button>
            </div>
          )}
        </>
      )}

      {buying && info && <BuyPremium info={info} onClose={() => setBuying(false)} onDone={done} />}

      {result && (
        <Modal title={result.order.status === 'pagado' ? '¡Ya eres premium!' : 'Pedido de premium creado'} onClose={() => setResult(null)}>
          <div className="order-done">
            <span className="done-icon premium-done"><PremiumStar user={{ premium: true }} size={30} /></span>
            {result.order.status === 'pagado' ? (
              <p>Tu premium está activo hasta el <strong>{longDate(result.user.premiumUntil)}</strong>. ¡Disfruta de la Zona Premium!</p>
            ) : (
              <>
                <div className="order-code-big"><CodePill code={result.order.code} /></div>
                <p>Enseña este código en la tienda y paga {formatEur(result.order.total)}. El premium se activa al pagarlo y dura 1 mes.</p>
              </>
            )}
            <button className="btn btn-primary btn-block" onClick={() => setResult(null)}>Entendido</button>
          </div>
        </Modal>
      )}
    </div>
  );
}
