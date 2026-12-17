/* Mapa de Campo v2 — satélite, talhões e visualizador de GeoPDF para Android (PWA).
   Código próprio, sem servidor: o PDF importado, marcadores, trilhas e
   calibração ficam no IndexedDB do aparelho e nada é enviado para fora.
   As funções de geometria/georreferenciamento são puras e também podem
   ser carregadas em Node para teste (module.exports no fim do arquivo). */
'use strict';

/* ================= Funções puras: geometria e medição ================= */

const EARTH_R = 6371008.8; /* raio médio da Terra, metros */
const DEG = Math.PI / 180;

function haversineMeters(a, b) {
  const dLat = (b.lat - a.lat) * DEG;
  const dLon = (b.lon - a.lon) * DEG;
  const s = Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * DEG) * Math.cos(b.lat * DEG) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_R * Math.asin(Math.min(1, Math.sqrt(s)));
}

function pathDistanceMeters(points) {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += haversineMeters(points[i - 1], points[i]);
  return total;
}

/* Área esférica (fórmula de Chamberlain–Duquette), pontos {lat, lon}. */
function sphericalAreaSqM(points) {
  if (points.length < 3) return 0;
  let total = 0;
  for (let i = 0; i < points.length; i++) {
    const p1 = points[i];
    const p2 = points[(i + 1) % points.length];
    total += (p2.lon - p1.lon) * DEG * (2 + Math.sin(p1.lat * DEG) + Math.sin(p2.lat * DEG));
  }
  return Math.abs(total * EARTH_R * EARTH_R / 2);
}

function formatDistance(m) {
  if (!Number.isFinite(m)) return '—';
  if (m < 1000) return m.toFixed(m < 10 ? 1 : 0).replace('.', ',') + ' m';
  return (m / 1000).toFixed(2).replace('.', ',') + ' km';
}

function formatArea(sqM) {
  if (!Number.isFinite(sqM)) return '—';
  if (sqM < 10000) return sqM.toFixed(0).replace('.', ',') + ' m²';
  const ha = sqM / 10000;
  if (ha < 1000) return ha.toFixed(2).replace('.', ',') + ' ha';
  return (sqM / 1e6).toFixed(2).replace('.', ',') + ' km²';
}

function formatDuration(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  const mm = String(m).padStart(2, '0'), ss = String(sec).padStart(2, '0');
  return h > 0 ? h + ':' + mm + ':' + ss : mm + ':' + ss;
}

/* Aceita vírgula ou ponto decimal: "-21,5500" e "-21.5500". */
function parseCoordInput(text) {
  if (typeof text !== 'string') return NaN;
  const cleaned = text.trim().replace(/\s+/g, '').replace(',', '.');
  if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(cleaned)) return NaN;
  return parseFloat(cleaned);
}

function escapeXml(text) {
  return String(text == null ? '' : text)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

/* ================= Georreferenciamento: página <-> lat/lon =================
   Pontos de registro: {x, y, lat, lon}, com x/y em pontos de PDF
   (origem no canto inferior esquerdo da página).
   - 2 pontos: transformação de similaridade (escala + rotação) em metros locais.
   - 3 pontos: transformação afim exata.
   - 4 pontos: homografia exata (casa com os 4 cantos de um GeoPDF).
   - 5+ pontos: afim por mínimos quadrados. */

function solveLinear(A, b) {
  const n = b.length;
  const M = A.map((row, i) => row.slice().concat([b[i]]));
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(M[r][col]) > Math.abs(M[pivot][col])) pivot = r;
    if (Math.abs(M[pivot][col]) < 1e-12) return null;
    if (pivot !== col) { const tmp = M[col]; M[col] = M[pivot]; M[pivot] = tmp; }
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r][col] / M[col][col];
      for (let c = col; c <= n; c++) M[r][c] -= factor * M[col][c];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}

function invert3x3(m) {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-18) return null;
  return [
    A / det, (c * h - b * i) / det, (b * f - c * e) / det,
    B / det, (a * i - c * g) / det, (c * d - a * f) / det,
    C / det, (b * g - a * h) / det, (a * e - b * d) / det
  ];
}

function applyHomography(h, x, y) {
  const w = h[6] * x + h[7] * y + h[8];
  return { u: (h[0] * x + h[1] * y + h[2]) / w, v: (h[3] * x + h[4] * y + h[5]) / w };
}

function buildGeoref(points) {
  if (!points || points.length < 2) return null;
  const pts = points.filter(p => [p.x, p.y, p.lat, p.lon].every(Number.isFinite));
  if (pts.length < 2) return null;

  if (pts.length === 2) {
    const lat0 = (pts[0].lat + pts[1].lat) / 2;
    const lon0 = (pts[0].lon + pts[1].lon) / 2;
    const toMeters = (lat, lon) => ({
      mx: EARTH_R * Math.cos(lat0 * DEG) * (lon - lon0) * DEG,
      my: EARTH_R * (lat - lat0) * DEG
    });
    const m0 = toMeters(pts[0].lat, pts[0].lon);
    const m1 = toMeters(pts[1].lat, pts[1].lon);
    const dx = pts[1].x - pts[0].x, dy = pts[1].y - pts[0].y;
    const dmx = m1.mx - m0.mx, dmy = m1.my - m0.my;
    const denom = dx * dx + dy * dy;
    if (denom === 0) return null;
    /* metros = [a -b; b a] · página + t */
    const a = (dmx * dx + dmy * dy) / denom;
    const b = (dmy * dx - dmx * dy) / denom;
    const tx = m0.mx - (a * pts[0].x - b * pts[0].y);
    const ty = m0.my - (b * pts[0].x + a * pts[0].y);
    const invDenom = a * a + b * b;
    if (invDenom === 0) return null;
    return {
      kind: 'similaridade (2 pontos)', points: pts,
      pageToGeo(x, y) {
        const mx = a * x - b * y + tx;
        const my = b * x + a * y + ty;
        return {
          lat: lat0 + (my / EARTH_R) / DEG,
          lon: lon0 + (mx / (EARTH_R * Math.cos(lat0 * DEG))) / DEG
        };
      },
      geoToPage(lat, lon) {
        const m = toMeters(lat, lon);
        const px = m.mx - tx, py = m.my - ty;
        return { x: (a * px + b * py) / invDenom, y: (-b * px + a * py) / invDenom };
      }
    };
  }

  if (pts.length === 4) {
    /* Homografia página -> (lon, lat), resolvida nos 4 pontos. */
    const A = [], rhs = [];
    for (const p of pts) {
      A.push([p.x, p.y, 1, 0, 0, 0, -p.x * p.lon, -p.y * p.lon]); rhs.push(p.lon);
      A.push([0, 0, 0, p.x, p.y, 1, -p.x * p.lat, -p.y * p.lat]); rhs.push(p.lat);
    }
    const h = solveLinear(A, rhs);
    if (h) {
      const H = [h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], 1];
      const Hinv = invert3x3(H);
      if (Hinv) {
        return {
          kind: 'homografia (4 pontos)', points: pts,
          pageToGeo(x, y) { const r = applyHomography(H, x, y); return { lat: r.v, lon: r.u }; },
          geoToPage(lat, lon) { const r = applyHomography(Hinv, lon, lat); return { x: r.u, y: r.v }; }
        };
      }
    }
    /* Se a homografia falhar, cai para a afim abaixo. */
  }

  /* Afim: lon = a·x + b·y + c ; lat = d·x + e·y + f (exata com 3, MQ com 5+). */
  let coefLon, coefLat;
  if (pts.length === 3) {
    const A = pts.map(p => [p.x, p.y, 1]);
    coefLon = solveLinear(A, pts.map(p => p.lon));
    coefLat = solveLinear(A, pts.map(p => p.lat));
  } else {
    const S = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    const vLon = [0, 0, 0], vLat = [0, 0, 0];
    for (const p of pts) {
      const row = [p.x, p.y, 1];
      for (let i = 0; i < 3; i++) {
        for (let j = 0; j < 3; j++) S[i][j] += row[i] * row[j];
        vLon[i] += row[i] * p.lon;
        vLat[i] += row[i] * p.lat;
      }
    }
    coefLon = solveLinear(S, vLon);
    coefLat = solveLinear(S, vLat);
  }
  if (!coefLon || !coefLat) return null;
  const [a, b, c] = coefLon, [d, e, f] = coefLat;
  const det = a * e - b * d;
  if (Math.abs(det) < 1e-18) return null;
  return {
    kind: pts.length === 3 ? 'afim (3 pontos)' : 'afim (mínimos quadrados)', points: pts,
    pageToGeo(x, y) { return { lat: d * x + e * y + f, lon: a * x + b * y + c }; },
    geoToPage(lat, lon) {
      const px = lon - c, py = lat - f;
      return { x: (e * px - b * py) / det, y: (-d * px + a * py) / det };
    }
  };
}

/* ================= Leitura do georreferenciamento do GeoPDF =================
   ISO 32000: página /VP [ << /BBox [...] /Measure << /Subtype /GEO
   /Bounds [...] /GPTS [lat lon ...] /LPTS [u v ...] /GCS << /EPSG n >> >> >> ].
   GPTS traz pares (latitude, longitude); LPTS traz pares normalizados
   (0..1) dentro do /BBox do viewport. */

