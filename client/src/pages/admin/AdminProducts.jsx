import { useCallback, useEffect, useRef, useState } from 'react';
import { api, qs } from '../../api';
import Icon from '../../components/Icon';
import Barcode from '../../components/Barcode';
import ProductCard from '../../components/ProductCard';
import Scanner from '../../components/Scanner';
import ImportProducts, { exportProducts } from './ImportProducts';
import { Modal, PremiumStar, Spinner, toast } from '../../components/ui';
import { barcodeSvg, isValidBarcode } from '../../utils/barcode';
import { CATEGORIES, centsToEuros, eurosToCents, formatCoins, formatEur, TAGS } from '../../utils/format';
import { shrinkImage } from '../../utils/image';

const EMPTY = { name: '', description: '', category: 'Sobres', tags: [], imageUrl: '', barcode: '', extraBarcodes: [], priceEur: '', coinsEnabled: true, priceCoins: '', stock: '', active: true, premiumOnly: false };

const esc = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/** Abre una ventana con etiquetas (nombre, precios y código de barras) lista para imprimir. */
function printLabels(products) {
  const withCode = products.filter((p) => p.barcode);
  if (!withCode.length) {
    toast('Ningún producto tiene código de barras', 'bad');
    return;
  }
  const win = window.open('', '_blank');
  if (!win) {
    toast('El navegador ha bloqueado la ventana de impresión', 'bad');
    return;
  }
  const labels = withCode.map((p) => `
    <div class="label">
      <div class="name">${esc(p.name)}</div>
      <div class="price">${esc(formatEur(p.priceEurCents))}${p.coinsEnabled !== false ? ` · ${esc(formatCoins(p.priceCoins))} CC` : ''}</div>
      ${barcodeSvg(p.barcode, { height: 50 }) || `<div class="raw">${esc(p.barcode)}</div>`}
    </div>`).join('');
  win.document.write(`<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Etiquetas ChikakuShop</title>
    <style>
      body{font-family:Arial,sans-serif;margin:10mm}
      .grid{display:grid;grid-template-columns:repeat(3,1fr);gap:4mm}
      .label{border:1px dashed #bbb;padding:3mm;text-align:center;break-inside:avoid}
      .name{font-weight:700;font-size:11pt;margin-bottom:1mm}
      .price{font-size:9pt;margin-bottom:2mm}
      svg{max-width:100%;height:auto}
      .raw{font-family:monospace;font-size:12pt;padding:4mm 0}
      @media print{.label{border-color:#ddd}}
    </style></head><body><div class="grid">${labels}</div>
    <script>window.onload=function(){window.print()}<\/script></body></html>`);
  win.document.close();
}

const toForm = (p) => ({
  ...EMPTY,
  ...p,
  tags: p.tags || [],
  barcode: p.barcode || '',
  extraBarcodes: p.extraBarcodes || [],
  priceEur: centsToEuros(p.priceEurCents),
  coinsEnabled: p.coinsEnabled !== false,
  priceCoins: p.coinsEnabled === false && !p.priceCoins ? '' : String(p.priceCoins ?? ''),
  stock: p.stock ?? '',
  premiumOnly: Boolean(p.premiumOnly),
});

