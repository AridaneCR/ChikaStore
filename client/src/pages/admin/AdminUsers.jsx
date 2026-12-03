import { useCallback, useEffect, useState } from 'react';
import { api, qs } from '../../api';
import Icon, { Coin } from '../../components/Icon';
import { Empty, Modal, PremiumStar, Spinner, StatusBadge, toast } from '../../components/ui';
import { useAuth } from '../../context/AuthContext';
import { PAID_WITH, eurosToCents, formatCoins, formatDateTime, formatEur, formatPrice, initials, orderNo } from '../../utils/format';

export default function AdminUsers() {
  const [q, setQ] = useState('');
  const [list, setList] = useState(null);
  const [selected, setSelected] = useState(null);
  const [creating, setCreating] = useState(false);

  const load = useCallback(() => {
    api(`/admin/users${qs({ q })}`)
      .then((l) => {
        setList(l);
        setSelected((s) => s || l[0]?.id || null);
      })
      .catch((e) => toast(e.message, 'bad'));
  }, [q]);

  useEffect(() => {
    const t = setTimeout(load, 250);
    return () => clearTimeout(t);
  }, [load]);

  return (
    <>
      <div className="admin-head">
        <div>
          <h1 className="page-title">Usuarios</h1>
          <p className="muted">Crea clientes, edita sus datos y recarga su saldo.</p>
        </div>
        <button className="btn btn-primary" onClick={() => setCreating(true)}><Icon name="user" size={16} /> Nuevo usuario</button>
      </div>

      <div className="users-layout">
        <aside className="card user-list">
          <label className="search-box small">
            <Icon name="search" size={16} />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Nombre, apodo, etiqueta (#premium) o correo" aria-label="Buscar usuario" />
          </label>
          {!list ? <Spinner /> : list.length === 0 ? <p className="muted pad">Sin resultados.</p> : (
            <ul>
              {list.map((u) => (
                <li key={u.id}>
                  <button className={`user-row${selected === u.id ? ' on' : ''}`} onClick={() => setSelected(u.id)}>
                    <span className={`avatar${selected === u.id ? '' : ' avatar-light'}`}>{initials(u.fullName)}</span>
                    <span className="user-row-text">
                      <strong>{u.fullName}<PremiumStar user={u} />{u.adminAlias && <em className="alias"> · {u.adminAlias}</em>}</strong>
                      <small>{u.email}</small>
                      {(u.premium || u.adminTags?.length > 0) && (
                        <span className="admin-tags">
                          {u.premium && <span className="tag-premium" title="Automática mientras sea premium">#premium</span>}
                          {u.adminTags?.map((t) => <span key={t}>#{t}</span>)}
                        </span>
                      )}
                    </span>
                    <span className="cc small-strong">{formatCoins(u.balanceCoins)} CC</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </aside>

        {selected ? <UserEditor key={selected} id={selected} onSaved={load} /> : <div className="card"><Empty icon="users" title="Elige un usuario" /></div>}
        {creating && (
          <NewUserModal
            onClose={() => setCreating(false)}
            onCreated={(u) => {
              setCreating(false);
              setQ('');
              setSelected(u.id);
              load();
            }}
          />
        )}
      </div>
    </>
  );
}

function UserEditor({ id, onSaved }) {
  const { user: me, refresh } = useAuth();
  const [data, setData] = useState(null);
  const [f, setF] = useState(null);
  // mode: 'add' suma al saldo, 'remove' lo descuenta (la cantidad siempre se escribe en positivo)
  const [topup, setTopup] = useState({ mode: 'add', currency: 'EUR', amount: '', note: '' });
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api(`/admin/users/${id}`).then((d) => {
      setData(d);
      setF({ fullName: d.user.fullName, email: d.user.email, role: d.user.role, active: d.user.active, premium: Boolean(d.user.premiumFlag ?? d.user.premium), premiumUntil: d.user.premiumUntil ? String(d.user.premiumUntil).slice(0, 10) : '', adminAlias: d.user.adminAlias || '', tagsText: (d.user.adminTags || []).join(', ') });
    }).catch((e) => toast(e.message, 'bad'));
  }, [id]);

  useEffect(load, [load]);

  if (!data || !f) return <div className="card"><Spinner /></div>;

  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });

  const after = async (msg) => {
    toast(msg);
    load();
    onSaved();
    if (String(id) === String(me.id)) await refresh();
  };

  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const { tagsText, premiumUntil, ...rest } = f;
      const adminTags = tagsText.split(/[,#]+/).map((t) => t.trim()).filter(Boolean);
      // Fecha de fin: hasta el final de ese día (hora local); vacía = sin caducidad
      const original = data.user.premiumUntil ? String(data.user.premiumUntil).slice(0, 10) : '';
      const body = { ...rest, adminTags };
      // Solo se envía si se ha cambiado (así no se mueve la hora exacta de una compra)
      if (premiumUntil !== original) body.premiumUntil = premiumUntil ? new Date(`${premiumUntil}T23:59:59`).toISOString() : null;
      await api(`/admin/users/${id}`, { method: 'PATCH', body });
      await after('Usuario actualizado');
    } catch (err) { toast(err.message, 'bad'); } finally { setBusy(false); }
  };

  const newCoupon = async () => {
    try {
      await api(`/admin/users/${id}/coupon`, { method: 'POST' });
      await after('Cupón nuevo creado');
    } catch (err) { toast(err.message, 'bad'); }
  };

  const isEur = topup.currency === 'EUR';
  const removing = topup.mode === 'remove';
  const current = isEur ? data.user.balanceEurCents : data.user.balanceCoins;
  const fmtBal = (v) => (isEur ? formatEur(v) : `${formatCoins(v)} CC`);
  const raw = String(topup.amount).replace(/^[-+]/, '');
  const parsed = raw === '' ? 0 : isEur ? eurosToCents(raw) : Math.round(Number(raw.replace(/\./g, '')));
  const qty = Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  const after_ = removing ? current - qty : current + qty;

  const doTopup = async (e) => {
    e.preventDefault();
    if (!qty) {
      toast('Cantidad no válida', 'bad');
      return;
    }
    if (removing && qty > current) {
      toast(`Solo tiene ${fmtBal(current)}: no se puede quitar más`, 'bad');
      return;
    }
    const amount = removing ? -qty : qty;
    setBusy(true);
    try {
      await api(`/admin/users/${id}/topup`, { method: 'POST', body: { currency: topup.currency, amount, note: topup.note } });
      setTopup({ ...topup, amount: '', note: '' });
      await after(removing ? `${fmtBal(qty)} quitados del saldo` : `${fmtBal(qty)} añadidos al saldo`);
    } catch (err) { toast(err.message, 'bad'); } finally { setBusy(false); }
  };

  return (
    <div className="user-detail">
      <form className="card form" onSubmit={save}>
        <label>Nombre completo<input required value={f.fullName} onChange={set('fullName')} /></label>
        <div className="form-2">
          <label>Correo electrónico<input required type="email" value={f.email} onChange={set('email')} /></label>
        </div>
        <div className="form-2">
          <label>Rol
            <select value={f.role} onChange={set('role')}>
              <option value="user">Usuario</option>
              <option value="admin">Administrador</option>
            </select>
          </label>
          <div className="check-stack">
            <label className="check check-inline"><input type="checkbox" checked={f.active} onChange={set('active')} /> Cuenta activa</label>
            <label className="check check-inline check-premium"><input type="checkbox" checked={f.premium} onChange={set('premium')} /> <PremiumStar user={{ premium: true }} /> Cliente premium</label>
          </div>
        </div>
        {f.premium && (
          <div className="form-2 premium-until">
            <label>Premium hasta
              <input type="date" value={f.premiumUntil} onChange={set('premiumUntil')} />
              <small className="muted">{!f.premiumUntil ? 'Vacío = sin caducidad.' : new Date(`${f.premiumUntil}T23:59:59`) < new Date() ? 'Caducado: ya no es premium.' : 'Se renueva 1 mes cada vez que compra premium.'}</small>
            </label>
            <div className="field admin-coupon">
              <span>Cupón de entrada</span>
              {data.user.coupon ? (
                <span className="admin-coupon-line">
                  <span className="mono">{data.user.coupon.code}</span>
                  <span className={`badge ${data.user.coupon.available ? 'badge-ok' : 'badge-muted'}`}>
                    {data.user.coupon.usedAt ? 'Usado' : data.user.coupon.available ? 'Disponible' : 'Caducado'}
                  </span>
                </span>
              ) : <span className="muted small">Sin cupón</span>}
              {data.user.premium && <button type="button" className="link-btn" onClick={newCoupon}>Dar cupón nuevo</button>}
            </div>
          </div>
        )}
        <fieldset className="admin-only">
          <legend><Icon name="tag" size={14} /> Solo para el admin <small>· el cliente no lo ve</small></legend>
          <div className="form-2">
            <label>Apodo<input value={f.adminAlias} onChange={set('adminAlias')} maxLength={80} placeholder="Cris el de Commander" /></label>
            <label>Etiquetas<input value={f.tagsText} onChange={set('tagsText')} placeholder="commander, jueves, vip" /><small className="muted">#premium se pone y se quita sola según su premium.</small></label>
          </div>
        </fieldset>
        <div className="form-actions">
          <button className="btn btn-primary" disabled={busy}>Guardar cambios</button>
        </div>
      </form>

      <form className="card form" onSubmit={doTopup}>
        <div className="balance-row">
          <div><span className="stat-label">CHIKACOINS</span><strong className="stat-value tone-cc"><Coin size={18} /> {formatCoins(data.user.balanceCoins)}</strong></div>
          <div><span className="stat-label">Saldo en euros</span><strong className="stat-value">{formatEur(data.user.balanceEurCents)}</strong></div>
        </div>
        <div className="seg seg-full topup-mode" role="radiogroup" aria-label="Operación">
          <button type="button" role="radio" aria-checked={!removing} className={!removing ? 'on' : ''} onClick={() => setTopup({ ...topup, mode: 'add' })}>+ Añadir saldo</button>
          <button type="button" role="radio" aria-checked={removing} className={removing ? 'on on-remove' : ''} onClick={() => setTopup({ ...topup, mode: 'remove' })}>− Quitar saldo</button>
        </div>
        <div className="form-3">
          <label>Moneda
            <select value={topup.currency} onChange={(e) => setTopup({ ...topup, currency: e.target.value })}>
              <option value="EUR">Euros</option>
              <option value="COINS">CHIKACOINS</option>
            </select>
          </label>
          <label>{removing ? 'Cantidad a quitar' : 'Cantidad a añadir'}
            <input required inputMode="decimal" value={topup.amount} onChange={(e) => setTopup({ ...topup, amount: e.target.value })} placeholder={isEur ? '5,00' : '100'} />
          </label>
          <label>Nota<input value={topup.note} onChange={(e) => setTopup({ ...topup, note: e.target.value })} placeholder={removing ? 'Corrección de una carga…' : 'Pago en efectivo…'} /></label>
        </div>
        {qty > 0 && (
          <p className={`topup-preview${after_ < 0 ? ' neg' : ''}`}>
            {fmtBal(current)} {removing ? '−' : '+'} {fmtBal(qty)} = <strong>{after_ < 0 ? 'no tiene saldo suficiente' : fmtBal(after_)}</strong>
          </p>
        )}
        <div className="form-actions">
          <button className={`btn ${removing ? 'btn-primary' : 'btn-dark'}`} disabled={busy || (removing && qty > current)}>
            {removing ? 'Quitar del saldo' : 'Añadir al saldo'}
          </button>
        </div>
      </form>

      <UserHistory orders={data.orders} movements={data.movements} />
    </div>
  );
}

/* ---------------------- Historial del cliente ---------------------- */

const MOVE_LABEL = {
  recarga: 'Saldo añadido',
  compra: 'Pago con saldo',
  recompensa: 'CHIKACOINS ganadas',
  devolucion: 'Devolución',
  ajuste: 'Ajuste de saldo',
};

const signed = (amount, currency) => {
  const abs = Math.abs(amount);
  const txt = currency === 'EUR' ? formatEur(abs) : `${formatCoins(abs)} CC`;
  return `${amount < 0 ? '−' : '+'}${txt}`;
};

// Pedidos y movimientos de saldo juntos, del más reciente al más antiguo
function buildHistory(orders = [], movements = []) {
  const rows = [
    ...orders.map((o) => ({ kind: 'order', id: `o${o._id}`, date: o.createdAt, order: o })),
    ...movements.map((m) => ({ kind: 'move', id: `m${m._id}`, date: m.createdAt, move: m })),
  ];
  return rows.sort((a, b) => new Date(b.date) - new Date(a.date));
}

function UserHistory({ orders, movements }) {
  const [filter, setFilter] = useState('all');
  const [shown, setShown] = useState(30);
  const all = buildHistory(orders, movements);
  const rows = all.filter((r) => filter === 'all' || (filter === 'orders' ? r.kind === 'order' : r.kind === 'move'));
  const counts = { all: all.length, orders: orders.length, moves: movements.length };

  return (
    <div className="card table-card">
      <div className="history-head pad">
        <h3>Historial del cliente</h3>
        <div className="seg" role="tablist" aria-label="Filtrar historial">
          {[['all', 'Todo'], ['orders', 'Pedidos'], ['moves', 'Saldo']].map(([k, label]) => (
            <button key={k} type="button" role="tab" aria-selected={filter === k} className={filter === k ? 'on' : ''} onClick={() => { setFilter(k); setShown(30); }}>
              {label} <small>{counts[k]}</small>
            </button>
          ))}
        </div>
      </div>
      <div className="table-wrap">
        <table className="table history-table">
          <thead><tr><th>Fecha</th><th>Movimiento</th><th>Hecho por</th><th className="num">Importe</th><th>Estado / saldo</th></tr></thead>
          <tbody>
            {rows.slice(0, shown).map((r) => (r.kind === 'order' ? (
              <tr key={r.id}>
                <td className="muted nowrap">{formatDateTime(r.date)}</td>
                <td>
                  <span className="history-what"><span className="dot dot-order" />Pedido {orderNo(r.order.orderNumber)}</span>
                  <small className="sub"><span className="mini-code">{r.order.code}</span> · {r.order.items?.length || 0} {r.order.items?.length === 1 ? 'producto' : 'productos'}{r.order.paidWith ? ` · pagado: ${PAID_WITH[r.order.paidWith] || r.order.paidWith}` : ''}</small>
                </td>
                <td className="muted">Cliente</td>
                <td className="num"><strong>{formatPrice(r.order.total, r.order.currency)}</strong></td>
                <td><StatusBadge status={r.order.status} /></td>
              </tr>
            ) : (
              <tr key={r.id}>
                <td className="muted nowrap">{formatDateTime(r.date)}</td>
                <td>
                  <span className="history-what">
                    <span className={`dot ${r.move.amount < 0 ? 'dot-out' : 'dot-in'}`} />
                    {r.move.type === 'ajuste' && r.move.amount < 0 ? 'Saldo quitado' : MOVE_LABEL[r.move.type] || r.move.type}
                  </span>
                  {(r.move.order || r.move.note) && (
                    <small className="sub">
                      {r.move.order && <span className="mini-code">{r.move.order.code}</span>}
                      {r.move.order && r.move.note && ' · '}
                      {r.move.note}
                    </small>
                  )}
                </td>
                <td className="muted">{r.move.by?.fullName || (r.move.type === 'compra' ? 'Cliente' : 'Automático')}</td>
                <td className={`num nowrap ${r.move.amount < 0 ? 'neg' : 'pos'}${r.move.currency === 'COINS' ? ' cc' : ''}`}>
                  <strong>{signed(r.move.amount, r.move.currency)}</strong>
                </td>
                <td><span className="badge badge-muted">{r.move.currency === 'EUR' ? 'Saldo €' : 'CHIKACOINS'}</span></td>
              </tr>
            )))}
            {rows.length === 0 && <tr><td colSpan={5} className="muted center">Sin movimientos.</td></tr>}
          </tbody>
        </table>
      </div>
      {rows.length > shown && (
        <div className="pad center">
          <button type="button" className="btn btn-light btn-sm" onClick={() => setShown(shown + 30)}>Ver más ({rows.length - shown} restantes)</button>
        </div>
      )}
    </div>
  );
}

/* ------------------------- Alta de usuario ------------------------- */

const randomPassword = () => {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const bytes = new Uint32Array(10);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => chars[b % chars.length]).join('');
};

function NewUserModal({ onClose, onCreated }) {
  const [f, setF] = useState({ fullName: '', email: '', password: randomPassword(), role: 'user', premium: false, eur: '', coins: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(null);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });

  const submit = async (e) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const body = { fullName: f.fullName, email: f.email, password: f.password, role: f.role, premium: f.premium };
      if (f.eur !== '') body.balanceEurCents = eurosToCents(f.eur);
      if (f.coins !== '') body.balanceCoins = Math.round(Number(String(f.coins).replace(/\./g, '')));
      const user = await api('/admin/users', { method: 'POST', body });
      toast(`Usuario ${user.fullName} creado`);
      setDone({ user, password: f.password });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(`Usuario: ${done.user.email}\nContraseña: ${done.password}`);
      toast('Datos de acceso copiados');
    } catch {
      toast('No se pudo copiar; apúntalos a mano', 'bad');
    }
  };

  if (done) {
    return (
      <Modal title="Usuario creado" onClose={() => onCreated(done.user)}>
        <div className="form">
          <p>Dale estos datos de acceso a <strong>{done.user.fullName}</strong>. La contraseña no se volverá a mostrar.</p>
          <div className="meta-grid">
            <div><small>Usuario</small><strong>{done.user.email}</strong></div>
            <div><small>Contraseña</small><strong className="mono">{done.password}</strong></div>
          </div>
          <div className="form-actions">
            <button className="btn btn-light" onClick={copy}>Copiar datos</button>
            <button className="btn btn-primary" onClick={() => onCreated(done.user)}>Hecho</button>
          </div>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title="Nuevo usuario" subtitle="Crea la cuenta de un cliente desde la tienda." onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <label>Nombre completo<input required value={f.fullName} onChange={set('fullName')} autoComplete="off" /></label>
        <div className="form-2">
          <label>Correo electrónico<input required type="email" value={f.email} onChange={set('email')} autoComplete="off" /></label>
        </div>
        <div className="form-2">
          <label>Contraseña inicial
            <span className="input-with-btn">
              <input required minLength={8} value={f.password} onChange={set('password')} autoComplete="new-password" className="mono" />
              <button type="button" className="btn btn-light btn-sm" onClick={() => setF({ ...f, password: randomPassword() })}>Generar</button>
            </span>
          </label>
          <label>Rol
            <select value={f.role} onChange={set('role')}>
              <option value="user">Usuario</option>
              <option value="admin">Administrador</option>
            </select>
          </label>
        </div>
        <label className="check check-premium"><input type="checkbox" checked={f.premium} onChange={(e) => setF({ ...f, premium: e.target.checked })} /> <PremiumStar user={{ premium: true }} /> Cliente premium</label>
        <div className="form-2">
          <label>Saldo inicial en €<input inputMode="decimal" value={f.eur} onChange={set('eur')} placeholder="Opcional · 0,00" /></label>
          <label>CHIKACOINS iniciales<input inputMode="numeric" value={f.coins} onChange={set('coins')} placeholder="Opcional · 0" /></label>
        </div>
        {error && <div className="alert">{error}</div>}
        <div className="form-actions">
          <button type="button" className="btn btn-light" onClick={onClose}>Cancelar</button>
          <button className="btn btn-primary" disabled={busy}>{busy ? 'Creando…' : 'Crear usuario'}</button>
        </div>
      </form>
    </Modal>
  );
}
