import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNotifications } from '../context/NotificationsContext';
import { navigate } from '../router';
import { playChime } from '../utils/sound';
import Icon from './Icon';

const ago = (d) => {
  const s = Math.round((Date.now() - new Date(d)) / 1000);
  if (s < 60) return 'ahora';
  if (s < 3600) return `hace ${Math.round(s / 60)} min`;
  if (s < 86400) return `hace ${Math.round(s / 3600)} h`;
  return new Date(d).toLocaleDateString('es-ES', { day: 'numeric', month: 'short' });
};

// Abre el pedido del aviso en el panel (busca por su código)
const openOrder = (n) => navigate(`/admin?q=${encodeURIComponent(n.orderCode || '')}`);

/** Campana con el número de avisos sin leer y la lista desplegable (solo admin) */
export function NotificationBell({ dark = false }) {
  const { enabled, items, unread, markRead, sound, setSound, permission, askPermission } = useNotifications();
  const [open, setOpen] = useState(false);
  const ref = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  if (!enabled) return null;

  return (
    <div className={`notif${dark ? ' notif-dark' : ''}`} ref={ref}>
      <button type="button" className="icon-btn notif-btn" onClick={() => setOpen(!open)} aria-label={`Avisos (${unread} sin leer)`} aria-expanded={open}>
        <Icon name="bell" size={20} />
        {unread > 0 && <span className="notif-count">{unread > 9 ? '9+' : unread}</span>}
      </button>
      {open && (
        <div className="notif-panel" role="dialog" aria-label="Avisos">
          <div className="notif-head">
            <strong>Avisos</strong>
            {unread > 0 && <button type="button" className="link-btn" onClick={() => markRead()}>Marcar todo como leído</button>}
          </div>
          {items.length === 0 ? <p className="muted pad">No hay avisos todavía.</p> : (
            <ul className="notif-list">
              {items.map((n) => (
                <li key={n._id}>
                  <button type="button" className={n.readAt ? '' : 'unread'} onClick={() => { markRead([n._id]); setOpen(false); openOrder(n); }}>
                    <strong>{n.title}</strong>
                    <span>{n.body}</span>
                    <small>{ago(n.createdAt)}</small>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="notif-foot">
            <label className="check"><input type="checkbox" checked={sound} onChange={(e) => { setSound(e.target.checked); if (e.target.checked) playChime(); }} /> Sonido</label>
            {permission === 'default' && (
              <button type="button" className="link-btn" onClick={askPermission}>Activar avisos del sistema</button>
            )}
            {permission === 'granted' && <small className="muted">Avisos del sistema activados</small>}
          </div>
        </div>
      )}
    </div>
  );
}

/** Ventanitas emergentes de los avisos nuevos (abajo a la izquierda) */
export function NotificationPopups() {
  const { enabled, popups, dismiss, markRead, sound, audioReady, enableSound, permission, askPermission } = useNotifications();
  const blocked = enabled && sound && !audioReady;
  if (!enabled || (!popups.length && !blocked)) return null;
  return createPortal(
    <div className="notif-popups" aria-live="polite">
      {blocked && (
        <div className="notif-unlock">
          <button type="button" className="notif-unlock-main" onClick={enableSound}>
            <span aria-hidden="true">🔇</span> Pulsa aquí para activar el sonido de los avisos
          </button>
          {permission === 'default' && (
            <button type="button" className="notif-unlock-sub" onClick={askPermission}>o activa los avisos del sistema (suenan sin clic)</button>
          )}
        </div>
      )}
      {popups.map((n) => (
        <div key={n._id} className="notif-popup" role="alert">
          <span className="notif-popup-icon"><Icon name="bell" size={18} /></span>
          <button type="button" className="notif-popup-body" onClick={() => { markRead([n._id]); dismiss(n._id); openOrder(n); }}>
            <strong>{n.title}</strong>
            <span>{n.body}</span>
            <small>Toca para ver el pedido</small>
          </button>
          <button type="button" className="icon-btn notif-close" onClick={() => dismiss(n._id)} aria-label="Cerrar aviso"><Icon name="close" size={16} /></button>
        </div>
      ))}
    </div>,
    document.body
  );
}