export default function AdminProducts({ query = {} }) {
  const [list, setList] = useState(null);
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState(null); // null = nuevo, producto = edición
  const [f, setF] = useState(EMPTY);
  const [busy, setBusy] = useState(false);
  const [showUrl, setShowUrl] = useState(false);
  // false | 'main' (código principal) | 'extra' (añadir códigos adicionales, sin cerrar la cámara)
  const [scanning, setScanning] = useState(false);
  const [extraInput, setExtraInput] = useState('');
  const [uploading, setUploading] = useState(false);
  const [importing, setImporting] = useState(false);
  const formRef = useRef(null);

  const load = useCallback(() => {
    api(`/admin/products${qs({ q })}`).then(setList).catch((e) => toast(e.message, 'bad'));
  }, [q]);

  useEffect(() => {
    const t = setTimeout(load, 250);
    return () => clearTimeout(t);
  }, [load]);

  // #/admin/productos?edit=<id> (botón «Edición completa» desde la tienda)
  const editedFromLink = useRef(false);
  useEffect(() => {
    if (!query.edit || editedFromLink.current || !list) return;
    editedFromLink.current = true;
    const found = list.find((p) => p._id === query.edit);
    if (found) startEdit(found);
    else api(`/admin/products?q=`).then((all) => { const p = all.find((x) => x._id === query.edit); if (p) startEdit(p); }).catch(() => {});
  }, [list, query.edit]); // eslint-disable-line react-hooks/exhaustive-deps

  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const toggleTag = (t) => setF({ ...f, tags: f.tags.includes(t) ? f.tags.filter((x) => x !== t) : [...f.tags, t] });

  const startEdit = (p) => {
    setEditing(p);
    setF(toForm(p));
    formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  const reset = () => {
    setEditing(null);
    setF(EMPTY);
    setShowUrl(false);
  };

  const preview = {
    ...f,
    priceEurCents: eurosToCents(f.priceEur || 0) || 0,
    priceCoins: Number(f.priceCoins) || 0,
    stock: f.stock === '' ? null : Number(f.stock),
  };

  // Añade un código adicional (se guarda al pulsar «Guardar producto»)
  const addExtra = (raw, { fromScan = false } = {}) => {
    const code = String(raw || '').replace(/[\s-]/g, '').toUpperCase();
    if (!code) return;
    if (!isValidBarcode(code)) {
      toast(`El código ${code} no es válido`, 'bad');
      return;
    }
    if (code === f.barcode.trim() || f.extraBarcodes.includes(code)) {
      // Con la cámara es normal volver a leer la misma lata: no se avisa
      if (!fromScan) toast(`El código ${code} ya está en este producto`, 'bad');
      return;
    }
    setF((prev) => (prev.extraBarcodes.includes(code) ? prev : { ...prev, extraBarcodes: [...prev.extraBarcodes, code] }));
    setExtraInput('');
    toast(`Código ${code} añadido`);
  };
  const removeExtra = (code) => setF((prev) => ({ ...prev, extraBarcodes: prev.extraBarcodes.filter((c) => c !== code) }));

  const generateBarcode = async () => {
    try {
      const { barcode } = await api('/admin/products/barcode/generate', { method: 'POST' });
      setF((prev) => ({ ...prev, barcode }));
    } catch (err) {
      toast(err.message, 'bad');
    }
  };

  const fillBarcodes = async () => {
    if (!window.confirm('¿Dar un código de barras interno a todos los productos que no tienen?')) return;
    try {
      const { filled } = await api('/admin/products/barcode/fill', { method: 'POST' });
      toast(filled ? `${filled} productos con código nuevo` : 'Todos los productos ya tenían código');
      load();
    } catch (err) {
      toast(err.message, 'bad');
    }
  };

  const upload = async (e) => {
    const original = e.target.files?.[0];
    e.target.value = ''; // permite volver a elegir la misma foto si falla
    if (!original) return;
    setUploading(true);
    try {
      const file = await shrinkImage(original);
      const form = new FormData();
      form.append('image', file);
      const { url } = await api('/admin/upload', { method: 'POST', form });
      setF((prev) => ({ ...prev, imageUrl: url }));
      toast('Foto subida');
    } catch (err) {
      toast(err.status ? err.message : 'No se pudo conectar con el servidor para subir la foto', 'bad');
      setShowUrl(true);
    } finally {
      setUploading(false);
    }
  };

  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    const body = {
      name: f.name,
      description: f.description,
      category: f.category,
      tags: f.tags,
      imageUrl: f.imageUrl,
      barcode: f.barcode.trim(),
      extraBarcodes: f.extraBarcodes,
      priceEurCents: eurosToCents(f.priceEur),
      coinsEnabled: f.coinsEnabled,
      // Desactivado: se guarda el precio que hubiera (o 0) por si se vuelve a activar
      priceCoins: Number(String(f.priceCoins).replace(/\./g, '')) || 0,
      stock: f.stock === '' ? null : Number(f.stock),
      active: f.active,
      premiumOnly: f.premiumOnly,
    };
    try {
      if (editing) await api(`/admin/products/${editing._id}`, { method: 'PATCH', body });
      else await api('/admin/products', { method: 'POST', body });
      toast(editing ? 'Producto actualizado' : 'Producto creado');
      reset();
      load();
    } catch (err) {
      toast(err.message, 'bad');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="admin-head" ref={formRef}>
        <div>
          <h1 className="page-title">{editing ? 'Editar producto' : 'Nuevo producto'}</h1>
          <p className="muted">Define el precio en euros y, si quieres, también en CHIKACOINS.</p>
        </div>
      </div>

      <div className="product-editor">
        <form className="card form" onSubmit={save}>
          <label>Nombre<input required value={f.name} onChange={set('name')} placeholder="Set de dados metálicos" /></label>
          <div className="form-2">
            <label>Categoría
              <select value={f.category} onChange={set('category')}>
                {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </label>
            <label>Stock<input type="number" min="0" step="1" value={f.stock} onChange={set('stock')} placeholder="Vacío = ilimitado" /></label>
          </div>
          <label className="switch-row">
            <span>
              <strong>Venta con CHIKACOINS</strong>
              <small>{f.coinsEnabled ? 'Se puede comprar en euros o en CHIKACOINS' : 'Solo se puede comprar en euros'}</small>
            </span>
            <input type="checkbox" role="switch" className="switch" checked={f.coinsEnabled} onChange={set('coinsEnabled')} aria-label="Se puede comprar con CHIKACOINS" />
          </label>
          <div className="form-2">
            <label>Precio en euros<input required inputMode="decimal" value={f.priceEur} onChange={set('priceEur')} placeholder="14,90" /></label>
            {f.coinsEnabled ? (
              <label className="label-cc">Precio en CHIKACOINS
                <span className="input-with-btn">
                  <input className="input-cc" required inputMode="numeric" value={f.priceCoins} onChange={set('priceCoins')} placeholder="1490" />
                  <button type="button" className="btn btn-light btn-sm" onClick={() => setF({ ...f, priceCoins: String(eurosToCents(f.priceEur || 0) || '') })} title="Euros × 100">€ × 100</button>
                </span>
              </label>
            ) : (
              <div className="field"><span>Precio en CHIKACOINS</span><span className="coins-off">No se vende con CHIKACOINS</span></div>
            )}
          </div>
          <label>Descripción corta<input value={f.description} onChange={set('description')} maxLength={300} placeholder="7 dados" /></label>

          <div className="barcode-field">
            <label>Código de barras
              <span className="input-with-btn">
                <input value={f.barcode} onChange={set('barcode')} inputMode="numeric" placeholder="EAN del fabricante o pulsa Generar" className="mono" />
                <button type="button" className="btn btn-light btn-sm" onClick={() => setScanning('main')} title="Leer con la cámara"><Icon name="camera" size={16} /> Escanear</button>
                <button type="button" className="btn btn-light btn-sm" onClick={generateBarcode} title="Crear un código interno">Generar</button>
              </span>
            </label>
            {f.barcode && !isValidBarcode(f.barcode) && <small className="field-error">Este código no es válido (revisa los números).</small>}
            {f.barcode && isValidBarcode(f.barcode) && <Barcode value={f.barcode} height={40} className="barcode-preview" />}
          </div>

          <div className="extra-codes">
            <div className="extra-codes-head">
              <span>Códigos adicionales <small className="muted">· llevan a este mismo producto (p. ej. cada sabor)</small></span>
            </div>
            {f.extraBarcodes.length > 0 && (
              <ul className="code-chips">
                {f.extraBarcodes.map((c) => (
                  <li key={c}>
                    <span className="mono">{c}</span>
                    <button type="button" onClick={() => removeExtra(c)} aria-label={`Quitar el código ${c}`}><Icon name="close" size={12} /></button>
                  </li>
                ))}
              </ul>
            )}
            <div className="input-with-btn">
              <input
                value={extraInput}
                onChange={(e) => setExtraInput(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addExtra(extraInput); } }}
                inputMode="numeric"
                placeholder="Escribe o lee otro código"
                className="mono"
                aria-label="Código adicional"
              />
              <button type="button" className="btn btn-light btn-sm" onClick={() => addExtra(extraInput)} disabled={!extraInput.trim()}>+ Añadir</button>
              <button type="button" className="btn btn-light btn-sm" onClick={() => setScanning('extra')} title="Leer varios con la cámara"><Icon name="camera" size={16} /> Escanear</button>
            </div>
          </div>

          <fieldset className="checks">
            <legend>Etiquetas</legend>
            {Object.entries(TAGS).map(([k, v]) => (
              <label key={k} className="check"><input type="checkbox" checked={f.tags.includes(k)} onChange={() => toggleTag(k)} /> {v}</label>
            ))}
            <label className="check"><input type="checkbox" checked={f.active} onChange={set('active')} /> Visible en la tienda</label>
            <label className="check check-premium"><input type="checkbox" checked={f.premiumOnly} onChange={set('premiumOnly')} /> <PremiumStar user={{ premium: true }} size={14} /> Solo premium</label>
          </fieldset>

          <label className={`dropzone${uploading ? ' busy' : ''}`}>
            <input type="file" accept="image/*" onChange={upload} disabled={uploading} />
            {uploading ? (
              <span><Icon name="upload" size={18} /> Subiendo foto…</span>
            ) : f.imageUrl ? (
              <span className="dz-filled"><img src={f.imageUrl} alt="" /> Cambiar foto</span>
            ) : (
              <span><Icon name="upload" size={18} /> Subir foto del producto</span>
            )}
          </label>
          {showUrl ? (
            <label>URL de la imagen<input value={f.imageUrl} onChange={set('imageUrl')} placeholder="https://…" /></label>
          ) : (
            <button type="button" className="link-btn" onClick={() => setShowUrl(true)}>o pega la URL de una imagen</button>
          )}

          <div className="form-actions">
            <button type="button" className="btn btn-light" onClick={reset}>Cancelar</button>
            <button className="btn btn-primary" disabled={busy}>{busy ? 'Guardando…' : 'Guardar producto'}</button>
          </div>
        </form>

        <div className="editor-preview">
          <span className="eyebrow">Vista previa</span>
          <ProductCard product={preview} preview />
        </div>
      </div>

      <div className="section-head">
        <h2>Productos {list && <small className="muted">({list.length})</small>}</h2>
        <div className="head-tools">
          <button className="btn btn-dark btn-sm" onClick={() => setImporting(true)}><Icon name="upload" size={16} /> Importar Excel</button>
          <button className="btn btn-light btn-sm" onClick={() => list && exportProducts(list)}>Exportar Excel</button>
          <button className="btn btn-light btn-sm" onClick={fillBarcodes}><Icon name="barcode" size={16} /> Generar códigos que faltan</button>
          <button className="btn btn-light btn-sm" onClick={() => list && printLabels(list.filter((p) => p.active))}><Icon name="printer" size={16} /> Imprimir etiquetas</button>
          <label className="search-box small">
            <Icon name="search" size={16} />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar por nombre o código" aria-label="Buscar producto" />
          </label>
        </div>
      </div>

      {!list ? <Spinner /> : (
        <div className="card table-card">
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Producto</th><th>Categoría</th><th>Código</th><th className="num">€</th><th className="num">CC</th><th className="num">Stock</th><th /></tr></thead>
              <tbody>
                {list.map((p) => (
                  <tr key={p._id} className={p.active ? '' : 'row-off'}>
                    <td><strong>{p.name}</strong>{p.premiumOnly && <span className="badge badge-premium"> ★ Premium</span>}{!p.active && <span className="badge badge-muted"> Oculto</span>}</td>
                    <td className="muted">{p.category}</td>
                    <td className="mono muted">
                      {p.barcode || (p.extraBarcodes?.length ? '' : '—')}
                      {p.extraBarcodes?.length > 0 && <span className="badge badge-info codes-more" title={p.extraBarcodes.join('\n')}>+{p.extraBarcodes.length}</span>}
                    </td>
                    <td className="num"><strong>{formatEur(p.priceEurCents)}</strong></td>
                    <td className="num cc">{p.coinsEnabled !== false ? <strong>{formatCoins(p.priceCoins)}</strong> : <span className="muted" title="Solo en euros">—</span>}</td>
                    <td className="num">{p.stock ?? '∞'}</td>
                    <td className="num">
                      <div className="row-actions end">
                        {p.barcode && <button className="btn btn-light btn-sm" onClick={() => printLabels([p])} title="Imprimir etiqueta"><Icon name="printer" size={14} /></button>}
                        <button className="btn btn-light btn-sm" onClick={() => startEdit(p)}>Editar</button>
                      </div>
                    </td>
                  </tr>
                ))}
                {list.length === 0 && <tr><td colSpan={7} className="muted center">No hay productos.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {importing && <ImportProducts onClose={() => setImporting(false)} onDone={load} />}

      {scanning && (
        <Modal
          title={scanning === 'extra' ? 'Añadir códigos adicionales' : 'Escanear código de barras'}
          subtitle={scanning === 'extra' ? 'Ve leyendo los códigos (un sabor detrás de otro). Cierra cuando termines.' : 'Apunta la cámara al código del producto.'}
          onClose={() => setScanning(false)}
        >
          <Scanner
            onDetect={(code) => {
              if (scanning === 'extra') {
                addExtra(code, { fromScan: true });
                return;
              }
              setF((prev) => ({ ...prev, barcode: code }));
              setScanning(false);
              toast(`Código leído: ${code}`);
            }}
          />
          {scanning === 'extra' && f.extraBarcodes.length > 0 && (
            <p className="muted small scan-count">{f.extraBarcodes.length} {f.extraBarcodes.length === 1 ? 'código adicional' : 'códigos adicionales'} en este producto</p>
          )}
        </Modal>
      )}
    </>
  );
}
