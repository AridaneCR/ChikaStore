import { useEffect, useState } from 'react';
import { api, qs } from '../api';
import Icon from '../components/Icon';
import ProductCard from '../components/ProductCard';
import { Empty, PremiumStar, Spinner } from '../components/ui';
import { useAuth } from '../context/AuthContext';
import { useAddToCart } from './Shop';

// Pestaña exclusiva para clientes premium: productos marcados como «Solo premium»
export default function PremiumZone() {
  const { user } = useAuth();
  const onAdd = useAddToCart();
  const allowed = user?.premium || user?.role === 'admin';
  const [data, setData] = useState(null);
  const [page, setPage] = useState(1);

  useEffect(() => {
    if (!allowed) return;
    setData(null);
    api(`/products/premium${qs({ page, limit: 24 })}`).then(setData).catch(() => setData({ items: [], total: 0, pages: 1 }));
  }, [allowed, page]);

  return (
    <div className="page">
      <nav className="crumbs"><a href="#/">Tienda</a><span>/</span>Premium</nav>
      <section className="premium-hero">
        <PremiumStar user={{ premium: true }} size={34} />
        <div>
          <h1 className="display">Zona Premium</h1>
          <p>Productos exclusivos para clientes premium{allowed ? '. Solo tú y otros premium podéis comprarlos.' : '.'}</p>
        </div>
      </section>

      {!allowed ? (
        <div className="card premium-locked">
          <Icon name="star" size={32} />
          <h2>Esta zona es solo para clientes premium</h2>
          <p className="muted">Los clientes premium tienen acceso a productos exclusivos y pueden pagar con CHIKACOINS. Pregunta en la tienda cómo hacerte premium.</p>
          <a href="#/productos" className="btn btn-primary">Ver el resto de productos <Icon name="arrowRight" size={16} /></a>
        </div>
      ) : !data ? <Spinner /> : data.items.length === 0 ? (
        <Empty icon="star" title="Todavía no hay productos exclusivos">Vuelve pronto: aquí aparecerán las novedades solo para premium.</Empty>
      ) : (
        <>
          {user?.role === 'admin' && !user?.premium && <div className="notice">Lo ves porque eres administrador. Los clientes que no son premium no ven esta pestaña.</div>}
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
    </div>
  );
}
