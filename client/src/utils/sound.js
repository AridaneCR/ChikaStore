// Sonido de aviso generado con Web Audio (sin archivos). Los navegadores solo dejan sonar
// después de que el usuario haya tocado la página, así que se «desbloquea» al primer clic.
let ctx = null;

function getCtx() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
  }
  return ctx;
}

export function unlockSound() {
  const c = getCtx();
  if (c && c.state === 'suspended') c.resume().catch(() => {});
}

/** ¿Puede sonar ya? (falso hasta el primer clic, salvo que el navegador permita la reproducción automática) */
export function soundReady() {
  const c = getCtx();
  return Boolean(c && c.state === 'running');
}

/** Avisa cuando cambia si puede sonar o no. Devuelve la función para dejar de escuchar. */
export function onSoundState(cb) {
  const c = getCtx();
  if (!c) return () => {};
  const fn = () => cb(c.state === 'running');
  c.addEventListener('statechange', fn);
  // Si el navegador tiene permitida la reproducción automática, arranca sin clic
  if (c.state === 'suspended') c.resume().then(fn).catch(() => {});
  return () => c.removeEventListener('statechange', fn);
}

if (typeof window !== 'undefined') {
  const once = () => {
    unlockSound();
    window.removeEventListener('pointerdown', once);
    window.removeEventListener('keydown', once);
  };
  window.addEventListener('pointerdown', once);
  window.addEventListener('keydown', once);
}

/** «Ding-ding» brillante: dos notas cortas tipo campanita */
export function playChime() {
  const c = getCtx();
  if (!c) return;
  if (c.state === 'suspended') c.resume().catch(() => {});
  const now = c.currentTime;
  [[988, 0], [1319, 0.14], [1760, 0.28]].forEach(([freq, at]) => {
    const osc = c.createOscillator();
    const gain = c.createGain();
    osc.type = 'triangle';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, now + at);
    gain.gain.exponentialRampToValueAtTime(0.25, now + at + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + at + 0.55);
    osc.connect(gain).connect(c.destination);
    osc.start(now + at);
    osc.stop(now + at + 0.6);
  });
}