function registrationFromArrays(gpts, lpts, bbox, pageW, pageH) {
  if (!gpts || !lpts) return null;
  const n = Math.min(Math.floor(gpts.length / 2), Math.floor(lpts.length / 2));
  if (n < 2) return null;
  const maxL = Math.max.apply(null, lpts.map(Math.abs));
  const normalized = maxL <= 1.0001;
  const points = [];
  for (let i = 0; i < n; i++) {
    let lat = gpts[2 * i], lon = gpts[2 * i + 1];
    if (Math.abs(lat) > 90 && Math.abs(lon) <= 90) { const t = lat; lat = lon; lon = t; }
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    let x = lpts[2 * i], y = lpts[2 * i + 1];
    if (normalized) {
      if (bbox && bbox.length === 4) {
        x = bbox[0] + x * (bbox[2] - bbox[0]);
        y = bbox[1] + y * (bbox[3] - bbox[1]);
      } else if (pageW && pageH) {
        x = x * pageW; y = y * pageH;
      } else {
        return { normalized: true, points: null, raw: { gpts, lpts } };
      }
    }
    points.push({ x, y, lat, lon });
  }
  return points.length >= 2 ? { normalized: false, points } : null;
}

function parseNumberList(text) {
  return (String(text).match(/[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g) || []).map(Number);
}

/* Fallback: varredura dos bytes do PDF (funciona quando os dicionários
   não estão comprimidos em object streams). */
function parseGeoPdfBytes(bytes) {
  let text = '';
  const CHUNK = 32768;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    text += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
  }
  const findArray = (key) => {
    const m = text.match(new RegExp('/' + key + '\\s*\\[([^\\]]+)\\]'));
    return m ? parseNumberList(m[1]) : null;
  };
  const gpts = findArray('GPTS');
  const lpts = findArray('LPTS');
  if (!gpts || !lpts) return null;
  const bbox = findArray('BBox');
  const epsgMatch = text.match(/\/EPSG\s+(\d+)/);
  const reg = registrationFromArrays(gpts, lpts, bbox && bbox.length === 4 ? bbox : null, null, null);
  if (!reg) return null;
  return {
    source: 'dicionário /VP-/Measure (varredura do arquivo)',
    epsg: epsgMatch ? Number(epsgMatch[1]) : null,
    bbox: bbox && bbox.length === 4 ? bbox : null,
    normalized: reg.normalized,
    points: reg.points,
    raw: reg.raw || null
  };
}

/* Leitura estruturada com pdf-lib (alcança dicionários comprimidos). */
async function parseGeoPdfWithPdfLib(arrayBuffer, PDFLib) {
  const { PDFDocument, PDFName, PDFArray, PDFDict, PDFNumber } = PDFLib;
  const doc = await PDFDocument.load(arrayBuffer, { ignoreEncryption: true });
  const pages = doc.getPages();
  if (!pages.length) return null;
  const ctx = doc.context;
  const lookup = (obj) => (obj ? ctx.lookup(obj) : null);
  const dictGet = (dict, name) => (dict instanceof PDFDict ? lookup(dict.get(PDFName.of(name))) : null);
  const numArray = (obj) => {
    if (!(obj instanceof PDFArray)) return null;
    const out = [];
    for (let i = 0; i < obj.size(); i++) {
      const item = lookup(obj.get(i));
      out.push(item instanceof PDFNumber ? item.asNumber() : NaN);
    }
    return out.every(Number.isFinite) ? out : null;
  };

  for (const page of pages) {
    const vp = dictGet(page.node, 'VP');
    const viewports = vp instanceof PDFArray
      ? Array.from({ length: vp.size() }, (_, i) => lookup(vp.get(i)))
      : (vp instanceof PDFDict ? [vp] : []);
    for (const viewport of viewports) {
      if (!(viewport instanceof PDFDict)) continue;
      const measure = dictGet(viewport, 'Measure');
      if (!(measure instanceof PDFDict)) continue;
      const gpts = numArray(dictGet(measure, 'GPTS'));
      const lpts = numArray(dictGet(measure, 'LPTS'));
      if (!gpts || !lpts) continue;
      const bbox = numArray(dictGet(viewport, 'BBox'));
      const size = page.getSize();
      const reg = registrationFromArrays(gpts, lpts, bbox, size.width, size.height);
      if (!reg || !reg.points) continue;
      let epsg = null, wkt = null;
      const gcs = dictGet(measure, 'GCS');
      if (gcs instanceof PDFDict) {
        const epsgObj = dictGet(gcs, 'EPSG');
        if (epsgObj instanceof PDFNumber) epsg = epsgObj.asNumber();
        const wktObj = dictGet(gcs, 'WKT');
        if (wktObj && typeof wktObj.decodeText === 'function') {
          try { wkt = wktObj.decodeText(); } catch (e) { /* WKT ilegível: ignora */ }
        }
      }
      return {
        source: 'dicionário /VP-/Measure (pdf-lib)',
        epsg, wkt, bbox, normalized: false, points: reg.points, raw: null
      };
    }
  }
  return null;
}

/* Limites geográficos e diagnóstico de posição fora do mapa. */
function geoBoundsFromPoints(points) {
  const pts = (points || []).filter(p => Number.isFinite(p.lat) && Number.isFinite(p.lon));
  if (!pts.length) return null;
  return {
    minLat: Math.min.apply(null, pts.map(p => p.lat)),
    maxLat: Math.max.apply(null, pts.map(p => p.lat)),
    minLon: Math.min.apply(null, pts.map(p => p.lon)),
    maxLon: Math.max.apply(null, pts.map(p => p.lon))
  };
}
function pageGeoBounds(georef, pageW, pageH) {
  if (!georef || !pageW || !pageH) return null;
  return geoBoundsFromPoints([
    georef.pageToGeo(0, 0), georef.pageToGeo(pageW, 0),
    georef.pageToGeo(pageW, pageH), georef.pageToGeo(0, pageH)
  ]);
}
function bearingDegrees(from, to) {
  const dLon = (to.lon - from.lon) * DEG;
  const y = Math.sin(dLon) * Math.cos(to.lat * DEG);
  const x = Math.cos(from.lat * DEG) * Math.sin(to.lat * DEG) -
    Math.sin(from.lat * DEG) * Math.cos(to.lat * DEG) * Math.cos(dLon);
  return (Math.atan2(y, x) / DEG + 360) % 360;
}
function cardinalPt(deg) {
  const names = ['norte', 'nordeste', 'leste', 'sudeste', 'sul', 'sudoeste', 'oeste', 'noroeste'];
  return names[Math.round(((deg % 360) + 360) % 360 / 45) % 8];
}
function outsideDiagnostic(pos, bounds) {
  if (!pos || !bounds) return null;
  const inside = pos.lat >= bounds.minLat && pos.lat <= bounds.maxLat &&
    pos.lon >= bounds.minLon && pos.lon <= bounds.maxLon;
  const nearest = {
    lat: Math.min(bounds.maxLat, Math.max(bounds.minLat, pos.lat)),
    lon: Math.min(bounds.maxLon, Math.max(bounds.minLon, pos.lon))
  };
  const distance = inside ? 0 : haversineMeters(pos, nearest);
  const bearing = inside ? 0 : bearingDegrees(pos, nearest);
  return { inside, nearest, distance, bearing, direction: cardinalPt(bearing) };
}

/* ================= Exportadores ================= */

function markersToGeoJson(markers) {
  return JSON.stringify({
    type: 'FeatureCollection',
    features: markers.filter(m => Number.isFinite(m.lat) && Number.isFinite(m.lon)).map(m => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [m.lon, m.lat] },
      properties: { nome: m.name, observacao: m.note || '', criadoEm: m.createdAt || null }
    }))
  }, null, 2);
}

function markersToKml(markers) {
  const placemarks = markers.filter(m => Number.isFinite(m.lat) && Number.isFinite(m.lon)).map(m =>
    '  <Placemark>\n    <name>' + escapeXml(m.name) + '</name>\n' +
    (m.note ? '    <description>' + escapeXml(m.note) + '</description>\n' : '') +
    '    <Point><coordinates>' + m.lon + ',' + m.lat + ',0</coordinates></Point>\n  </Placemark>'
  ).join('\n');
  return '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<kml xmlns="http://www.opengis.net/kml/2.2">\n<Document>\n  <name>Marcadores — Mapa de Campo</name>\n' +
    placemarks + '\n</Document>\n</kml>\n';
}

function trackToGpx(track) {
  const pts = track.points.map(p =>
    '      <trkpt lat="' + p.lat + '" lon="' + p.lon + '">' +
    (Number.isFinite(p.alt) ? '<ele>' + p.alt + '</ele>' : '') +
    '<time>' + new Date(p.t).toISOString() + '</time></trkpt>'
  ).join('\n');
  return '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<gpx version="1.1" creator="Mapa de Campo" xmlns="http://www.topografix.com/GPX/1/1">\n' +
    '  <trk>\n    <name>' + escapeXml(track.name) + '</name>\n    <trkseg>\n' +
    pts + '\n    </trkseg>\n  </trk>\n</gpx>\n';
}

