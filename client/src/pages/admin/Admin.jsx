import Icon from '../../components/Icon';
import { Brand } from '../../components/Navbar';
import { useAuth } from '../../context/AuthContext';
import { NotificationBell } from '../../components/Notifications';
import AdminEvents from './AdminEvents';
import AdminProducts from './AdminProducts';
import AdminUsers from './AdminUsers';
import Dashboard from './Dashboard';

const TABS = [
  ['/admin', 'Resumen y pedidos', 'chart', Dashboard],
  ['/admin/productos', 'Productos', 'box', AdminProducts],
  ['/admin/eventos', 'Eventos', 'calendar', AdminEvents],
  ['/admin/usuarios', 'Usuarios', 'users', AdminUsers],
];

export default function Admin({ path, query = {} }) {
  const { logout } = useAuth();
  const tab = TABS.find(([p]) => p === path) || TABS[0];
  const Page = tab[3];

  return (
    <div className="admin">
      <aside className="sidebar">
        <div className="sidebar-top">
          <Brand dark sub="Administración" />
          <NotificationBell dark />
        </div>
        <nav aria-label="Administración">
          {TABS.map(([p, label, icon]) => (
            <a key={p} href={`#${p}`} className={p === tab[0] ? 'active' : ''}>
              <Icon name={icon} size={18} /> {label}
            </a>
          ))}
          <a href="#/"><Icon name="store" size={18} /> Ver tienda</a>
        </nav>
        <button className="sidebar-logout" onClick={logout} aria-label="Cerrar sesión" title="Cerrar sesión"><Icon name="logout" size={18} /> <span>Cerrar sesión</span></button>
      </aside>
      <main className="admin-main">
        <Page query={query} />
      </main>
    </div>
  );
}
