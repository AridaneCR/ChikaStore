import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { onSoundState, playChime, soundReady, unlockSound } from '../utils/sound';
import { useAuth } from './AuthContext';

// Avisos para el admin: se consultan cada 15 s mientras tenga la web abierta
// (tienda o panel). Los nuevos salen en una ventanita con sonido.
const NotificationsContext = createContext(null);
const POLL_MS = 15000;
const SOUND_KEY = 'chikaku_notif_sound';

const readSoundPref = () => {
  try { return localStorage.getItem(SOUND_KEY) !== 'off'; } catch { return true; }
};

export function NotificationsProvider({ children }) {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const [items, setItems] = useState([]);
  const [unread, setUnread] = useState(0);
  const [popups, setPopups] = useState([]);
  const [sound, setSoundState] = useState(readSoundPref);
  const lastId = useRef(null);
  const started = useRef(false);
  const gen = useRef(0); // al cambiar de usuario se ignoran las respuestas antiguas
  const soundRef = useRef(sound);
  soundRef.current = sound;
  // El navegador bloquea el sonido hasta el primer clic en la página
  const [audioReady, setAudioReady] = useState(false);
  const audioRef = useRef(false);
  audioRef.current = audioReady;
  const [permission, setPermission] = useState(() => ('Notification' in window ? Notification.permission : 'unsupported'));

  useEffect(() => {
    if (!isAdmin) return undefined;
    setAudioReady(soundReady());
    return onSoundState(setAudioReady);
  }, [isAdmin]);

  const enableSound = () => {
    unlockSound();
    playChime();
  };

  const askPermission = async () => {
    if (!('Notification' in window)) return;
    try { setPermission(await Notification.requestPermission()); } catch { /* */ }
  };

  const setSound = (on) => {
    setSoundState(on);
    try { localStorage.setItem(SOUND_KEY, on ? 'on' : 'off'); } catch { /* sin storage */ }
  };

  const dismiss = useCallback((id) => setPopups((p) => p.filter((n) => n._id !== id)), []);

  const poll = useCallback(async () => {
    const g = gen.current;
    try {
      const after = lastId.current;
      const data = await api(`/admin/notifications${after ? `?after=${after}` : ''}`);
      if (g !== gen.current) return;
      setUnread(data.unread);
      if (!data.items.length) return;
      lastId.current = data.items[0]._id;
      setItems((prev) => [...data.items, ...prev.filter((p) => !data.items.some((n) => n._id === p._id))].slice(0, 30));
      // La primera carga solo rellena la lista; los avisos nuevos llegan después
      if (!started.current) return;
      const fresh = data.items.filter((n) => !n.readAt);
      if (!fresh.length) return;
      setPopups((p) => [...fresh, ...p].slice(0, 4));
      fresh.forEach((n) => setTimeout(() => dismiss(n._id), 20000));
      if (soundRef.current) playChime();
      // Aviso del sistema (con su propio sonido) si la pestaña no está a la vista
      // o si el navegador todavía no deja sonar a la web (falta el primer clic)
      const muted = soundRef.current && !audioRef.current;
      if ((document.hidden || muted) && 'Notification' in window && Notification.permission === 'granted') {
        fresh.forEach((n) => { try { new Notification(n.title, { body: n.body, icon: '/favicon-64.png', tag: n._id }); } catch { /* */ } });
      }
    } catch {
      /* sin conexión: se reintenta en el siguiente ciclo */
    } finally {
      if (g === gen.current) started.current = true;
    }
  }, [dismiss]);

  useEffect(() => {
    if (!isAdmin) return undefined;
    poll();
    const t = setInterval(poll, POLL_MS);
    const onVisible = () => { if (!document.hidden) poll(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', onVisible);
      gen.current += 1;
      started.current = false;
      lastId.current = null;
      setItems([]);
      setPopups([]);
      setUnread(0);
    };
  }, [isAdmin, poll]);

  const markRead = async (ids) => {
    try {
      const res = await api('/admin/notifications/read', { method: 'POST', body: ids ? { ids } : {} });
      setUnread(res.unread);
      const now = new Date().toISOString();
      setItems((prev) => prev.map((n) => (!ids || ids.includes(n._id) ? { ...n, readAt: n.readAt || now } : n)));
    } catch { /* */ }
  };

  const value = { enabled: isAdmin, items, unread, popups, dismiss, markRead, sound, setSound, audioReady, enableSound, permission, askPermission };
  return <NotificationsContext.Provider value={value}>{children}</NotificationsContext.Provider>;
}

export const useNotifications = () => useContext(NotificationsContext) || { enabled: false, items: [], unread: 0, popups: [] };