function trackDistanceMeters(track) {
  return track && track.points ? pathDistanceMeters(track.points) : 0;
}

/* ================= Aplicativo (navegador) ================= */

const IS_BROWSER = typeof window !== 'undefined' && typeof document !== 'undefined';

if (IS_BROWSER) {
  const $ = (id) => document.getElementById(id);
  const els = {};
  const PDFJS_WORKER = 'vendor/pdf.worker.min.js';

  const state = {
    pdfDoc: null, pdfPage: null, pageW: 0, pageH: 0, pageCount: 0,
    view: { scale: 1, ox: 0, oy: 0 }, fitScale: 1, rendered: null,
    file: null, /* {name, size, lastModified, key} */
    autoPoints: null, autoInfo: null, georef: null, georefLabel: '',
    markers: [], tracks: [], calibrations: {},
    mode: 'navigate', measureKind: 'distance', measurePoints: [],
    calibNeeded: 0, calibPoints: [],
    gpsWatchId: null, gpsPos: null, follow: false,
    recording: null, recordingTimer: null,
    pendingMarker: null, gotoTarget: null,
    deferredInstall: null,
    /* v2 (satélite/talhões/desenho/offline), guardado no mesmo estado. */
    mapMode: 'satellite', baseLayer: 'satellite',
    fields: [], drawings: [], generatedPdfs: [], offlineMeta: {},
    pdfLabels: [], pdfBounds: null, labelStatus: '',
    layers: { fields: true, labels: true, markers: true, drawings: true, tracks: true },
    pdfOverlay: { enabled: true, opacity: 0.75 }
  };

  /* ---------- IndexedDB ---------- */
  function openDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('mapa-de-campo', 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore('files');
        req.result.createObjectStore('state');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  async function idbOp(store, mode, fn) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(store, mode);
      const req = fn(tx.objectStore(store));
      tx.oncomplete = () => { db.close(); resolve(req ? req.result : undefined); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    });
  }
  const idbGet = (store, key) => idbOp(store, 'readonly', (s) => s.get(key));
  const idbPut = (store, key, value) => idbOp(store, 'readwrite', (s) => s.put(value, key));
  const idbDelete = (store, key) => idbOp(store, 'readwrite', (s) => s.delete(key));

  let saveTimer = null;
  function saveState() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      idbPut('state', 'app', {
        markers: state.markers, tracks: state.tracks,
        calibrations: state.calibrations, follow: state.follow,
        fields: state.fields, drawings: state.drawings,
        generatedPdfs: state.generatedPdfs, offlineMeta: state.offlineMeta,
        pdfLabels: state.pdfLabels, labelStatus: state.labelStatus,
        layers: state.layers, pdfOverlay: state.pdfOverlay,
        baseLayer: state.baseLayer
      }).catch((e) => console.warn('Não foi possível salvar o estado local.', e));
    }, 250);
  }

  /* ---------- Utilidades de interface ---------- */
  let toastTimer = null;
  function toast(message, ms) {
    els.toast.textContent = message;
    els.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { els.toast.hidden = true; }, ms || 3600);
  }

  function emit(name, detail) {
    try { document.dispatchEvent(new CustomEvent(name, { detail })); } catch (e) { /* sem ouvintes */ }
  }

  function download(filename, content, type) {
    const url = URL.createObjectURL(new Blob([content], { type }));
    const a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  function fileKey(meta) { return meta.name + '|' + meta.size + '|' + (meta.lastModified || 0); }

  function setMode(mode, bannerText) {
    state.mode = mode;
    els.modeBanner.hidden = mode === 'navigate';
    els.modeBannerText.textContent = bannerText || '';
    els.quickMarkerBtn.classList.toggle('active', mode === 'marker');
  }

  /* ---------- Conversões tela <-> página ---------- */
  function pageToScreen(x, y) {
    return { sx: state.view.ox + x * state.view.scale, sy: state.view.oy + (state.pageH - y) * state.view.scale };
  }
  function screenToPage(sx, sy) {
    return { x: (sx - state.view.ox) / state.view.scale, y: state.pageH - (sy - state.view.oy) / state.view.scale };
  }
  function wrapSize() { return { w: els.mapWrap.clientWidth, h: els.mapWrap.clientHeight }; }

  function fitPage() {
    if (!state.pdfPage) return;
    const { w, h } = wrapSize();
    state.fitScale = Math.min(w / state.pageW, h / state.pageH) * 0.98;
    state.view.scale = state.fitScale;
    state.view.ox = (w - state.pageW * state.view.scale) / 2;
    state.view.oy = (h - state.pageH * state.view.scale) / 2;
    previewTransform();
    scheduleRender(0);
    drawOverlay();
  }

  function zoomAt(sx, sy, factor) {
    if (!state.pdfPage) return;
    const before = screenToPage(sx, sy);
    const min = state.fitScale * 0.4, max = state.fitScale * 60;
    state.view.scale = Math.min(max, Math.max(min, state.view.scale * factor));
    state.view.ox = sx - before.x * state.view.scale;
    state.view.oy = sy - (state.pageH - before.y) * state.view.scale;
    previewTransform();
    scheduleRender(160);
    drawOverlay();
  }

  function centerOnPage(x, y, minScale) {
    const { w, h } = wrapSize();
    if (minScale && state.view.scale < minScale) state.view.scale = minScale;
    state.view.ox = w / 2 - x * state.view.scale;
    state.view.oy = h / 2 - (state.pageH - y) * state.view.scale;
    previewTransform();
    scheduleRender(0);
    drawOverlay();
  }

  /* Durante o gesto, só transformamos o canvas já renderizado (barato);
     a re-renderização nítida acontece ao parar, apenas da área visível. */
  function previewTransform() {
    if (!state.rendered) return;
    const k = state.view.scale / state.rendered.scale;
    const dx = state.view.ox - state.rendered.ox * k;
    const dy = state.view.oy - state.rendered.oy * k;
    els.pdfCanvas.style.transform = 'translate(' + dx + 'px,' + dy + 'px) scale(' + k + ')';
  }

  let renderTimer = null, renderTask = null, renderSeq = 0;
  function scheduleRender(delay) {
    clearTimeout(renderTimer);
    renderTimer = setTimeout(renderPdf, delay == null ? 160 : delay);
  }

  async function renderPdf() {
    if (!state.pdfPage) return;
    const seq = ++renderSeq;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const { w, h } = wrapSize();
    if (els.pdfCanvas.width !== Math.round(w * dpr) || els.pdfCanvas.height !== Math.round(h * dpr)) {
      els.pdfCanvas.width = Math.round(w * dpr);
      els.pdfCanvas.height = Math.round(h * dpr);
    }
    const ctx = els.pdfCanvas.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, els.pdfCanvas.width, els.pdfCanvas.height);
    /* O viewport usa a escala da tela e a transformação desloca a página;
       o canvas tem o tamanho da tela, então só a área visível é pintada,
       mesmo que a página do mapa seja enorme. */
    const viewport = state.pdfPage.getViewport({ scale: state.view.scale * dpr });
    if (renderTask) { try { renderTask.cancel(); } catch (e) { /* já terminou */ } }
    renderTask = state.pdfPage.render({
      canvasContext: ctx,
      viewport,
      transform: [1, 0, 0, 1, state.view.ox * dpr, state.view.oy * dpr]
    });
    try {
      await renderTask.promise;
      if (seq !== renderSeq) return;
      state.rendered = { scale: state.view.scale, ox: state.view.ox, oy: state.view.oy };
      els.pdfCanvas.style.transform = '';
      updateScaleInfo();
    } catch (e) {
      if (e && e.name !== 'RenderingCancelledException') {
        console.warn('Falha ao renderizar o PDF.', e);
        toast('Não consegui desenhar esta parte do mapa. Tente afastar o zoom.');
      }
    }
  }

  function approxMetersPerPageUnit() {
    if (!state.georef) return null;
    const cx = state.pageW / 2, cy = state.pageH / 2;
    const a = state.georef.pageToGeo(cx, cy);
    const b = state.georef.pageToGeo(cx + 10, cy);
    const c = state.georef.pageToGeo(cx, cy + 10);
    return (haversineMeters(a, b) + haversineMeters(a, c)) / 20;
  }

  function updateScaleInfo() {
    if (!state.pdfPage) { els.scaleInfo.hidden = true; return; }
    const zoomPct = Math.round(state.view.scale / state.fitScale * 100);
    const mPerUnit = approxMetersPerPageUnit();
    els.scaleInfo.hidden = false;
    els.scaleInfo.textContent = mPerUnit
      ? 'Zoom ' + zoomPct + '% · 100 px ≈ ' + formatDistance(100 / state.view.scale * mPerUnit)
      : 'Zoom ' + zoomPct + '%';
  }

  /* ---------- Desenho das sobreposições ---------- */
  function drawOverlay() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const { w, h } = wrapSize();
    if (els.overlayCanvas.width !== Math.round(w * dpr) || els.overlayCanvas.height !== Math.round(h * dpr)) {
      els.overlayCanvas.width = Math.round(w * dpr);
      els.overlayCanvas.height = Math.round(h * dpr);
    }
    const ctx = els.overlayCanvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (!state.pdfPage) return;

    const drawTrack = (points, color, width) => {
      ctx.beginPath();
      let started = false;
      for (const p of points) {
        const page = (Number.isFinite(p.x) && Number.isFinite(p.y)) ? p
          : (state.georef ? state.georef.geoToPage(p.lat, p.lon) : null);
        if (!page) continue;
        const s = pageToScreen(page.x, page.y);
        if (!started) { ctx.moveTo(s.sx, s.sy); started = true; } else ctx.lineTo(s.sx, s.sy);
      }
      ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineJoin = 'round'; ctx.stroke();
    };
    for (const track of state.tracks) drawTrack(track.points, '#7c3aedcc', 3);
    if (state.recording) drawTrack(state.recording.points, '#c0261e', 4);

    /* Medição */
    if (state.measurePoints.length) {
      ctx.beginPath();
      state.measurePoints.forEach((p, i) => {
        const s = pageToScreen(p.x, p.y);
        if (i === 0) ctx.moveTo(s.sx, s.sy); else ctx.lineTo(s.sx, s.sy);
      });
      if (state.measureKind === 'area' && state.measurePoints.length > 2) {
        ctx.closePath();
        ctx.fillStyle = '#f59e0b33'; ctx.fill();
      }
      ctx.strokeStyle = '#d97706'; ctx.lineWidth = 3; ctx.stroke();
      for (const p of state.measurePoints) {
        const s = pageToScreen(p.x, p.y);
        ctx.beginPath(); ctx.arc(s.sx, s.sy, 6, 0, Math.PI * 2);
        ctx.fillStyle = '#fff'; ctx.fill(); ctx.strokeStyle = '#d97706'; ctx.lineWidth = 3; ctx.stroke();
      }
    }

    /* Pontos de calibração em andamento */
    state.calibPoints.forEach((p, i) => {
      const s = pageToScreen(p.x, p.y);
      ctx.strokeStyle = '#b3261e'; ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(s.sx - 10, s.sy); ctx.lineTo(s.sx + 10, s.sy);
      ctx.moveTo(s.sx, s.sy - 10); ctx.lineTo(s.sx, s.sy + 10);
      ctx.stroke();
      ctx.fillStyle = '#b3261e'; ctx.font = 'bold 13px system-ui';
      ctx.fillText(String(i + 1), s.sx + 12, s.sy - 8);
    });

    /* Marcadores */
    for (const m of state.markers) {
      const page = (Number.isFinite(m.x) && Number.isFinite(m.y)) ? m
        : (state.georef && Number.isFinite(m.lat) ? state.georef.geoToPage(m.lat, m.lon) : null);
      if (!page) continue;
      const s = pageToScreen(page.x, page.y);
      ctx.beginPath();
      ctx.moveTo(s.sx, s.sy);
      ctx.quadraticCurveTo(s.sx - 11, s.sy - 16, s.sx - 8, s.sy - 24);
      ctx.arc(s.sx, s.sy - 24, 8, Math.PI, 0);
      ctx.quadraticCurveTo(s.sx + 11, s.sy - 16, s.sx, s.sy);
      ctx.fillStyle = '#c0261e'; ctx.fill();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.stroke();
      ctx.beginPath(); ctx.arc(s.sx, s.sy - 24, 3.2, 0, Math.PI * 2);
      ctx.fillStyle = '#fff'; ctx.fill();
    }

    /* Alvo de "ir para coordenada" */
    if (state.gotoTarget) {
      const s = pageToScreen(state.gotoTarget.x, state.gotoTarget.y);
      ctx.strokeStyle = '#14532d'; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(s.sx, s.sy, 14, 0, Math.PI * 2); ctx.stroke();
      ctx.beginPath(); ctx.arc(s.sx, s.sy, 3, 0, Math.PI * 2);
      ctx.fillStyle = '#14532d'; ctx.fill();
    }

    /* Posição GPS */
    if (state.gpsPos && state.georef) {
      const page = state.georef.geoToPage(state.gpsPos.lat, state.gpsPos.lon);
      const s = pageToScreen(page.x, page.y);
      const mPerUnit = approxMetersPerPageUnit();
      if (mPerUnit && Number.isFinite(state.gpsPos.accuracy)) {
        const rPx = state.gpsPos.accuracy / mPerUnit * state.view.scale;
        if (rPx > 4) {
          ctx.beginPath(); ctx.arc(s.sx, s.sy, Math.min(rPx, 400), 0, Math.PI * 2);
          ctx.fillStyle = '#2563eb26'; ctx.fill();
          ctx.strokeStyle = '#2563eb66'; ctx.lineWidth = 1.5; ctx.stroke();
        }
      }
      ctx.beginPath(); ctx.arc(s.sx, s.sy, 9, 0, Math.PI * 2);
      ctx.fillStyle = '#2563eb'; ctx.fill();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 3; ctx.stroke();
    }
  }

  /* ---------- Abertura do PDF e georreferenciamento ---------- */
  function rebuildGeoref() {
    const manual = state.file ? state.calibrations[state.file.key] : null;
    if (manual && manual.length >= 2) {
      state.georef = buildGeoref(manual);
      state.georefLabel = 'calibração manual (' + manual.length + ' pontos)';
    } else if (state.autoPoints) {
      state.georef = buildGeoref(state.autoPoints);
      state.georefLabel = (state.autoInfo && state.autoInfo.source) || 'georreferenciamento do PDF';
    } else {
      state.georef = null;
      state.georefLabel = '';
    }
    state.pdfBounds = pageGeoBounds(state.georef, state.pageW, state.pageH);
    updateGeorefStatus();
    updateScaleInfo();
    drawOverlay();
    emit('mapa:georef', { bounds: state.pdfBounds });
  }

  function updateGeorefStatus() {
    if (!state.pdfPage) {
      els.georefStatus.textContent = 'Georreferenciamento: aguardando mapa.';
      return;
    }
    const pagesNote = state.pageCount > 1
      ? ' O PDF tem ' + state.pageCount + ' páginas; esta versão mostra a primeira.' : '';
    if (state.georef) {
      const epsg = state.autoInfo && state.autoInfo.epsg ? ' EPSG:' + state.autoInfo.epsg + '.' : '';
      const b = state.pdfBounds;
      const boundsNote = b ? ' Limites lidos: latitude ' +
        b.minLat.toFixed(6).replace('.', ',') + ' a ' + b.maxLat.toFixed(6).replace('.', ',') +
        '; longitude ' + b.minLon.toFixed(6).replace('.', ',') + ' a ' +
        b.maxLon.toFixed(6).replace('.', ',') + '.' : '';
      els.georefStatus.textContent = 'Georreferenciamento ativo: ' + state.georefLabel +
        ', transformação ' + state.georef.kind + '.' + epsg + boundsNote + pagesNote;
    } else {
      els.georefStatus.textContent = 'Não encontrei georreferenciamento legível neste PDF. ' +
        'O mapa abre normalmente, mas o GPS só aparece depois da calibração manual (aba Mais).' + pagesNote;
    }
  }

  async function openPdf(blob, meta, options) {
    const opts = options || {};
    if (typeof pdfjsLib === 'undefined') {
      toast('A biblioteca de leitura de PDF não carregou. Recarregue a página; se persistir, confira se a pasta vendor foi hospedada junto.');
      return;
    }
    pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER;
    toast('Abrindo ' + meta.name + '…', 8000);
    const buffer = await blob.arrayBuffer();

    /* 1) Varredura rápida dos bytes; 2) pdf-lib se os dicionários
       estiverem comprimidos. Feito antes do PDF.js, que transfere o buffer. */
    let geo = null;
    try { geo = parseGeoPdfBytes(new Uint8Array(buffer)); } catch (e) { console.warn(e); }
    if ((!geo || !geo.points) && typeof PDFLib !== 'undefined') {
      try {
        const viaLib = await parseGeoPdfWithPdfLib(buffer.slice(0), PDFLib);
        if (viaLib) geo = viaLib;
      } catch (e) { console.warn('pdf-lib não leu o georreferenciamento.', e); }
    }

    let doc;
    try {
      doc = await pdfjsLib.getDocument({ data: buffer }).promise;
    } catch (e) {
      console.warn(e);
      toast(e && e.name === 'PasswordException'
        ? 'Este PDF está protegido por senha e não pode ser aberto.'
        : 'Não consegui abrir este arquivo. Confira se é um PDF válido.');
      return;
    }
    const page = await doc.getPage(1);
    const vp1 = page.getViewport({ scale: 1 });

    state.pdfDoc = doc;
    state.pdfPage = page;
    state.pageCount = doc.numPages;
    state.pageW = vp1.width;
    state.pageH = vp1.height;
    state.file = Object.assign({}, meta, { key: fileKey(meta) });
    state.rendered = null;
    state.measurePoints = [];
    state.gotoTarget = null;

    if (geo && geo.normalized && geo.raw) {
      const reg = registrationFromArrays(geo.raw.gpts, geo.raw.lpts, geo.bbox, state.pageW, state.pageH);
      geo.points = reg ? reg.points : null;
      geo.normalized = false;
    }
    state.autoPoints = geo && geo.points ? geo.points : null;
    state.autoInfo = geo ? { source: geo.source, epsg: geo.epsg || null } : null;

    els.fileName.textContent = meta.name;
    els.emptyState.style.display = 'none';
    els.emptyState.hidden = true;
    fitPage();
    rebuildGeoref();
    updateOutsideWarning();

    if (opts.save) {
      try {
        await idbPut('files', 'current', { blob, meta });
        requestPersistentStorage(false);
        updateStorageStatus();
      } catch (e) {
        console.warn(e);
        toast('O mapa abriu, mas não coube no armazenamento do aparelho para reabrir depois.');
      }
    }
    emit('mapa:pdf-open', { file: state.file, bounds: state.pdfBounds });
    toast(state.georef
      ? 'Mapa aberto com georreferenciamento. Ligue o GPS no botão ◎.'
      : 'Mapa aberto. Sem georreferenciamento legível: calibre na aba Mais para usar o GPS.');
  }

  /* ---------- Gestos: arrastar, pinça, toque e pressionar ---------- */
  function setupGestures() {
    const pointers = new Map();
    let lastPinch = null;
    let downInfo = null;
    let longPressTimer = null;

    const localPos = (e) => {
      const rect = els.mapWrap.getBoundingClientRect();
      return { sx: e.clientX - rect.left, sy: e.clientY - rect.top };
    };
    const cancelLongPress = () => clearTimeout(longPressTimer);

    els.mapWrap.addEventListener('pointerdown', (e) => {
      if (state.mapMode !== 'geopdf' || e.target.closest('button') || !state.pdfPage) return;
      els.mapWrap.setPointerCapture(e.pointerId);
      const pos = localPos(e);
      pointers.set(e.pointerId, pos);
      if (pointers.size === 1) {
        downInfo = { x: pos.sx, y: pos.sy, t: Date.now(), moved: false };
        cancelLongPress();
        if (state.mode === 'navigate') {
          longPressTimer = setTimeout(() => {
            if (downInfo && !downInfo.moved) {
              if (navigator.vibrate) navigator.vibrate(40);
              openMarkerDialog(screenToPage(pos.sx, pos.sy), 'toque longo');
              downInfo = null;
            }
          }, 650);
        }
      } else if (pointers.size === 2) {
        cancelLongPress();
        const [p1, p2] = Array.from(pointers.values());
        lastPinch = {
          dist: Math.hypot(p1.sx - p2.sx, p1.sy - p2.sy),
          cx: (p1.sx + p2.sx) / 2, cy: (p1.sy + p2.sy) / 2
        };
        if (downInfo) downInfo.moved = true;
      }
    });

    els.mapWrap.addEventListener('pointermove', (e) => {
      if (!pointers.has(e.pointerId)) return;
      const pos = localPos(e);
      const prev = pointers.get(e.pointerId);
      pointers.set(e.pointerId, pos);
      if (pointers.size === 2 && lastPinch) {
        const [p1, p2] = Array.from(pointers.values());
        const dist = Math.hypot(p1.sx - p2.sx, p1.sy - p2.sy);
        const cx = (p1.sx + p2.sx) / 2, cy = (p1.sy + p2.sy) / 2;
        state.view.ox += cx - lastPinch.cx;
        state.view.oy += cy - lastPinch.cy;
        if (lastPinch.dist > 0) zoomAt(cx, cy, dist / lastPinch.dist);
        lastPinch = { dist, cx, cy };
        previewTransform();
        drawOverlay();
      } else if (pointers.size === 1) {
        const dx = pos.sx - prev.sx, dy = pos.sy - prev.sy;
        if (downInfo && Math.hypot(pos.sx - downInfo.x, pos.sy - downInfo.y) > 8) {
          downInfo.moved = true;
          cancelLongPress();
        }
        if (downInfo && downInfo.moved) {
          state.view.ox += dx;
          state.view.oy += dy;
          previewTransform();
          scheduleRender(200);
          drawOverlay();
        }
      }
    });

    const endPointer = (e) => {
      const wasTap = pointers.size === 1 && downInfo && !downInfo.moved &&
        Date.now() - downInfo.t < 450;
      const pos = localPos(e);
      pointers.delete(e.pointerId);
      if (pointers.size < 2) lastPinch = null;
      cancelLongPress();
      if (wasTap && state.pdfPage) handleTap(screenToPage(pos.sx, pos.sy));
      if (pointers.size === 0) { downInfo = null; scheduleRender(60); }
    };
    els.mapWrap.addEventListener('pointerup', endPointer);
    els.mapWrap.addEventListener('pointercancel', endPointer);

    els.mapWrap.addEventListener('wheel', (e) => {
      if (state.mapMode !== 'geopdf' || !state.pdfPage) return;
      e.preventDefault();
      const pos = localPos(e);
      zoomAt(pos.sx, pos.sy, e.deltaY < 0 ? 1.15 : 1 / 1.15);
    }, { passive: false });
  }

  function handleTap(pagePoint) {
    if (state.mode === 'marker') {
      setMode('navigate');
      openMarkerDialog(pagePoint, 'toque no mapa');
    } else if (state.mode === 'measure') {
      const geo = state.georef ? state.georef.pageToGeo(pagePoint.x, pagePoint.y) : null;
      state.measurePoints.push({ x: pagePoint.x, y: pagePoint.y, lat: geo ? geo.lat : null, lon: geo ? geo.lon : null });
      updateMeasureResult();
      drawOverlay();
    } else if (state.mode === 'calibrate') {
      state.calibPoints.push({ x: pagePoint.x, y: pagePoint.y });
      drawOverlay();
      if (state.calibPoints.length >= state.calibNeeded) {
        setMode('navigate');
        renderCalibForm();
        switchTab('mais');
        toast('Agora informe a latitude e longitude de cada ponto tocado.');
      } else {
        els.modeBannerText.textContent = 'Calibração: toque no ponto ' +
          (state.calibPoints.length + 1) + ' de ' + state.calibNeeded + ' no mapa.';
      }
    } else if (state.georef) {
      const geo = state.georef.pageToGeo(pagePoint.x, pagePoint.y);
      toast('Ponto tocado: ' + geo.lat.toFixed(6).replace('.', ',') + ', ' +
        geo.lon.toFixed(6).replace('.', ','));
    }
  }

  /* ---------- GPS ---------- */
  function updateOutsideWarning() {
    let outside = false;
    if (state.gpsPos && state.georef && state.pdfPage) {
      const p = state.georef.geoToPage(state.gpsPos.lat, state.gpsPos.lon);
      outside = p.x < 0 || p.y < 0 || p.x > state.pageW || p.y > state.pageH;
      const diag = outsideDiagnostic(state.gpsPos, state.pdfBounds);
      const textEl = document.getElementById('outsideText');
      if (outside && diag && textEl) {
        textEl.textContent = 'Sua posição está fora da área deste mapa: cerca de ' +
          formatDistance(diag.distance) + ' até a borda, para ' + diag.direction + '.';
      }
    }
    els.outsideWarning.hidden = !outside;
    emit('mapa:outside', { outside });
    return outside;
  }

  function onGpsPosition(position) {
    const c = position.coords;
    state.gpsPos = {
      lat: c.latitude, lon: c.longitude, accuracy: c.accuracy,
      speed: c.speed, altitude: c.altitude, t: position.timestamp || Date.now()
    };
    els.gpsChip.textContent = 'GPS ±' + Math.round(c.accuracy) + ' m';
    els.gpsChip.className = 'chip chip-on';
    els.gpsLat.textContent = c.latitude.toFixed(6).replace('.', ',');
    els.gpsLon.textContent = c.longitude.toFixed(6).replace('.', ',');
    els.gpsAcc.textContent = '±' + Math.round(c.accuracy) + ' m';
    els.gpsSpeed.textContent = Number.isFinite(c.speed) && c.speed != null
      ? (c.speed * 3.6).toFixed(1).replace('.', ',') + ' km/h' : '—';

    const outside = updateOutsideWarning();
    if (state.follow && state.mapMode === 'geopdf' && state.georef && state.pdfPage && !outside) {
      const p = state.georef.geoToPage(c.latitude, c.longitude);
      centerOnPage(p.x, p.y);
    }
    if (state.recording) {
      const pts = state.recording.points;
      const last = pts[pts.length - 1];
      const page = state.georef ? state.georef.geoToPage(c.latitude, c.longitude) : null;
      if (!last || haversineMeters(last, state.gpsPos) >= 3 || state.gpsPos.t - last.t >= 5000) {
        pts.push({
          lat: c.latitude, lon: c.longitude, t: state.gpsPos.t,
          alt: Number.isFinite(c.altitude) ? c.altitude : null,
          x: page ? page.x : null, y: page ? page.y : null
        });
        updateTrackStatus();
        saveStateSoonForRecording();
      }
    }
    drawOverlay();
    emit('mapa:gps', { pos: state.gpsPos, outside });
  }

  let recordingSaveCounter = 0;
  function saveStateSoonForRecording() {
    /* Salva a trilha em andamento de tempos em tempos, para não perder
       tudo se o Android fechar o app em campo. */
    if (++recordingSaveCounter % 10 === 0 && state.recording) {
      idbPut('state', 'recording', state.recording).catch(() => {});
    }
  }

  function onGpsError(err) {
    els.gpsChip.className = 'chip chip-warn';
    if (err.code === 1) {
      els.gpsChip.textContent = 'GPS sem permissão';
      toast('Permissão de localização negada. No Chrome: menu ⋮ → Configurações → ' +
        'Configurações do site → Localização, permita para este site e toque no ◎ de novo.', 7000);
      stopGps();
    } else if (err.code === 2) {
      els.gpsChip.textContent = 'GPS sem sinal';
      toast('Sem sinal de GPS no momento. Vá para uma área aberta e aguarde.');
    } else {
      els.gpsChip.textContent = 'GPS aguardando…';
    }
  }

  function startGps() {
    if (!('geolocation' in navigator)) {
      toast('Este aparelho/navegador não oferece geolocalização.');
      return;
    }
    if (state.gpsWatchId != null) return;
    els.gpsChip.textContent = 'GPS buscando…';
    els.gpsChip.className = 'chip chip-warn';
    state.gpsWatchId = navigator.geolocation.watchPosition(onGpsPosition, onGpsError, {
      enableHighAccuracy: true, maximumAge: 2000, timeout: 30000
    });
    els.gpsBtn.classList.add('active');
  }

  function stopGps() {
    if (state.gpsWatchId != null) navigator.geolocation.clearWatch(state.gpsWatchId);
    state.gpsWatchId = null;
    els.gpsBtn.classList.remove('active');
    if (!state.gpsPos) {
      els.gpsChip.textContent = 'GPS desligado';
      els.gpsChip.className = 'chip chip-off';
    }
  }

  /* ---------- Marcadores ---------- */
  function openMarkerDialog(pagePoint, source) {
    if (!state.pdfPage && source !== 'GPS') { toast('Importe um mapa primeiro.'); return; }
    const geo = state.georef && pagePoint
      ? state.georef.pageToGeo(pagePoint.x, pagePoint.y)
      : (source === 'GPS' && state.gpsPos ? { lat: state.gpsPos.lat, lon: state.gpsPos.lon } : null);
    state.pendingMarker = {
      x: pagePoint ? pagePoint.x : null, y: pagePoint ? pagePoint.y : null,
      lat: geo ? geo.lat : null, lon: geo ? geo.lon : null, source
    };
    els.markerCoords.textContent = geo
      ? 'Coordenadas: ' + geo.lat.toFixed(6).replace('.', ',') + ', ' + geo.lon.toFixed(6).replace('.', ',')
      : 'Sem coordenadas geográficas (mapa sem georreferenciamento): o marcador fica só na página.';
    els.markerName.value = '';
    els.markerNote.value = '';
    if (typeof els.markerDialog.showModal === 'function') els.markerDialog.showModal();
    else els.markerDialog.setAttribute('open', '');
    setTimeout(() => els.markerName.focus(), 60);
  }

  function renderMarkerList() {
    els.markerList.textContent = '';
    if (!state.markers.length) {
      const li = document.createElement('li');
      li.className = 'empty'; li.textContent = 'Nenhum marcador ainda.';
      els.markerList.appendChild(li);
      return;
    }
    for (const m of state.markers) {
      const li = document.createElement('li');
      const grow = document.createElement('div'); grow.className = 'grow';
      const name = document.createElement('div'); name.className = 'name'; name.textContent = m.name;
      const meta = document.createElement('div'); meta.className = 'meta';
      meta.textContent = (Number.isFinite(m.lat)
        ? m.lat.toFixed(6).replace('.', ',') + ', ' + m.lon.toFixed(6).replace('.', ',')
        : 'Sem coordenadas geográficas') + (m.note ? ' · ' + m.note : '');
      grow.append(name, meta);
      const goBtn = document.createElement('button');
      goBtn.type = 'button'; goBtn.className = 'btn btn-small'; goBtn.textContent = 'Ver';
      goBtn.addEventListener('click', () => {
        if (window.MapaCampoV2 && Number.isFinite(m.lat) && window.MapaCampoV2.showLatLon(m.lat, m.lon, m.name)) return;
        const page = (Number.isFinite(m.x) && Number.isFinite(m.y)) ? m
          : (state.georef ? state.georef.geoToPage(m.lat, m.lon) : null);
        if (page && state.pdfPage) centerOnPage(page.x, page.y, state.fitScale * 2);
        else toast('Importe o mapa para ver este marcador.');
      });
      const delBtn = document.createElement('button');
      delBtn.type = 'button'; delBtn.className = 'btn btn-small btn-danger'; delBtn.textContent = 'Excluir';
      delBtn.addEventListener('click', () => {
        state.markers = state.markers.filter((x) => x.id !== m.id);
        renderMarkerList(); saveState(); drawOverlay(); emit('mapa:markers');
        toast('Marcador excluído.');
      });
      li.append(grow, goBtn, delBtn);
      els.markerList.appendChild(li);
    }
  }

  /* ---------- Medição ---------- */
  function updateMeasureResult() {
    const pts = state.measurePoints;
    if (!pts.length) { els.measureResult.textContent = 'Nenhum ponto de medição.'; return; }
    const geoPts = pts.filter(p => Number.isFinite(p.lat));
    if (geoPts.length !== pts.length) {
      els.measureResult.textContent = pts.length + ' ponto(s). Sem georreferenciamento não dá para ' +
        'calcular metros/hectares; calibre o mapa na aba Mais.';
      return;
    }
    if (state.measureKind === 'distance') {
      els.measureResult.textContent = pts.length < 2
        ? '1 ponto. Toque em outro ponto do mapa.'
        : 'Distância: ' + formatDistance(pathDistanceMeters(geoPts)) +
          ' (' + pts.length + ' pontos)';
    } else {
      els.measureResult.textContent = pts.length < 3
        ? pts.length + ' ponto(s). A área precisa de pelo menos 3 pontos.'
        : 'Área: ' + formatArea(sphericalAreaSqM(geoPts)) +
          ' · perímetro: ' + formatDistance(pathDistanceMeters(geoPts.concat([geoPts[0]]))) +
          ' (' + pts.length + ' pontos)';
    }
  }

  function setMeasureKind(kind) {
    state.measureKind = kind;
    els.measureDistanceBtn.classList.toggle('active', kind === 'distance');
    els.measureAreaBtn.classList.toggle('active', kind === 'area');
    if (state.mapMode !== 'geopdf') { toast('No satélite, use Linha ou Polígono/área do desenho para medir.'); return; }
    if (!state.pdfPage) { toast('Importe um mapa primeiro.'); return; }
    setMode('measure', kind === 'distance'
      ? 'Medição de distância: toque nos pontos do mapa.'
      : 'Medição de área: toque nos vértices do polígono.');
    updateMeasureResult();
  }

  /* ---------- Trilhas ---------- */
  function updateTrackStatus() {
    if (!state.recording) {
      els.trackStatus.textContent = 'Nenhuma trilha sendo gravada.';
      return;
    }
    const r = state.recording;
    els.trackStatus.textContent = 'Gravando "' + r.name + '": ' +
      formatDistance(trackDistanceMeters(r)) + ' · ' +
      formatDuration(Date.now() - r.startedAt) + ' · ' + r.points.length + ' pontos.';
  }

  function renderTrackList() {
    els.trackList.textContent = '';
    if (!state.tracks.length) {
      const li = document.createElement('li');
      li.className = 'empty'; li.textContent = 'Nenhuma trilha salva ainda.';
      els.trackList.appendChild(li);
      return;
    }
    for (const track of state.tracks.slice().reverse()) {
      const li = document.createElement('li');
      const grow = document.createElement('div'); grow.className = 'grow';
      const name = document.createElement('div'); name.className = 'name'; name.textContent = track.name;
      const meta = document.createElement('div'); meta.className = 'meta';
      meta.textContent = formatDistance(trackDistanceMeters(track)) + ' · ' +
        formatDuration((track.endedAt || track.startedAt) - track.startedAt) + ' · ' +
        track.points.length + ' pontos · ' + new Date(track.startedAt).toLocaleString('pt-BR');
      grow.append(name, meta);
      const gpxBtn = document.createElement('button');
      gpxBtn.type = 'button'; gpxBtn.className = 'btn btn-small'; gpxBtn.textContent = 'GPX';
      gpxBtn.addEventListener('click', () =>
        download(track.name.replace(/[^\w-]+/g, '_') + '.gpx', trackToGpx(track), 'application/gpx+xml'));
      const delBtn = document.createElement('button');
      delBtn.type = 'button'; delBtn.className = 'btn btn-small btn-danger'; delBtn.textContent = 'Excluir';
      delBtn.addEventListener('click', () => {
        state.tracks = state.tracks.filter((x) => x.id !== track.id);
        renderTrackList(); saveState(); drawOverlay(); emit('mapa:tracks');
        toast('Trilha excluída.');
      });
      li.append(grow, gpxBtn, delBtn);
      els.trackList.appendChild(li);
    }
  }

  /* ---------- Calibração manual ---------- */
  function startCalibration(needed) {
    if (!state.pdfPage) { toast('Importe um mapa primeiro.'); return; }
    if (window.MapaCampoV2) window.MapaCampoV2.setMapMode('geopdf');
    state.calibNeeded = needed;
    state.calibPoints = [];
    els.calibForm.textContent = '';
    setMode('calibrate', 'Calibração: toque no ponto 1 de ' + needed +
      ' (um local conhecido, como um canto ou cruzamento).');
    drawOverlay();
    toast('Toque no mapa nos pontos conhecidos, na ordem que você vai informar as coordenadas.');
  }

  function renderCalibForm() {
    els.calibForm.textContent = '';
    const inputs = [];
    state.calibPoints.forEach((p, i) => {
      const box = document.createElement('div'); box.className = 'calib-row';
      const title = document.createElement('strong');
      title.textContent = 'Ponto ' + (i + 1) + ' tocado no mapa';
      const row = document.createElement('div'); row.className = 'row';
      const lat = document.createElement('input');
      lat.placeholder = 'Latitude'; lat.inputMode = 'decimal'; lat.setAttribute('aria-label', 'Latitude do ponto ' + (i + 1));
      const lon = document.createElement('input');
      lon.placeholder = 'Longitude'; lon.inputMode = 'decimal'; lon.setAttribute('aria-label', 'Longitude do ponto ' + (i + 1));
      row.append(lat, lon);
      box.append(title, row);
      els.calibForm.appendChild(box);
      inputs.push({ lat, lon });
    });
    const saveBtn = document.createElement('button');
    saveBtn.type = 'button'; saveBtn.className = 'btn btn-primary';
    saveBtn.textContent = 'Salvar calibração';
    saveBtn.addEventListener('click', () => {
      const points = [];
      for (let i = 0; i < inputs.length; i++) {
        const lat = parseCoordInput(inputs[i].lat.value);
        const lon = parseCoordInput(inputs[i].lon.value);
        if (!Number.isFinite(lat) || Math.abs(lat) > 90 || !Number.isFinite(lon) || Math.abs(lon) > 180) {
          toast('Confira a latitude/longitude do ponto ' + (i + 1) + '.');
          return;
        }
        points.push({ x: state.calibPoints[i].x, y: state.calibPoints[i].y, lat, lon });
      }
      if (!buildGeoref(points)) { toast('Pontos inválidos para calibrar. Tente pontos mais afastados.'); return; }
      state.calibrations[state.file.key] = points;
      state.calibPoints = [];
      els.calibForm.textContent = '';
      saveState();
      rebuildGeoref();
      updateOutsideWarning();
      toast('Calibração salva para este arquivo. Ligue o GPS e confira sua posição.');
    });
    els.calibForm.appendChild(saveBtn);
  }

  /* ---------- Armazenamento ---------- */
  async function requestPersistentStorage(announce) {
    if (!navigator.storage || !navigator.storage.persist) {
      if (announce) toast('Este navegador não oferece armazenamento permanente.');
      return false;
    }
    try {
      const granted = await navigator.storage.persist();
      if (announce) toast(granted
        ? 'Armazenamento permanente concedido: o Android não deve apagar o mapa guardado.'
        : 'O navegador não concedeu armazenamento permanente agora. Instalar o app ajuda a conseguir.');
      updateStorageStatus();
      return granted;
    } catch (e) { return false; }
  }

  async function updateStorageStatus() {
    if (!navigator.storage || !navigator.storage.estimate) {
      els.storageStatus.textContent = 'Armazenamento local: não foi possível verificar.';
      return;
    }
    try {
      const est = await navigator.storage.estimate();
      const persisted = navigator.storage.persisted ? await navigator.storage.persisted() : false;
      const mb = (n) => (n / 1048576).toFixed(1).replace('.', ',') + ' MB';
      els.storageStatus.textContent = 'Usando ' + mb(est.usage || 0) + ' de ' + mb(est.quota || 0) +
        ' disponíveis para este app. Armazenamento permanente: ' + (persisted ? 'sim' : 'não') + '.';
    } catch (e) {
      els.storageStatus.textContent = 'Armazenamento local: não foi possível verificar.';
    }
  }

  /* ---------- Abas ---------- */
  function switchTab(tab) {
    document.querySelectorAll('#bottomNav button').forEach((b) =>
      b.classList.toggle('active', b.dataset.tab === tab));
    document.querySelectorAll('.panel').forEach((p) => { p.hidden = p.dataset.panel !== tab; });
    emit('mapa:tab', { tab });
  }

  /* ---------- Inicialização ---------- */
  async function initApp() {
    ['mapWrap', 'pdfCanvas', 'overlayCanvas', 'emptyState', 'fileName', 'gpsChip',
     'outsideWarning', 'modeBanner', 'modeBannerText', 'modeCancel', 'toast',
     'zoomIn', 'zoomOut', 'fitBtn', 'gpsBtn', 'quickMarkerBtn', 'scaleInfo',
     'fileInput', 'georefStatus', 'installBtn', 'gpsLat', 'gpsLon', 'gpsAcc',
     'gpsSpeed', 'followCheck', 'gotoLat', 'gotoLon', 'gotoBtn',
     'markerAtGpsBtn', 'markerByTapBtn', 'markerList', 'exportGeoJsonBtn',
     'exportKmlBtn', 'measureDistanceBtn', 'measureAreaBtn', 'measureUndoBtn',
     'measureClearBtn', 'measureResult', 'trackStartBtn', 'trackStopBtn',
     'trackStatus', 'trackList', 'calib2Btn', 'calib3Btn', 'calibClearBtn',
     'calibForm', 'storageStatus', 'persistBtn', 'clearMapBtn',
     'markerDialog', 'markerForm', 'markerCoords', 'markerName', 'markerNote',
     'markerCancelBtn'].forEach((id) => { els[id] = $(id); });

    setupGestures();

    document.querySelectorAll('[data-action="import"]').forEach((b) =>
      b.addEventListener('click', () => els.fileInput.click()));
    els.fileInput.addEventListener('change', async () => {
      const file = els.fileInput.files && els.fileInput.files[0];
      els.fileInput.value = '';
      if (!file) return;
      await openPdf(file, { name: file.name, size: file.size, lastModified: file.lastModified }, { save: true });
    });

    els.zoomIn.addEventListener('click', () => { if (state.mapMode === 'satellite' && window.MapaCampoV2) window.MapaCampoV2.zoom(1); else { const s = wrapSize(); zoomAt(s.w / 2, s.h / 2, 1.4); } });
    els.zoomOut.addEventListener('click', () => { if (state.mapMode === 'satellite' && window.MapaCampoV2) window.MapaCampoV2.zoom(-1); else { const s = wrapSize(); zoomAt(s.w / 2, s.h / 2, 1 / 1.4); } });
    els.fitBtn.addEventListener('click', () => { if (state.mapMode === 'satellite' && window.MapaCampoV2) window.MapaCampoV2.fit(); else fitPage(); });
    els.gpsBtn.addEventListener('click', () => {
      if (state.mapMode === 'satellite' && window.MapaCampoV2) { window.MapaCampoV2.gpsButton(); return; }
      if (state.gpsWatchId == null) startGps();
      else if (state.gpsPos && state.georef && state.pdfPage) {
        const p = state.georef.geoToPage(state.gpsPos.lat, state.gpsPos.lon);
        centerOnPage(p.x, p.y, state.fitScale * 2);
        if (updateOutsideWarning()) {
          const diag = outsideDiagnostic(state.gpsPos, state.pdfBounds);
          toast(diag ? 'Sua posição está fora da área deste mapa: cerca de ' +
            formatDistance(diag.distance) + ' até a borda, para ' + diag.direction + '.'
            : 'Sua posição está fora da área deste mapa.', 6500);
        }
      } else if (!state.georef && state.pdfPage) {
        toast('GPS ligado, mas este mapa precisa de georreferenciamento ou calibração para mostrar o ponto.');
      }
    });
    els.quickMarkerBtn.addEventListener('click', () => {
      if (state.mapMode === 'satellite' && window.MapaCampoV2) { window.MapaCampoV2.quickMarker(); return; }
      if (!state.pdfPage) { toast('Importe um mapa primeiro.'); return; }
      setMode('marker', 'Toque no mapa onde quer o marcador.');
    });
    els.modeCancel.addEventListener('click', () => {
      setMode('navigate');
      state.calibPoints = [];
      drawOverlay();
    });
    els.followCheck.addEventListener('change', () => {
      state.follow = els.followCheck.checked;
      saveState();
    });

    els.gotoBtn.addEventListener('click', () => {
      const lat = parseCoordInput(els.gotoLat.value);
      const lon = parseCoordInput(els.gotoLon.value);
      if (!Number.isFinite(lat) || Math.abs(lat) > 90 || !Number.isFinite(lon) || Math.abs(lon) > 180) {
        toast('Informe latitude e longitude válidas, ex.: -21,5500 e -45,4300.');
        return;
      }
      if (state.mapMode === 'satellite' && window.MapaCampoV2) {
        window.MapaCampoV2.showLatLon(lat, lon, 'Coordenada');
        return;
      }
      if (!state.georef || !state.pdfPage) {
        toast('Importe um mapa georreferenciado (ou calibre) para ir a uma coordenada.');
        return;
      }
      const p = state.georef.geoToPage(lat, lon);
      state.gotoTarget = p;
      centerOnPage(p.x, p.y, state.fitScale * 2);
      if (p.x < 0 || p.y < 0 || p.x > state.pageW || p.y > state.pageH) {
        toast('Essa coordenada está fora da área do mapa.');
      }
    });

    els.markerAtGpsBtn.addEventListener('click', () => {
      if (!state.gpsPos) { toast('Ligue o GPS e aguarde a posição.'); startGps(); return; }
      const page = state.georef ? state.georef.geoToPage(state.gpsPos.lat, state.gpsPos.lon) : null;
      openMarkerDialog(page, 'GPS');
    });
    els.markerByTapBtn.addEventListener('click', () => {
      if (state.mapMode === 'satellite' && window.MapaCampoV2) { window.MapaCampoV2.quickMarker(); return; }
      if (!state.pdfPage) { toast('Importe um mapa primeiro.'); return; }
      setMode('marker', 'Toque no mapa onde quer o marcador.');
    });
    els.markerCancelBtn.addEventListener('click', () => els.markerDialog.close());
    els.markerForm.addEventListener('submit', (e) => {
      e.preventDefault();
      if (!state.pendingMarker) return;
      state.markers.push(Object.assign({
        id: Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
        name: els.markerName.value.trim() || 'Marcador',
        note: els.markerNote.value.trim(),
        createdAt: new Date().toISOString()
      }, state.pendingMarker));
      state.pendingMarker = null;
      els.markerDialog.close();
      renderMarkerList(); saveState(); drawOverlay(); emit('mapa:markers');
      toast('Marcador salvo neste aparelho.');
    });
    els.exportGeoJsonBtn.addEventListener('click', () => {
      const valid = state.markers.filter(m => Number.isFinite(m.lat));
      if (!valid.length) { toast('Nenhum marcador com coordenadas para exportar.'); return; }
      download('marcadores.geojson', markersToGeoJson(state.markers), 'application/geo+json');
    });
    els.exportKmlBtn.addEventListener('click', () => {
      const valid = state.markers.filter(m => Number.isFinite(m.lat));
      if (!valid.length) { toast('Nenhum marcador com coordenadas para exportar.'); return; }
      download('marcadores.kml', markersToKml(state.markers), 'application/vnd.google-earth.kml+xml');
    });

    els.measureDistanceBtn.addEventListener('click', () => setMeasureKind('distance'));
    els.measureAreaBtn.addEventListener('click', () => setMeasureKind('area'));
    els.measureUndoBtn.addEventListener('click', () => {
      state.measurePoints.pop(); updateMeasureResult(); drawOverlay();
    });
    els.measureClearBtn.addEventListener('click', () => {
      state.measurePoints = []; updateMeasureResult(); setMode('navigate'); drawOverlay();
    });

    els.trackStartBtn.addEventListener('click', () => {
      if (state.recording) return;
      const now = new Date();
      state.recording = {
        id: Date.now().toString(36),
        name: 'Trilha ' + now.toLocaleDateString('pt-BR') + ' ' +
          now.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
        startedAt: Date.now(), endedAt: null, points: []
      };
      els.trackStartBtn.disabled = true;
      els.trackStopBtn.disabled = false;
      startGps();
      if (state.gpsPos) onGpsPosition({ coords: {
        latitude: state.gpsPos.lat, longitude: state.gpsPos.lon,
        accuracy: state.gpsPos.accuracy, speed: state.gpsPos.speed,
        altitude: state.gpsPos.altitude }, timestamp: Date.now() });
      state.recordingTimer = setInterval(updateTrackStatus, 1000);
      updateTrackStatus();
      toast('Gravação de trilha iniciada. Mantenha o GPS ligado.');
    });
    els.trackStopBtn.addEventListener('click', async () => {
      if (!state.recording) return;
      clearInterval(state.recordingTimer);
      state.recording.endedAt = Date.now();
      const finished = state.recording;
      state.recording = null;
      els.trackStartBtn.disabled = false;
      els.trackStopBtn.disabled = true;
      if (finished.points.length >= 2) {
        state.tracks.push(finished);
        toast('Trilha salva: ' + formatDistance(trackDistanceMeters(finished)) + '.');
      } else {
        toast('Trilha descartada: poucos pontos de GPS.');
      }
      try { await idbDelete('state', 'recording'); } catch (e) { /* sem registro */ }
      renderTrackList(); updateTrackStatus(); saveState(); drawOverlay(); emit('mapa:tracks');
    });

    els.calib2Btn.addEventListener('click', () => startCalibration(2));
    els.calib3Btn.addEventListener('click', () => startCalibration(3));
    els.calibClearBtn.addEventListener('click', () => {
      if (state.file && state.calibrations[state.file.key]) {
        delete state.calibrations[state.file.key];
        saveState(); rebuildGeoref(); updateOutsideWarning();
        toast('Calibração manual apagada.');
      } else toast('Não há calibração manual para este arquivo.');
    });

    els.persistBtn.addEventListener('click', () => requestPersistentStorage(true));
    els.clearMapBtn.addEventListener('click', async () => {
      if (!window.confirm('Apagar o mapa guardado neste aparelho? Marcadores e trilhas continuam salvos.')) return;
      try { await idbDelete('files', 'current'); } catch (e) { /* já não havia */ }
      state.pdfDoc = null; state.pdfPage = null; state.file = null;
      state.autoPoints = null; state.georef = null; state.rendered = null;
      els.fileName.textContent = 'Nenhum mapa importado';
      els.emptyState.style.display = '';
      els.emptyState.hidden = state.mapMode !== 'geopdf';
      els.outsideWarning.hidden = true;
      state.pdfLabels = []; state.pdfBounds = null; state.labelStatus = '';
      saveState(); emit('mapa:pdf-cleared');
      updateGeorefStatus(); updateScaleInfo(); drawOverlay(); updateStorageStatus();
      toast('Mapa guardado apagado. Importe de novo quando quiser.');
    });

    document.querySelectorAll('#bottomNav button').forEach((b) =>
      b.addEventListener('click', () => switchTab(b.dataset.tab)));

    window.addEventListener('resize', () => { previewTransform(); scheduleRender(120); drawOverlay(); });
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      state.deferredInstall = e;
      els.installBtn.hidden = false;
    });
    els.installBtn.addEventListener('click', async () => {
      if (!state.deferredInstall) return;
      state.deferredInstall.prompt();
      await state.deferredInstall.userChoice;
      state.deferredInstall = null;
      els.installBtn.hidden = true;
    });

    if ('serviceWorker' in navigator && window.isSecureContext) {
      navigator.serviceWorker.register('sw.js').catch((e) =>
        console.warn('Service worker não registrado (offline indisponível).', e));
    }

    /* Restaura estado e o último mapa guardado. */
    try {
      const saved = await idbGet('state', 'app');
      if (saved) {
        state.markers = saved.markers || [];
        state.tracks = saved.tracks || [];
        state.calibrations = saved.calibrations || {};
        state.fields = saved.fields || [];
        state.drawings = saved.drawings || [];
        state.generatedPdfs = saved.generatedPdfs || [];
        state.offlineMeta = saved.offlineMeta || {};
        state.pdfLabels = saved.pdfLabels || [];
        state.labelStatus = saved.labelStatus || '';
        if (saved.layers) state.layers = Object.assign(state.layers, saved.layers);
        if (saved.pdfOverlay) state.pdfOverlay = Object.assign(state.pdfOverlay, saved.pdfOverlay);
        if (saved.baseLayer) state.baseLayer = saved.baseLayer;
        state.follow = !!saved.follow;
        els.followCheck.checked = state.follow;
      }
      const interrupted = await idbGet('state', 'recording');
      if (interrupted && interrupted.points && interrupted.points.length >= 2) {
        interrupted.endedAt = interrupted.points[interrupted.points.length - 1].t;
        state.tracks.push(interrupted);
        await idbDelete('state', 'recording');
        saveState();
        toast('Recuperei uma trilha que estava sendo gravada.');
      }
    } catch (e) { console.warn('Não foi possível restaurar o estado local.', e); }
    renderMarkerList();
    renderTrackList();
    emit('mapa:state-loaded');
    updateMeasureResult();
    updateTrackStatus();
    updateStorageStatus();

    try {
      const savedFile = await idbGet('files', 'current');
      if (savedFile && savedFile.blob && savedFile.meta) {
        await openPdf(savedFile.blob, savedFile.meta, { save: false });
      }
    } catch (e) { console.warn('Não foi possível reabrir o mapa guardado.', e); }
  }

  window.MapaCampoBridge = {
    state, els, toast, download, saveState, switchTab, setMode,
    idbGet, idbPut, idbDelete, startGps, stopGps, fitPage, centerOnPage,
    drawOverlay, openPdf, rebuildGeoref, updateOutsideWarning,
    renderMarkerList, renderTrackList, openMarkerDialog, emit
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initApp);
  } else {
    initApp();
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    haversineMeters, pathDistanceMeters, sphericalAreaSqM,
    formatDistance, formatArea, formatDuration, parseCoordInput,
    buildGeoref, registrationFromArrays, parseGeoPdfBytes,
    parseGeoPdfWithPdfLib, parseNumberList,
    markersToGeoJson, markersToKml, trackToGpx, trackDistanceMeters,
    geoBoundsFromPoints, pageGeoBounds, bearingDegrees, cardinalPt, outsideDiagnostic
  };
}
