/* Mapa de Campo v2 — satélite, talhões, busca, desenho, offline e reserva.
   Implementação própria. As funções puras (importadores, geometria, tiles,
   rótulos e exportadores) também rodam em Node para teste. */
'use strict';

/* ================= Funções puras ================= */
const V2_EARTH_R = 6371008.8;
const V2_DEG = Math.PI / 180;

function v2Haversine(a, b) {
  const dLat = (b.lat - a.lat) * V2_DEG;
  const dLon = (b.lon - a.lon) * V2_DEG;
  const s = Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * V2_DEG) * Math.cos(b.lat * V2_DEG) * Math.sin(dLon / 2) ** 2;
  return 2 * V2_EARTH_R * Math.asin(Math.min(1, Math.sqrt(s)));
}
function v2PathDistance(points) {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += v2Haversine(points[i - 1], points[i]);
  return total;
}
function v2RingAreaSqM(ring) {
  /* ring: [[lon,lat],...] */
  if (!ring || ring.length < 3) return 0;
  let total = 0;
  for (let i = 0; i < ring.length; i++) {
    const p1 = ring[i], p2 = ring[(i + 1) % ring.length];
    total += (p2[0] - p1[0]) * V2_DEG * (2 + Math.sin(p1[1] * V2_DEG) + Math.sin(p2[1] * V2_DEG));
  }
  return Math.abs(total * V2_EARTH_R * V2_EARTH_R / 2);
}
function geometryAreaHa(geometry) {
  if (!geometry) return 0;
  const polyArea = (rings) => {
    if (!rings || !rings.length) return 0;
    let area = v2RingAreaSqM(rings[0]);
    for (let i = 1; i < rings.length; i++) area -= v2RingAreaSqM(rings[i]);
    return Math.max(0, area) / 10000;
  };
  if (geometry.type === 'Polygon') return polyArea(geometry.coordinates);
  if (geometry.type === 'MultiPolygon') {
    return geometry.coordinates.reduce((sum, rings) => sum + polyArea(rings), 0);
  }
  return 0;
}
function geometryBounds(geometry) {
  let minLat = 90, maxLat = -90, minLon = 180, maxLon = -180, found = false;
  const visit = (coords) => {
    if (!Array.isArray(coords)) return;
    if (typeof coords[0] === 'number' && typeof coords[1] === 'number') {
      const lon = coords[0], lat = coords[1];
      if (Number.isFinite(lat) && Number.isFinite(lon)) {
        found = true;
        minLat = Math.min(minLat, lat); maxLat = Math.max(maxLat, lat);
        minLon = Math.min(minLon, lon); maxLon = Math.max(maxLon, lon);
      }
      return;
    }
    coords.forEach(visit);
  };
  if (geometry) visit(geometry.coordinates);
  return found ? { minLat, maxLat, minLon, maxLon } : null;
}
function geometryCentroid(geometry) {
  const b = geometryBounds(geometry);
  if (!b) return null;
  /* Centroide planar do maior anel externo; cai para o centro dos limites. */
  let ring = null;
  if (geometry.type === 'Polygon') ring = geometry.coordinates[0];
  if (geometry.type === 'MultiPolygon') {
    ring = geometry.coordinates.map(r => r[0]).sort((a, c) => c.length - a.length)[0];
  }
  if (ring && ring.length >= 3) {
    let area2 = 0, cx = 0, cy = 0;
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i], q = ring[(i + 1) % ring.length];
      const cross = p[0] * q[1] - q[0] * p[1];
      area2 += cross; cx += (p[0] + q[0]) * cross; cy += (p[1] + q[1]) * cross;
    }
    if (Math.abs(area2) > 1e-12) {
      return { lon: cx / (3 * area2), lat: cy / (3 * area2) };
    }
  }
  return { lat: (b.minLat + b.maxLat) / 2, lon: (b.minLon + b.maxLon) / 2 };
}
function normalizeText(text) {
  return String(text == null ? '' : text).normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}
function normalizeKey(key) {
  return normalizeText(key).replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}
function parseNumberPt(value) {
  if (typeof value === 'number') return value;
  if (value == null) return NaN;
  let text = String(value).trim().replace(/\s+/g, '');
  if (!text) return NaN;
  if (text.includes(',') && text.includes('.')) text = text.replace(/\./g, '').replace(',', '.');
  else text = text.replace(',', '.');
  const n = parseFloat(text);
  return Number.isFinite(n) ? n : NaN;
}
function pickProperty(props, candidates) {
  const byKey = {};
  for (const key of Object.keys(props || {})) byKey[normalizeKey(key)] = props[key];
  for (const candidate of candidates) {
    const value = byKey[candidate];
    if (value !== undefined && value !== null && String(value).trim() !== '') return value;
  }
  return null;
}
let v2IdCounter = 0;
function v2Id(prefix) {
  return (prefix || 'id') + '-' + Date.now().toString(36) + '-' +
    (++v2IdCounter).toString(36) + Math.random().toString(36).slice(2, 7);
}
function normalizeFieldFeature(feature, index) {
  if (!feature || !feature.geometry) return null;
  const geometry = feature.geometry;
  if (!['Polygon', 'MultiPolygon'].includes(geometry.type)) return null;
  const bounds = geometryBounds(geometry);
  if (!bounds) return null;
  const props = feature.properties || {};
  const farm = pickProperty(props, ['fazenda', 'nome_fazenda', 'faz', 'farm', 'propriedade', 'imovel', 'nome_propriedade']);
  const code = pickProperty(props, ['codigo', 'cod', 'cod_fazenda', 'codigo_fazenda', 'id_fazenda', 'cod_imovel', 'matricula']);
  let talhao = pickProperty(props, ['talhao', 'nome_talhao', 'talhao_nome', 'gleba', 'quadra', 'parcela', 'lote']);
  const name = pickProperty(props, ['name', 'nome', 'descricao', 'description', 'title']);
  if (!talhao && name && normalizeText(name) !== normalizeText(farm)) talhao = name;
  if (!talhao) talhao = 'Talhão ' + ((index || 0) + 1);
  let areaHa = parseNumberPt(pickProperty(props,
    ['area_ha', 'area', 'ha', 'area_total', 'area_hectares', 'hectares', 'area_talhao']));
  if (!Number.isFinite(areaHa) || areaHa <= 0) areaHa = geometryAreaHa(geometry);
  return {
    id: v2Id('talhao'),
    farm: farm ? String(farm).trim() : 'Sem fazenda informada',
    code: code != null ? String(code).trim() : '',
    talhao: String(talhao).trim(),
    areaHa,
    geometry,
    properties: props,
    bounds,
    centroid: geometryCentroid(geometry)
  };
}
function parseGeoJsonFields(text) {
  const data = typeof text === 'string' ? JSON.parse(text) : text;
  let features = [];
  if (data && data.type === 'FeatureCollection') features = data.features || [];
  else if (data && data.type === 'Feature') features = [data];
  else if (data && data.type && data.coordinates) {
    features = [{ type: 'Feature', geometry: data, properties: {} }];
  }
  return features.map((f, i) => normalizeFieldFeature(f, i)).filter(Boolean);
}
function xmlUnescape(text) {
  return String(text || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'").replace(/&amp;/g, '&').trim();
}
function parseKmlCoordinates(text) {
  return String(text || '').trim().split(/\s+/).map((tuple) => {
    const parts = tuple.split(',').map(Number);
    return [parts[0], parts[1]];
  }).filter(p => Number.isFinite(p[0]) && Number.isFinite(p[1]));
}
function parseKmlFields(text) {
  const placemarks = String(text).match(/<Placemark[\s>][\s\S]*?<\/Placemark>/g) || [];
  const fields = [];
  placemarks.forEach((pm, index) => {
    const nameMatch = pm.match(/<name>([\s\S]*?)<\/name>/);
    const props = {};
    if (nameMatch) props.nome = xmlUnescape(nameMatch[1]);
    const dataRe = /<Data\s+name="([^"]+)"[^>]*>[\s\S]*?<value>([\s\S]*?)<\/value>[\s\S]*?<\/Data>/g;
    let m;
    while ((m = dataRe.exec(pm))) props[xmlUnescape(m[1])] = xmlUnescape(m[2]);
    const simpleRe = /<SimpleData\s+name="([^"]+)"[^>]*>([\s\S]*?)<\/SimpleData>/g;
    while ((m = simpleRe.exec(pm))) props[xmlUnescape(m[1])] = xmlUnescape(m[2]);
    const polygons = pm.match(/<Polygon[\s>][\s\S]*?<\/Polygon>/g) || [];
    const geoms = polygons.map((poly) => {
      const rings = [];
      const ringRe = /<(outerBoundaryIs|innerBoundaryIs)>[\s\S]*?<coordinates>([\s\S]*?)<\/coordinates>[\s\S]*?<\/\1>/g;
      let r;
      const outer = [], inner = [];
      while ((r = ringRe.exec(poly))) {
        const ring = parseKmlCoordinates(r[2]);
        if (ring.length >= 3) (r[1] === 'outerBoundaryIs' ? outer : inner).push(ring);
      }
      if (!outer.length) {
        const coords = poly.match(/<coordinates>([\s\S]*?)<\/coordinates>/);
        if (coords) outer.push(parseKmlCoordinates(coords[1]));
      }
      rings.push.apply(rings, outer.concat(inner));
      return rings;
    }).filter(rings => rings.length && rings[0].length >= 3);
    if (!geoms.length) return;
    const geometry = geoms.length === 1
      ? { type: 'Polygon', coordinates: geoms[0] }
      : { type: 'MultiPolygon', coordinates: geoms };
    const field = normalizeFieldFeature({ geometry, properties: props }, index);
    if (field) fields.push(field);
  });
  return fields;
}
/* ZIP mínimo (stored + deflate) para KMZ e Shape em ZIP. */
async function unzipEntries(arrayBuffer) {
  const bytes = arrayBuffer instanceof Uint8Array ? arrayBuffer : new Uint8Array(arrayBuffer);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 66000); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Arquivo ZIP inválido.');
  const count = view.getUint16(eocd + 10, true);
  let offset = view.getUint32(eocd + 16, true);
  const decoder = new TextDecoder('utf-8');
  const entries = [];
  for (let i = 0; i < count; i++) {
    if (view.getUint32(offset, true) !== 0x02014b50) break;
    const method = view.getUint16(offset + 10, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const nameLen = view.getUint16(offset + 28, true);
    const extraLen = view.getUint16(offset + 30, true);
    const commentLen = view.getUint16(offset + 32, true);
    const localOffset = view.getUint32(offset + 42, true);
    const name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLen));
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const compressed = bytes.subarray(dataStart, dataStart + compressedSize);
    entries.push({ name, method, compressed });
    offset += 46 + nameLen + extraLen + commentLen;
  }
  const out = [];
  for (const entry of entries) {
    if (entry.name.endsWith('/')) continue;
    let data;
    if (entry.method === 0) {
      data = entry.compressed.slice();
    } else if (entry.method === 8) {
      if (typeof DecompressionStream === 'undefined') {
        throw new Error('Este navegador não consegue descompactar o ZIP.');
      }
      const stream = new Blob([entry.compressed]).stream()
        .pipeThrough(new DecompressionStream('deflate-raw'));
      data = new Uint8Array(await new Response(stream).arrayBuffer());
    } else {
      throw new Error('Método de compressão ZIP não suportado: ' + entry.method);
    }
    out.push({ name: entry.name, data });
  }
  return out;
}
/* UTM -> lat/lon (WGS84/SIRGAS2000, elipsoide praticamente igual aqui). */
function utmToLatLon(easting, northing, zone, southern) {
  const a = 6378137, f = 1 / 298.257223563;
  const k0 = 0.9996, e2 = f * (2 - f), ep2 = e2 / (1 - e2);
  const x = easting - 500000;
  const y = southern ? northing - 10000000 : northing;
  const m = y / k0;
  const mu = m / (a * (1 - e2 / 4 - 3 * e2 * e2 / 64 - 5 * e2 ** 3 / 256));
  const e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2));
  const j1 = 3 * e1 / 2 - 27 * e1 ** 3 / 32;
  const j2 = 21 * e1 * e1 / 16 - 55 * e1 ** 4 / 32;
  const j3 = 151 * e1 ** 3 / 96;
  const j4 = 1097 * e1 ** 4 / 512;
  const fp = mu + j1 * Math.sin(2 * mu) + j2 * Math.sin(4 * mu) +
    j3 * Math.sin(6 * mu) + j4 * Math.sin(8 * mu);
  const sinFp = Math.sin(fp), cosFp = Math.cos(fp), tanFp = Math.tan(fp);
  const c1 = ep2 * cosFp * cosFp;
  const t1 = tanFp * tanFp;
  const n1 = a / Math.sqrt(1 - e2 * sinFp * sinFp);
  const r1 = a * (1 - e2) / Math.pow(1 - e2 * sinFp * sinFp, 1.5);
  const d = x / (n1 * k0);
  const lat = fp - (n1 * tanFp / r1) * (d * d / 2 -
    (5 + 3 * t1 + 10 * c1 - 4 * c1 * c1 - 9 * ep2) * d ** 4 / 24 +
    (61 + 90 * t1 + 298 * c1 + 45 * t1 * t1 - 252 * ep2 - 3 * c1 * c1) * d ** 6 / 720);
  const lon0 = (zone - 1) * 6 - 180 + 3;
  const lon = lon0 + ((d - (1 + 2 * t1 + c1) * d ** 3 / 6 +
    (5 - 2 * c1 + 28 * t1 - 8 * c1 * c1 + 8 * ep2 + 24 * t1 * t1) * d ** 5 / 120) / cosFp) / V2_DEG;
  return { lat: lat / V2_DEG, lon };
}
function detectUtmFromPrj(prjText) {
  const text = String(prjText || '');
  const epsg = text.match(/EPSG["']?\s*,\s*"?(\d{4,5})/i) || text.match(/EPSG:(\d{4,5})/i);
  if (epsg) {
    const code = Number(epsg[1]);
    if (code >= 32601 && code <= 32660) return { zone: code - 32600, southern: false };
    if (code >= 32701 && code <= 32760) return { zone: code - 32700, southern: true };
    if (code >= 31978 && code <= 31985) return { zone: code - 31960, southern: true }; /* SIRGAS UTM 18S..25S */
  }
  const zoneMatch = text.match(/UTM[_ ]Zone[_ ]?(\d{1,2})\s*([NS])?/i) ||
    text.match(/UTM\s*(\d{1,2})\s*([NS])/i) ||
    text.match(/central_meridian["']?\s*,\s*(-?\d+(?:\.\d+)?)/i);
  if (zoneMatch && zoneMatch[2] !== undefined && Math.abs(Number(zoneMatch[1])) <= 60) {
    return { zone: Number(zoneMatch[1]), southern: /S/i.test(zoneMatch[2] || 'S') };
  }
  if (zoneMatch) {
    const cm = Number(zoneMatch[1]);
    if (cm >= -180 && cm <= 180) {
      return { zone: Math.round((cm + 183) / 6), southern: /south|sul/i.test(text) || !/north|norte/i.test(text) };
    }
  }
  if (/transverse_mercator/i.test(text)) return { zone: 23, southern: true };
  return null;
}
function parseDbf(arrayBuffer) {
  const view = new DataView(arrayBuffer);
  const bytes = new Uint8Array(arrayBuffer);
  const recordCount = view.getUint32(4, true);
  const headerLen = view.getUint16(8, true);
  const recordLen = view.getUint16(10, true);
  const fields = [];
  let offset = 32;
  const nameDecoder = new TextDecoder('windows-1252');
  while (offset + 32 <= bytes.length && bytes[offset] !== 0x0d) {
    const nameBytes = bytes.subarray(offset, offset + 11);
    const zero = nameBytes.indexOf(0);
    const name = nameDecoder.decode(zero >= 0 ? nameBytes.subarray(0, zero) : nameBytes).trim();
    fields.push({ name, type: String.fromCharCode(bytes[offset + 11]), length: bytes[offset + 16] });
    offset += 32;
  }
  const records = [];
  for (let r = 0; r < recordCount; r++) {
    const start = headerLen + r * recordLen;
    if (start + recordLen > bytes.length) break;
    if (bytes[start] === 0x2a) { records.push(null); continue; }
    const record = {};
    let pos = start + 1;
    for (const field of fields) {
      const raw = nameDecoder.decode(bytes.subarray(pos, pos + field.length)).trim();
      record[field.name] = field.type === 'N' || field.type === 'F' ? parseNumberPt(raw) : raw;
      pos += field.length;
    }
    records.push(record);
  }
  return records;
}
function parseShapefile(shpBuffer, dbfBuffer, prjText) {
  const view = new DataView(shpBuffer);
  if (shpBuffer.byteLength < 100 || view.getInt32(0, false) !== 9994) {
    throw new Error('Arquivo .shp inválido.');
  }
  const records = dbfBuffer ? parseDbf(dbfBuffer) : [];
  const utm = detectUtmFromPrj(prjText);
  const convert = (x, y) => {
    if (Math.abs(x) <= 180 && Math.abs(y) <= 90) return [x, y];
    const zoneInfo = utm || { zone: 23, southern: true };
    const ll = utmToLatLon(x, y, zoneInfo.zone, zoneInfo.southern);
    return [ll.lon, ll.lat];
  };
  const fields = [];
  let offset = 100;
  let recordIndex = 0;
  while (offset + 8 <= shpBuffer.byteLength) {
    const contentWords = view.getInt32(offset + 4, false);
    const contentStart = offset + 8;
    const contentBytes = contentWords * 2;
    if (contentBytes < 4 || contentStart + contentBytes > shpBuffer.byteLength) break;
    const shapeType = view.getInt32(contentStart, true);
    let geometry = null;
    if ([5, 15, 25].includes(shapeType) && contentBytes >= 44) {
      const numParts = view.getInt32(contentStart + 36, true);
      const numPoints = view.getInt32(contentStart + 40, true);
      const partsAt = contentStart + 44;
      const pointsAt = partsAt + numParts * 4;
      const parts = [];
      for (let i = 0; i < numParts; i++) parts.push(view.getInt32(partsAt + i * 4, true));
      const points = [];
      for (let i = 0; i < numPoints; i++) {
        points.push(convert(
          view.getFloat64(pointsAt + i * 16, true),
          view.getFloat64(pointsAt + i * 16 + 8, true)));
      }
      const rings = parts.map((start, i) => {
        const end = i + 1 < parts.length ? parts[i + 1] : points.length;
        return points.slice(start, end);
      }).filter(ring => ring.length >= 3);
      if (rings.length) {
        /* Anéis externos e internos vão juntos; o desenho usa even-odd. */
        geometry = { type: 'Polygon', coordinates: rings };
      }
    }
    if (geometry) {
      const field = normalizeFieldFeature(
        { geometry, properties: records[recordIndex] || {} }, recordIndex);
      if (field) fields.push(field);
    }
    recordIndex++;
    offset = contentStart + contentBytes;
  }
  return fields;
}
async function parseFieldsFile(fileName, arrayBuffer) {
  const lower = String(fileName || '').toLowerCase();
  const textDecoder = new TextDecoder('utf-8');
  if (lower.endsWith('.geojson') || lower.endsWith('.json')) {
    return parseGeoJsonFields(textDecoder.decode(arrayBuffer));
  }
  if (lower.endsWith('.kml')) return parseKmlFields(textDecoder.decode(arrayBuffer));
  if (lower.endsWith('.kmz') || lower.endsWith('.zip')) {
    const entries = await unzipEntries(arrayBuffer);
    const byExt = (ext) => entries.find(e => e.name.toLowerCase().endsWith(ext));
    const kml = byExt('.kml');
    if (kml) return parseKmlFields(textDecoder.decode(kml.data));
    const geojson = byExt('.geojson') || byExt('.json');
    if (geojson) return parseGeoJsonFields(textDecoder.decode(geojson.data));
    const shp = byExt('.shp');
    if (shp) {
      const base = shp.name.replace(/\.shp$/i, '').toLowerCase();
      const dbf = entries.find(e => e.name.toLowerCase() === base + '.dbf') || byExt('.dbf');
      const prj = entries.find(e => e.name.toLowerCase() === base + '.prj') || byExt('.prj');
      return parseShapefile(
        shp.data.buffer.slice(shp.data.byteOffset, shp.data.byteOffset + shp.data.byteLength),
        dbf ? dbf.data.buffer.slice(dbf.data.byteOffset, dbf.data.byteOffset + dbf.data.byteLength) : null,
        prj ? textDecoder.decode(prj.data) : '');
    }
    throw new Error('Não encontrei .shp, .kml ou .geojson dentro do ZIP.');
  }
  throw new Error('Formato não reconhecido. Use Shape em ZIP, KML, KMZ ou GeoJSON.');
}
function farmKey(field) {
  return normalizeText(field.farm) + '|' + normalizeText(field.code);
}
function groupFarms(fields) {
  const map = new Map();
  for (const field of fields || []) {
    const key = farmKey(field);
    if (!map.has(key)) {
      map.set(key, {
        key, farm: field.farm, code: field.code, fields: [],
        areaHa: 0, bounds: null, centroid: null
      });
    }
    const group = map.get(key);
    group.fields.push(field);
    group.areaHa += Number(field.areaHa) || 0;
    if (field.bounds) {
      group.bounds = group.bounds ? {
        minLat: Math.min(group.bounds.minLat, field.bounds.minLat),
        maxLat: Math.max(group.bounds.maxLat, field.bounds.maxLat),
        minLon: Math.min(group.bounds.minLon, field.bounds.minLon),
        maxLon: Math.max(group.bounds.maxLon, field.bounds.maxLon)
      } : Object.assign({}, field.bounds);
    }
  }
  for (const group of map.values()) {
    group.fields.sort((a, b) => String(a.talhao).localeCompare(String(b.talhao), 'pt-BR', { numeric: true }));
    if (group.bounds) {
      group.centroid = {
        lat: (group.bounds.minLat + group.bounds.maxLat) / 2,
        lon: (group.bounds.minLon + group.bounds.maxLon) / 2
      };
    }
  }
  return Array.from(map.values()).sort((a, b) =>
    String(a.farm).localeCompare(String(b.farm), 'pt-BR', { numeric: true }));
}
function searchFields(fields, labels, query, limit) {
  const q = normalizeText(query);
  if (!q) return [];
  const results = [];
  for (const group of groupFarms(fields)) {
    const hay = normalizeText(group.farm + ' ' + group.code);
    if (hay.includes(q)) {
      results.push({
        kind: 'fazenda', title: group.farm,
        meta: (group.code ? 'Cód. ' + group.code + ' · ' : '') +
          group.fields.length + ' talhão(ões) · ' + formatHa(group.areaHa),
        farmKey: group.key, bounds: group.bounds, centroid: group.centroid, score: hay.startsWith(q) ? 0 : 1
      });
    }
  }
  for (const field of fields || []) {
    const hay = normalizeText(field.farm + ' ' + field.code + ' ' + field.talhao);
    if (hay.includes(q)) {
      results.push({
        kind: 'talhao', title: field.talhao,
        meta: field.farm + (field.code ? ' · cód. ' + field.code : '') + ' · ' + formatHa(field.areaHa),
        fieldId: field.id, farmKey: farmKey(field),
        bounds: field.bounds, centroid: field.centroid, score: 2
      });
    }
  }
  for (const label of labels || []) {
    if (normalizeText(label.text).includes(q)) {
      results.push({
        kind: 'rotulo-pdf', title: label.text, meta: 'Rótulo lido do PDF',
        centroid: { lat: label.lat, lon: label.lon }, bounds: null, score: 3
      });
    }
  }
  return results.sort((a, b) => a.score - b.score ||
    a.title.localeCompare(b.title, 'pt-BR', { numeric: true })).slice(0, limit || 30);
}
function formatHa(ha) {
  if (!Number.isFinite(ha)) return '—';
  return ha.toFixed(ha < 10 ? 2 : 1).replace('.', ',') + ' ha';
}
function fieldsToGeoJson(fields) {
  return JSON.stringify({
    type: 'FeatureCollection',
    features: (fields || []).map(f => ({
      type: 'Feature', geometry: f.geometry,
      properties: Object.assign({}, f.properties, {
        fazenda: f.farm, codigo: f.code, talhao: f.talhao, area_ha: f.areaHa
      })
    }))
  }, null, 2);
}
function ringToKmlCoords(ring) {
  return ring.map(p => p[0] + ',' + p[1] + ',0').join(' ');
}
function geometryToKml(geometry) {
  const polygon = (rings) => '<Polygon>' + rings.map((ring, i) =>
    '<' + (i === 0 ? 'outerBoundaryIs' : 'innerBoundaryIs') + '><LinearRing><coordinates>' +
    ringToKmlCoords(ring) + '</coordinates></LinearRing></' +
    (i === 0 ? 'outerBoundaryIs' : 'innerBoundaryIs') + '>').join('') + '</Polygon>';
  if (!geometry) return '';
  if (geometry.type === 'Polygon') return polygon(geometry.coordinates);
  if (geometry.type === 'MultiPolygon') {
    return '<MultiGeometry>' + geometry.coordinates.map(polygon).join('') + '</MultiGeometry>';
  }
  if (geometry.type === 'Point') {
    return '<Point><coordinates>' + geometry.coordinates[0] + ',' + geometry.coordinates[1] + ',0</coordinates></Point>';
  }
  if (geometry.type === 'LineString') {
    return '<LineString><coordinates>' + ringToKmlCoords(geometry.coordinates) + '</coordinates></LineString>';
  }
  return '';
}
function v2EscapeXml(text) {
  return String(text == null ? '' : text)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}
function fieldsToKml(fields, title) {
  const placemarks = (fields || []).map(f =>
    '  <Placemark>\n    <name>' + v2EscapeXml(f.farm + ' — ' + f.talhao) + '</name>\n' +
    '    <description>' + v2EscapeXml((f.code ? 'Código ' + f.code + ' · ' : '') + formatHa(f.areaHa)) + '</description>\n    ' +
    geometryToKml(f.geometry) + '\n  </Placemark>').join('\n');
  return '<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2">\n<Document>\n  <name>' +
    v2EscapeXml(title || 'Talhões — Mapa de Campo') + '</name>\n' + placemarks + '\n</Document>\n</kml>\n';
}
function drawingsToGeoJson(drawings) {
  return JSON.stringify({
    type: 'FeatureCollection',
    features: (drawings || []).map(d => ({
      type: 'Feature', geometry: d.geometry,
      properties: {
        nome: d.name, tipo: d.kind, texto: d.text || '',
        distancia_m: d.distanceM || null, area_ha: d.areaHa || null,
        raio_m: d.radiusM || null, criadoEm: d.createdAt || null
      }
    }))
  }, null, 2);
}
function drawingsToKml(drawings) {
  const placemarks = (drawings || []).map(d =>
    '  <Placemark>\n    <name>' + v2EscapeXml(d.name) + '</name>\n    ' +
    geometryToKml(d.geometry) + '\n  </Placemark>').join('\n');
  return '<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2">\n<Document>\n  <name>Desenhos — Mapa de Campo</name>\n' +
    placemarks + '\n</Document>\n</kml>\n';
}
/* Tiles (slippy map) */
function lonLatToTile(lon, lat, zoom) {
  const n = Math.pow(2, zoom);
  const x = Math.floor((lon + 180) / 360 * n);
  const latRad = Math.max(-85.0511, Math.min(85.0511, lat)) * V2_DEG;
  const y = Math.floor((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2 * n);
  return {
    x: Math.max(0, Math.min(n - 1, x)),
    y: Math.max(0, Math.min(n - 1, y)), z: zoom
  };
}
function tileRangeForBounds(bounds, zoom) {
  const nw = lonLatToTile(bounds.minLon, bounds.maxLat, zoom);
  const se = lonLatToTile(bounds.maxLon, bounds.minLat, zoom);
  return { minX: nw.x, maxX: se.x, minY: nw.y, maxY: se.y, z: zoom };
}
function countTiles(bounds, minZoom, maxZoom) {
  if (!bounds) return 0;
  let total = 0;
  for (let z = minZoom; z <= maxZoom; z++) {
    const r = tileRangeForBounds(bounds, z);
    total += (r.maxX - r.minX + 1) * (r.maxY - r.minY + 1);
  }
  return total;
}
function listTiles(bounds, minZoom, maxZoom, limit) {
  const tiles = [];
  const max = limit || 10000;
  for (let z = minZoom; z <= maxZoom; z++) {
    const r = tileRangeForBounds(bounds, z);
    for (let x = r.minX; x <= r.maxX; x++) {
      for (let y = r.minY; y <= r.maxY; y++) {
        tiles.push({ x, y, z });
        if (tiles.length >= max) return tiles;
      }
    }
  }
  return tiles;
}
const OFFLINE_QUALITIES = {
  leve: { label: 'Leve', minZoom: 12, maxZoom: 15 },
  padrao: { label: 'Padrão', minZoom: 13, maxZoom: 17 },
  detalhado: { label: 'Detalhado', minZoom: 14, maxZoom: 18 }
};
const OFFLINE_TILE_LIMIT = 5000;
function estimateOffline(bounds, qualityKey) {
  const q = OFFLINE_QUALITIES[qualityKey] || OFFLINE_QUALITIES.padrao;
  const tiles = countTiles(bounds, q.minZoom, q.maxZoom);
  return {
    quality: qualityKey, minZoom: q.minZoom, maxZoom: q.maxZoom, tiles,
    estimatedBytes: tiles * 18000, overLimit: tiles > OFFLINE_TILE_LIMIT
  };
}
/* Rótulos de texto do PDF */
const LABEL_STOP = [
  'legenda', 'escala', 'norte', 'mapa de', 'mapa geral', 'sistema de coordenadas',
  'datum', 'projecao', 'fonte', 'elaborado', 'data de', 'folha', 'quadricula',
  'convencoes', 'simbolo', 'limite', 'estrada', 'rio', 'corrego', 'area de preservacao',
  'reserva legal', 'app', 'sede', 'curral', 'represa', 'lagoa', 'ponte', 'cerca'
];
function isUsefulLabel(text) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (clean.length < 2 || clean.length > 70) return false;
  if (!/[A-Za-zÀ-ÿ0-9]/.test(clean)) return false;
  if (/^[\d\s.,:%/°'"-]+$/.test(clean)) return false; /* só números/escala */
  if (/^\d+\s*:\s*\d+$/.test(clean)) return false;
  if (/^-?\d{1,3}[.,]\d{3,}$/.test(clean)) return false; /* coordenada solta */
  const norm = normalizeText(clean);
  if (LABEL_STOP.some(stop => norm === stop || norm.startsWith(stop + ' '))) return false;
  const letters = (clean.match(/[A-Za-zÀ-ÿ]/g) || []).length;
  if (letters < 2 && !/\d/.test(clean)) return false;
  return true;
}
function groupTextItems(items) {
  /* items: {str, x, y, width, height} em coordenadas da página (origem inferior esquerda). */
  const usable = (items || []).filter(it => it && String(it.str || '').trim() &&
    Number.isFinite(it.x) && Number.isFinite(it.y));
  usable.sort((a, b) => (b.y - a.y) || (a.x - b.x));
  const groups = [];
  for (const item of usable) {
    const text = String(item.str).replace(/\s+/g, ' ').trim();
    const last = groups[groups.length - 1];
    const sameLine = last && Math.abs(last.y - item.y) <= Math.max(3, (item.height || 10) * 0.45);
    const gap = last ? item.x - (last.x + last.width) : 999;
    if (sameLine && gap >= -4 && gap <= Math.max(24, (item.height || 10) * 2.4)) {
      last.text += ' ' + text;
      last.width = (item.x + (item.width || 0)) - last.x;
      last.height = Math.max(last.height || 0, item.height || 0);
    } else {
      groups.push({
        text, x: item.x, y: item.y,
        width: item.width || 0, height: item.height || 0
      });
    }
  }
  return groups;
}
function labelsFromTextItems(items, pageToGeo) {
  const labels = [];
  const seen = new Set();
  for (const group of groupTextItems(items)) {
    const text = group.text.replace(/\s+/g, ' ').trim();
    if (!isUsefulLabel(text)) continue;
    const cx = group.x + (group.width || 0) / 2;
    const cy = group.y + (group.height || 0) / 2;
    const geo = pageToGeo ? pageToGeo(cx, cy) : null;
    if (!geo || !Number.isFinite(geo.lat) || !Number.isFinite(geo.lon)) continue;
    const key = normalizeText(text) + '|' + geo.lat.toFixed(4) + '|' + geo.lon.toFixed(4);
    if (seen.has(key)) continue;
    seen.add(key);
    labels.push({ id: v2Id('rotulo'), text, x: cx, y: cy, lat: geo.lat, lon: geo.lon });
  }
  return labels.sort((a, b) => a.text.localeCompare(b.text, 'pt-BR', { numeric: true }));
}
function makeBackup(state) {
  return {
    app: 'Mapa de Campo', version: 2, exportedAt: new Date().toISOString(),
    note: 'Reserva sem o binário do GeoPDF e sem os blocos de satélite offline.',
    fields: state.fields || [], markers: state.markers || [],
    drawings: state.drawings || [], tracks: state.tracks || [],
    calibrations: state.calibrations || {}, generatedPdfs: state.generatedPdfs || [],
    offlineMeta: state.offlineMeta || {}, layers: state.layers || {},
    pdfOverlay: state.pdfOverlay || {}, baseLayer: state.baseLayer || 'satellite',
    follow: !!state.follow
  };
}
function validateBackup(data) {
  if (!data || typeof data !== 'object') throw new Error('Arquivo de reserva inválido.');
  if (data.app !== 'Mapa de Campo') throw new Error('Este arquivo não é uma reserva do Mapa de Campo.');
  return {
    fields: Array.isArray(data.fields) ? data.fields : [],
    markers: Array.isArray(data.markers) ? data.markers : [],
    drawings: Array.isArray(data.drawings) ? data.drawings : [],
    tracks: Array.isArray(data.tracks) ? data.tracks : [],
    calibrations: data.calibrations || {},
    generatedPdfs: Array.isArray(data.generatedPdfs) ? data.generatedPdfs : [],
    offlineMeta: data.offlineMeta || {},
    layers: data.layers || {}, pdfOverlay: data.pdfOverlay || {},
    baseLayer: data.baseLayer || 'satellite', follow: !!data.follow
  };
}

/* ================= Aplicativo (navegador) ================= */
const V2_IS_BROWSER = typeof window !== 'undefined' && typeof document !== 'undefined';

if (V2_IS_BROWSER) {
  const bridge = window.MapaCampoBridge;
  const state = bridge.state;
  const $ = (id) => document.getElementById(id);
  const els = {};
  let map = null;
  let satLayer = null, streetsLayer = null;
  const groups = {};
  let gpsMarker = null, gpsCircle = null, tempMarker = null;
  let pdfOverlayLayer = null, pdfBoundsLayer = null;
  let overlayToken = 0, lastOverlayKey = '', lastLabelKey = '', lastLabelGeoref = '';
  let selectedFarmKey = null;
  let satTapMode = null; /* 'marker' ou ferramenta de desenho */
  let drawTool = null, drawPoints = [], drawTemp = null;
  let offlineQuality = 'padrao', offlineCancel = false, offlineRunning = false;

  const FARM_COLORS = ['#e11d48', '#2563eb', '#16a34a', '#d97706', '#7c3aed',
    '#0891b2', '#db2777', '#65a30d', '#ea580c', '#4f46e5', '#0d9488', '#b45309'];
  function farmColor(farm, code) {
    const text = normalizeText(farm + '|' + code);
    let hash = 0;
    for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) >>> 0;
    return FARM_COLORS[hash % FARM_COLORS.length];
  }
  function escapeHtml(text) {
    return String(text == null ? '' : text)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function ensureState() {
    state.fields = state.fields || [];
    state.drawings = state.drawings || [];
    state.generatedPdfs = state.generatedPdfs || [];
    state.offlineMeta = state.offlineMeta || {};
    state.pdfLabels = state.pdfLabels || [];
    state.layers = Object.assign(
      { fields: true, labels: true, markers: true, drawings: true, tracks: true },
      state.layers || {});
    state.pdfOverlay = Object.assign({ enabled: true, opacity: 0.75 }, state.pdfOverlay || {});
    state.baseLayer = state.baseLayer || 'satellite';
    state.mapMode = 'satellite';
  }
  function allFieldsBounds() {
    let bounds = null;
    for (const f of state.fields) {
      if (!f.bounds) continue;
      bounds = bounds ? {
        minLat: Math.min(bounds.minLat, f.bounds.minLat),
        maxLat: Math.max(bounds.maxLat, f.bounds.maxLat),
        minLon: Math.min(bounds.minLon, f.bounds.minLon),
        maxLon: Math.max(bounds.maxLon, f.bounds.maxLon)
      } : Object.assign({}, f.bounds);
    }
    return bounds;
  }
  function leafletBounds(bounds) {
    return bounds ? [[bounds.minLat, bounds.minLon], [bounds.maxLat, bounds.maxLon]] : null;
  }
  function fitBounds(bounds, maxZoom) {
    if (!map || !bounds) return false;
    map.fitBounds(leafletBounds(bounds), { padding: [24, 24], maxZoom: maxZoom || 17 });
    return true;
  }
  function fitSatellite() {
    if (fitBounds(allFieldsBounds())) return;
    if (fitBounds(state.pdfBounds)) return;
    if (state.gpsPos) { map.setView([state.gpsPos.lat, state.gpsPos.lon], 15); return; }
    map.setView([-15.78, -47.93], 5);
  }

  function initMap() {
    if (map || typeof L === 'undefined') return;
    map = L.map('satMap', { zoomControl: false, attributionControl: true, maxZoom: 19 });
    satLayer = L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      { maxZoom: 19, attribution: 'Imagens © Esri, Maxar, Earthstar Geographics' });
    streetsLayer = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',
      { maxZoom: 19, attribution: '© OpenStreetMap' });
    (state.baseLayer === 'streets' ? streetsLayer : satLayer).addTo(map);
    for (const name of ['pdf', 'bounds', 'fields', 'drawings', 'tracks', 'markers', 'labels', 'gps', 'temp']) {
      groups[name] = L.layerGroup().addTo(map);
    }
    map.setView([-15.78, -47.93], 5);
    map.on('click', onSatMapClick);
    map.on('zoomend', renderLabels);
    setTimeout(() => map.invalidateSize(), 60);
  }
  function applyLayerVisibility() {
    if (!map) return;
    const toggle = (group, visible) => {
      if (!group) return;
      if (visible && !map.hasLayer(group)) group.addTo(map);
      if (!visible && map.hasLayer(group)) map.removeLayer(group);
    };
    toggle(groups.fields, state.layers.fields);
    toggle(groups.labels, state.layers.labels);
    toggle(groups.markers, state.layers.markers);
    toggle(groups.drawings, state.layers.drawings);
    toggle(groups.tracks, state.layers.tracks);
    toggle(groups.pdf, state.pdfOverlay.enabled);
    for (const [id, key] of [['layerFields', 'fields'], ['layerLabels', 'labels'],
      ['layerMarkers', 'markers'], ['layerDrawings', 'drawings'], ['layerTracks', 'tracks']]) {
      if (els[id]) els[id].checked = !!state.layers[key];
    }
    if (els.pdfOverlayCheck) els.pdfOverlayCheck.checked = !!state.pdfOverlay.enabled;
    if (els.pdfOpacity) els.pdfOpacity.value = Math.round(state.pdfOverlay.opacity * 100);
  }
  function setBaseLayer(kind) {
    state.baseLayer = kind;
    if (map && satLayer && streetsLayer) {
      if (kind === 'streets') { map.removeLayer(satLayer); streetsLayer.addTo(map); }
      else { map.removeLayer(streetsLayer); satLayer.addTo(map); }
      for (const name of Object.keys(groups)) {
        if (map.hasLayer(groups[name])) groups[name].bringToFront && groups[name].bringToFront();
      }
    }
    els.baseSatBtn.classList.toggle('active', kind === 'satellite');
    els.baseStreetsBtn.classList.toggle('active', kind === 'streets');
    bridge.saveState();
  }
  function setMapMode(mode) {
    state.mapMode = mode;
    document.body.classList.toggle('mode-satellite', mode === 'satellite');
    document.body.classList.toggle('mode-geopdf', mode === 'geopdf');
    document.querySelectorAll('[data-mapmode]').forEach((b) =>
      b.classList.toggle('active', b.dataset.mapmode === mode));
    els.emptyState.hidden = !(mode === 'geopdf' && !state.pdfPage);
    els.emptyState.style.display = els.emptyState.hidden ? 'none' : 'flex';
    updateSatEmpty();
    if (mode === 'satellite' && map) setTimeout(() => map.invalidateSize(), 40);
    if (mode === 'geopdf') { bridge.drawOverlay(); }
  }
  function updateSatEmpty() {
    const show = state.mapMode === 'satellite' && !state.fields.length && !state.pdfPage;
    els.satEmpty.hidden = !show;
  }
  function showLatLon(lat, lon, title) {
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || !map) return false;
    setMapMode('satellite');
    bridge.switchTab('mapa');
    map.setView([lat, lon], Math.max(map.getZoom(), 16));
    if (tempMarker) groups.temp.removeLayer(tempMarker);
    tempMarker = L.marker([lat, lon]).addTo(groups.temp);
    if (title) tempMarker.bindPopup('<strong>' + escapeHtml(title) + '</strong><br>' +
      lat.toFixed(6).replace('.', ',') + ', ' + lon.toFixed(6).replace('.', ',')).openPopup();
    return true;
  }

  function renderFields() {
    if (!map) return;
    groups.fields.clearLayers();
    for (const field of state.fields) {
      const color = farmColor(field.farm, field.code);
      const layer = L.geoJSON(field.geometry, {
        style: { color, weight: 2.5, fillColor: color, fillOpacity: 0.28 }
      });
      layer.on('click', (e) => {
        if (drawTool || satTapMode) return;
        L.popup().setLatLng(e.latlng).setContent(
          '<strong>' + escapeHtml(field.talhao) + '</strong><br>' +
          escapeHtml(field.farm) + (field.code ? ' · cód. ' + escapeHtml(field.code) : '') +
          '<br>' + formatHa(field.areaHa)).openOn(map);
        selectedFarmKey = farmKey(field);
        renderFarmDetail();
      });
      layer.addTo(groups.fields);
    }
    renderLabels();
    renderFarmList();
    updateFieldsSummary();
    updateSatEmpty();
    applyLayerVisibility();
  }
  function renderLabels() {
    if (!map || !groups.labels) return;
    groups.labels.clearLayers();
    const zoom = map.getZoom();
    if (zoom >= 12) {
      for (const field of state.fields) {
        if (!field.centroid) continue;
        const text = field.farm + (field.code ? ' · ' + field.code : '') +
          '<br>' + escapeHtml(field.talhao) + ' · ' + formatHa(field.areaHa);
        L.marker([field.centroid.lat, field.centroid.lon], {
          interactive: false,
          icon: L.divIcon({ className: 'talhao-label', html: escapeHtml(field.farm) +
            (field.code ? ' · ' + escapeHtml(field.code) : '') + '<br>' +
            escapeHtml(field.talhao) + ' · ' + formatHa(field.areaHa), iconSize: [130, 30], iconAnchor: [65, 15] })
        }).addTo(groups.labels);
        void text;
      }
    }
    if (zoom >= 13 && !state.fields.length) {
      for (const label of state.pdfLabels.slice(0, 400)) {
        L.marker([label.lat, label.lon], {
          interactive: true,
          icon: L.divIcon({ className: 'pdf-label', html: escapeHtml(label.text), iconSize: null })
        }).bindPopup('<strong>' + escapeHtml(label.text) + '</strong><br>Rótulo lido do PDF')
          .addTo(groups.labels);
      }
    }
    applyLayerVisibility();
  }
  function updateFieldsSummary() {
    const farms = groupFarms(state.fields);
    const area = state.fields.reduce((s, f) => s + (Number(f.areaHa) || 0), 0);
    els.fieldsSummary.textContent = state.fields.length
      ? state.fields.length + ' talhão(ões) em ' + farms.length + ' fazenda(s) · ' + formatHa(area) + ' no total.'
      : 'Nenhum talhão importado. Importe Shape (ZIP), KML, KMZ ou GeoJSON dos seus dados.';
    els.farmSummary.textContent = state.fields.length
      ? farms.length + ' fazenda(s) · ' + state.fields.length + ' talhão(ões) · ' + formatHa(area)
      : 'Nenhuma fazenda importada ainda. Use Importar para trazer Shape/KML/GeoJSON, ou veja os rótulos lidos do PDF abaixo.';
    const select = els.offlineFarm;
    const current = select.value;
    select.textContent = '';
    for (const farm of farms) {
      const opt = document.createElement('option');
      opt.value = farm.key;
      opt.textContent = farm.farm + (farm.code ? ' · ' + farm.code : '');
      select.appendChild(opt);
    }
    if (current) select.value = current;
  }
  function renderFarmList() {
    const query = normalizeText(els.farmSearch.value || '');
    const farms = groupFarms(state.fields).filter((farm) => {
      if (!query) return true;
      return normalizeText(farm.farm + ' ' + farm.code + ' ' +
        farm.fields.map(f => f.talhao).join(' ')).includes(query);
    });
    els.farmList.textContent = '';
    if (!farms.length) {
      const li = document.createElement('li');
      li.className = 'empty';
      li.textContent = state.fields.length
        ? 'Nenhuma fazenda encontrada nessa busca.'
        : 'Nenhuma fazenda importada. Toque em Importar e escolha Shape (ZIP), KML, KMZ ou GeoJSON.';
      els.farmList.appendChild(li);
      return;
    }
    for (const farm of farms) {
      const li = document.createElement('li');
      li.className = 'farm-card';
      const grow = document.createElement('div'); grow.className = 'grow';
      const name = document.createElement('div'); name.className = 'name';
      const dot = document.createElement('span');
      dot.className = 'color-dot'; dot.style.background = farmColor(farm.farm, farm.code);
      name.append(dot, document.createTextNode(farm.farm + (farm.code ? ' · cód. ' + farm.code : '')));
      const meta = document.createElement('div'); meta.className = 'meta';
      meta.textContent = formatHa(farm.areaHa) + ' · ' + farm.fields.length + ' talhão(ões) · ' +
        offlineStatusForFarm(farm.key);
      grow.append(name, meta);
      const goBtn = document.createElement('button');
      goBtn.type = 'button'; goBtn.className = 'btn btn-small'; goBtn.textContent = 'Ver';
      goBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        selectedFarmKey = farm.key;
        renderFarmDetail();
        setMapMode('satellite'); bridge.switchTab('mapa'); fitBounds(farm.bounds);
      });
      li.addEventListener('click', () => { selectedFarmKey = farm.key; renderFarmDetail(); });
      li.append(grow, goBtn);
      els.farmList.appendChild(li);
    }
  }
  function offlineStatusForFarm(key) {
    const meta = state.offlineMeta && state.offlineMeta['farm:' + key];
    return meta ? 'satélite offline baixado (' + meta.tiles + ' blocos)' : 'sem satélite offline';
  }
  function renderFarmDetail() {
    const farm = groupFarms(state.fields).find(f => f.key === selectedFarmKey);
    els.farmDetail.textContent = '';
    if (!farm) return;
    const box = document.createElement('div');
    box.className = 'farm-detail';
    const title = document.createElement('h3');
    title.textContent = farm.farm + (farm.code ? ' · cód. ' + farm.code : '');
    const info = document.createElement('p');
    info.className = 'hint';
    info.textContent = 'Área total: ' + formatHa(farm.areaHa) + ' · ' + farm.fields.length +
      ' talhão(ões) · Satélite offline: ' + offlineStatusForFarm(farm.key) + '.';
    const talhoes = document.createElement('p');
    talhoes.className = 'hint';
    talhoes.textContent = farm.fields.map(f => f.talhao + ' (' + formatHa(f.areaHa) + ')').join(' · ');
    const row = document.createElement('div'); row.className = 'row wrap';
    const makeBtn = (label, action, primary) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'btn btn-small' + (primary ? ' btn-primary' : '');
      b.textContent = label; b.dataset.farmAction = action;
      return b;
    };
    row.append(
      makeBtn('Ver no mapa', 'view', true),
      makeBtn('Rota até a fazenda', 'route'),
      makeBtn('PDF da fazenda', 'pdf'),
      makeBtn('Baixar satélite', 'offline'),
      makeBtn('Exportar GeoJSON', 'geojson'),
      makeBtn('Exportar KML', 'kml'),
      makeBtn('Mapa GeoPDF', 'geopdf')
    );
    row.addEventListener('click', (e) => {
      const action = e.target.dataset && e.target.dataset.farmAction;
      if (!action) return;
      handleFarmAction(farm, action);
    });
    box.append(title, info, talhoes, row);
    els.farmDetail.appendChild(box);
  }
  function handleFarmAction(farm, action) {
    const safeName = (farm.farm + (farm.code ? '-' + farm.code : ''))
      .replace(/[^\wÀ-ÿ-]+/g, '_');
    if (action === 'view') {
      setMapMode('satellite'); bridge.switchTab('mapa'); fitBounds(farm.bounds);
    } else if (action === 'route' && farm.centroid) {
      window.open('https://www.google.com/maps/dir/?api=1&destination=' +
        farm.centroid.lat + ',' + farm.centroid.lon, '_blank', 'noopener');
    } else if (action === 'geojson') {
      bridge.download(safeName + '.geojson', fieldsToGeoJson(farm.fields), 'application/geo+json');
    } else if (action === 'kml') {
      bridge.download(safeName + '.kml', fieldsToKml(farm.fields, farm.farm),
        'application/vnd.google-earth.kml+xml');
    } else if (action === 'offline') {
      els.offlineScope.value = 'farm';
      els.offlineFarmWrap.hidden = false;
      els.offlineFarm.value = farm.key;
      bridge.switchTab('offline');
      updateOfflineEstimate();
    } else if (action === 'pdf') {
      generateFarmPdf(farm);
    } else if (action === 'geopdf') {
      if (state.pdfPage) { setMapMode('geopdf'); bridge.switchTab('mapa'); }
      else { bridge.toast('Importe seu GeoPDF para ver o mapa da fazenda.'); els.fileInput.click(); }
    }
  }
  function renderLabelList() {
    els.labelList.textContent = '';
    els.labelStatus.textContent = state.labelStatus ||
      'Importe um GeoPDF para tentar ler os nomes e códigos escritos no mapa. São apenas os textos encontrados no arquivo; não são polígonos de talhões.';
    if (!state.pdfLabels.length) {
      const li = document.createElement('li');
      li.className = 'empty';
      li.textContent = state.pdfPage
        ? 'Nenhum rótulo aproveitável foi lido deste PDF.'
        : 'Nenhum rótulo lido ainda.';
      els.labelList.appendChild(li);
      return;
    }
    for (const label of state.pdfLabels.slice(0, 200)) {
      const li = document.createElement('li');
      const grow = document.createElement('div'); grow.className = 'grow';
      const name = document.createElement('div'); name.className = 'name'; name.textContent = label.text;
      const meta = document.createElement('div'); meta.className = 'meta';
      meta.textContent = 'Rótulo lido do PDF · ' + label.lat.toFixed(6).replace('.', ',') +
        ', ' + label.lon.toFixed(6).replace('.', ',');
      grow.append(name, meta);
      const goBtn = document.createElement('button');
      goBtn.type = 'button'; goBtn.className = 'btn btn-small'; goBtn.textContent = 'Ver';
      goBtn.addEventListener('click', () => showLatLon(label.lat, label.lon, label.text));
      li.append(grow, goBtn);
      els.labelList.appendChild(li);
    }
    if (state.pdfLabels.length > 200) {
      const li = document.createElement('li');
      li.className = 'empty';
      li.textContent = 'Mostrando 200 de ' + state.pdfLabels.length + ' rótulos. Use a busca no topo.';
      els.labelList.appendChild(li);
    }
  }
  function renderMarkersSat() {
    if (!map) return;
    groups.markers.clearLayers();
    for (const m of state.markers) {
      if (!Number.isFinite(m.lat) || !Number.isFinite(m.lon)) continue;
      L.marker([m.lat, m.lon]).bindPopup('<strong>' + escapeHtml(m.name) + '</strong>' +
        (m.note ? '<br>' + escapeHtml(m.note) : '')).addTo(groups.markers);
    }
    applyLayerVisibility();
  }
  function renderTracksSat() {
    if (!map) return;
    groups.tracks.clearLayers();
    const draw = (track, color, weight) => {
      const pts = (track.points || []).filter(p => Number.isFinite(p.lat))
        .map(p => [p.lat, p.lon]);
      if (pts.length >= 2) L.polyline(pts, { color, weight }).addTo(groups.tracks);
    };
    for (const track of state.tracks) draw(track, '#7c3aed', 3);
    if (state.recording) draw(state.recording, '#c0261e', 4);
    applyLayerVisibility();
  }
  function renderDrawings() {
    if (map) {
      groups.drawings.clearLayers();
      for (const d of state.drawings) {
        if (d.kind === 'circle' && d.center) {
          L.circle([d.center.lat, d.center.lon], {
            radius: d.radiusM, color: '#b45309', weight: 2.5, fillOpacity: 0.18
          }).bindPopup('<strong>' + escapeHtml(d.name) + '</strong>').addTo(groups.drawings);
        } else if (d.kind === 'text' && d.center) {
          L.marker([d.center.lat, d.center.lon], {
            icon: L.divIcon({ className: 'drawing-text', html: escapeHtml(d.text || d.name), iconSize: null })
          }).addTo(groups.drawings);
        } else if (d.geometry) {
          L.geoJSON(d.geometry, {
            style: { color: '#b45309', weight: 2.5, fillColor: '#f59e0b', fillOpacity: 0.2 },
            pointToLayer: (feature, latlng) => L.circleMarker(latlng,
              { radius: 7, color: '#b45309', fillColor: '#f59e0b', fillOpacity: 0.9 })
          }).bindPopup('<strong>' + escapeHtml(d.name) + '</strong>').addTo(groups.drawings);
        }
      }
    }
    els.drawingList.textContent = '';
    if (!state.drawings.length) {
      const li = document.createElement('li');
      li.className = 'empty'; li.textContent = 'Nenhum desenho ainda.';
      els.drawingList.appendChild(li);
    }
    for (const d of state.drawings.slice().reverse()) {
      const li = document.createElement('li');
      const grow = document.createElement('div'); grow.className = 'grow';
      const name = document.createElement('div'); name.className = 'name'; name.textContent = d.name;
      const meta = document.createElement('div'); meta.className = 'meta';
      meta.textContent = d.kindLabel + (d.distanceM ? ' · ' + formatDistance(d.distanceM) : '') +
        (d.areaHa ? ' · ' + formatHa(d.areaHa) : '') +
        (d.radiusM ? ' · raio ' + formatDistance(d.radiusM) : '');
      grow.append(name, meta);
      const del = document.createElement('button');
      del.type = 'button'; del.className = 'btn btn-small btn-danger'; del.textContent = 'Excluir';
      del.addEventListener('click', () => {
        state.drawings = state.drawings.filter(x => x.id !== d.id);
        bridge.saveState(); renderDrawings();
      });
      li.append(grow, del);
      els.drawingList.appendChild(li);
    }
    applyLayerVisibility();
  }
  function renderGpsSat() {
    if (!map) return;
    groups.gps.clearLayers();
    gpsMarker = null; gpsCircle = null;
    if (!state.gpsPos) return;
    const latlng = [state.gpsPos.lat, state.gpsPos.lon];
    if (Number.isFinite(state.gpsPos.accuracy) && state.gpsPos.accuracy > 5) {
      gpsCircle = L.circle(latlng, {
        radius: state.gpsPos.accuracy, color: '#2563eb', weight: 1.5,
        fillColor: '#2563eb', fillOpacity: 0.14
      }).addTo(groups.gps);
    }
    gpsMarker = L.marker(latlng, {
      icon: L.divIcon({ className: '', html: '<div class="gps-dot" style="width:18px;height:18px"></div>',
        iconSize: [18, 18], iconAnchor: [9, 9] })
    }).addTo(groups.gps);
    if (state.follow && state.mapMode === 'satellite') map.panTo(latlng);
    updateOutsideInfo();
  }
  function updateOutsideInfo() {
    const bounds = state.pdfBounds;
    els.pdfBoundsInfo.hidden = !bounds;
    if (bounds) {
      els.pdfBoundsInfo.textContent = 'Limites do GeoPDF: latitude ' +
        bounds.minLat.toFixed(6).replace('.', ',') + ' a ' + bounds.maxLat.toFixed(6).replace('.', ',') +
        '; longitude ' + bounds.minLon.toFixed(6).replace('.', ',') + ' a ' +
        bounds.maxLon.toFixed(6).replace('.', ',') + '.';
    }
    if (state.gpsPos && bounds && typeof outsideDiagnostic === 'function') {
      const diag = outsideDiagnostic(state.gpsPos, bounds);
      els.outsideInfo.hidden = false;
      els.outsideInfo.textContent = diag.inside
        ? 'Seu GPS está dentro dos limites lidos do GeoPDF.'
        : 'Seu GPS está fora dos limites do GeoPDF: cerca de ' + formatDistance(diag.distance) +
          ' até a borda mais próxima, para ' + diag.direction +
          '. Se você está fisicamente dentro da fazenda, confira se o PDF é da área certa ou faça a calibração manual na aba Mais.';
    } else {
      els.outsideInfo.hidden = true;
    }
    if (map && groups.bounds) {
      groups.bounds.clearLayers();
      if (bounds) {
        L.rectangle(leafletBounds(bounds),
          { color: '#14532d', weight: 2, dashArray: '6 6', fill: false })
          .bindPopup('Limites lidos do GeoPDF').addTo(groups.bounds);
      }
    }
  }
  async function renderPdfOverlay() {
    if (!map || !state.pdfPage || !state.georef || !state.pdfBounds) {
      if (pdfOverlayLayer && groups.pdf) groups.pdf.removeLayer(pdfOverlayLayer);
      pdfOverlayLayer = null;
      return;
    }
    const key = (state.file ? state.file.key : '') + '|' + state.georefLabel;
    if (key === lastOverlayKey && pdfOverlayLayer) {
      pdfOverlayLayer.setOpacity(state.pdfOverlay.opacity);
      applyLayerVisibility();
      return;
    }
    const token = ++overlayToken;
    try {
      const maxDim = 2048;
      const scale = Math.min(maxDim / state.pageW, maxDim / state.pageH, 2);
      const viewport = state.pdfPage.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await state.pdfPage.render({ canvasContext: ctx, viewport }).promise;
      if (token !== overlayToken) return;
      const url = canvas.toDataURL('image/jpeg', 0.85);
      groups.pdf.clearLayers();
      pdfOverlayLayer = L.imageOverlay(url, leafletBounds(state.pdfBounds), {
        opacity: state.pdfOverlay.opacity, interactive: false
      }).addTo(groups.pdf);
      lastOverlayKey = key;
      applyLayerVisibility();
    } catch (e) {
      console.warn('Não foi possível sobrepor o GeoPDF ao satélite.', e);
      els.pdfBoundsInfo.hidden = false;
      els.pdfBoundsInfo.textContent = 'Não consegui desenhar o GeoPDF sobre o satélite neste aparelho. ' +
        'Use o modo GeoPDF para ver a página e o GPS; a importação de Shape/KML/GeoJSON continua disponível para talhões buscáveis.';
    }
  }
  async function extractPdfLabels() {
    if (!state.pdfPage) return;
    const key = state.file ? state.file.key : '';
    if (key && key === lastLabelKey && state.pdfLabels.length) { renderLabelList(); return; }
    if (!state.georef) {
      state.pdfLabels = [];
      state.labelStatus = 'O PDF foi aberto, mas sem georreferenciamento legível não dá para posicionar os rótulos. ' +
        'Faça a calibração manual na aba Mais ou importe Shape/KML/GeoJSON para talhões buscáveis de verdade.';
      bridge.saveState(); renderLabelList(); renderLabels();
      return;
    }
    try {
      const content = await state.pdfPage.getTextContent();
      const items = (content.items || []).map((item) => ({
        str: item.str,
        x: item.transform ? item.transform[4] : NaN,
        y: item.transform ? item.transform[5] : NaN,
        width: item.width || 0,
        height: item.height || (item.transform ? Math.abs(item.transform[3]) : 0)
      }));
      const labels = labelsFromTextItems(items, (x, y) => state.georef.pageToGeo(x, y));
      state.pdfLabels = labels;
      lastLabelKey = key;
      lastLabelGeoref = state.georefLabel;
      state.labelStatus = labels.length
        ? labels.length + ' rótulo(s) lido(s) do texto do PDF. Toque em Ver ou use a busca no topo. ' +
          'São textos do mapa, não polígonos de talhões.'
        : 'Não encontrei texto extraível aproveitável neste PDF; os nomes podem estar como imagem. ' +
          'O modo GeoPDF continua funcionando. Para talhões buscáveis de verdade, importe Shape, KML ou GeoJSON quando conseguir esses dados.';
      bridge.saveState();
      renderLabelList();
      renderLabels();
    } catch (e) {
      console.warn('Falha ao extrair textos do PDF.', e);
      state.pdfLabels = [];
      state.labelStatus = 'Não consegui extrair os textos deste PDF. O modo GeoPDF continua funcionando; ' +
        'para talhões buscáveis, importe Shape, KML ou GeoJSON quando conseguir esses dados.';
      bridge.saveState(); renderLabelList(); renderLabels();
    }
  }
  async function importFieldsFile(file) {
    bridge.toast('Lendo ' + file.name + '…', 8000);
    try {
      const buffer = await file.arrayBuffer();
      const fields = await parseFieldsFile(file.name, buffer);
      if (!fields.length) {
        bridge.toast('Não encontrei polígonos de talhões nesse arquivo. Confira se é Shape/KML/GeoJSON com polígonos.', 7000);
        return;
      }
      if (state.fields.length && window.confirm(
        'Já existem ' + state.fields.length + ' talhão(ões) importados. ' +
        'OK substitui pelos novos; Cancelar adiciona aos atuais.')) {
        state.fields = fields;
      } else {
        state.fields = state.fields.concat(fields);
      }
      selectedFarmKey = null;
      bridge.saveState();
      setMapMode('satellite');
      bridge.switchTab('mapa');
      renderFields();
      fitBounds(allFieldsBounds());
      updateOfflineEstimate();
      bridge.toast(fields.length + ' talhão(ões) importado(s) de ' + file.name + '.');
    } catch (e) {
      console.warn(e);
      bridge.toast('Não consegui importar: ' + (e && e.message ? e.message : 'arquivo inválido.'), 8000);
    }
  }
  function renderSearchResults() {
    const query = els.searchInput.value || '';
    els.searchClear.hidden = !query;
    if (!normalizeText(query)) { els.searchResults.hidden = true; return; }
    const results = searchFields(state.fields, state.pdfLabels, query, 30);
    els.searchResults.textContent = '';
    if (!results.length) {
      const div = document.createElement('div');
      div.className = 'r-empty';
      div.textContent = state.fields.length || state.pdfLabels.length
        ? 'Nada encontrado para essa busca.'
        : 'Importe talhões ou um GeoPDF com textos para buscar aqui.';
      els.searchResults.appendChild(div);
    }
    for (const result of results) {
      const btn = document.createElement('button');
      btn.type = 'button';
      const title = document.createElement('div'); title.className = 'r-title'; title.textContent = result.title;
      const meta = document.createElement('div'); meta.className = 'r-meta'; meta.textContent = result.meta;
      btn.append(title, meta);
      btn.addEventListener('click', () => {
        els.searchResults.hidden = true;
        if (result.farmKey) { selectedFarmKey = result.farmKey; renderFarmDetail(); }
        setMapMode('satellite');
        bridge.switchTab('mapa');
        if (result.bounds) fitBounds(result.bounds, 17);
        else if (result.centroid) showLatLon(result.centroid.lat, result.centroid.lon, result.title);
      });
      els.searchResults.appendChild(btn);
    }
    els.searchResults.hidden = false;
  }
  function renderAll() {
    ensureState();
    renderFields();
    renderLabelList();
    renderMarkersSat();
    renderTracksSat();
    renderDrawings();
    renderGpsSat();
    updateOutsideInfo();
    renderGeneratedPdfs();
    renderOfflineList();
    updateOfflineEstimate();
    updateSatEmpty();
  }

  /* ---------- Desenho no satélite ---------- */
  const DRAW_LABELS = {
    point: 'Ponto', line: 'Linha', polygon: 'Polígono', rectangle: 'Retângulo',
    circle: 'Círculo', text: 'Texto'
  };
  function setDrawTool(tool) {
    drawTool = tool;
    satTapMode = tool ? 'draw' : null;
    drawPoints = [];
    document.querySelectorAll('[data-draw]').forEach((b) =>
      b.classList.toggle('active', b.dataset.draw === tool));
    updateDrawUi();
    if (tool) {
      setMapMode('satellite');
      bridge.switchTab('mapa');
      bridge.setMode('navigate');
      els.modeBanner.hidden = false;
      els.modeBannerText.textContent = drawInstructions(tool);
    } else {
      els.modeBanner.hidden = true;
    }
    drawTempLayer();
  }
  function drawInstructions(tool) {
    return {
      point: 'Desenho: toque no mapa onde quer o ponto.',
      line: 'Desenho: toque nos pontos da linha e depois em Desenhar → Concluir.',
      polygon: 'Desenho: toque nos vértices do polígono e depois em Desenhar → Concluir.',
      rectangle: 'Desenho: toque em dois cantos opostos do retângulo.',
      circle: 'Desenho: toque no centro e depois na borda do círculo.',
      text: 'Desenho: toque onde o texto vai ficar.'
    }[tool] || '';
  }
  function updateDrawUi() {
    const active = !!drawTool;
    els.drawFinishBtn.disabled = !active ||
      (drawTool === 'line' && drawPoints.length < 2) ||
      (drawTool === 'polygon' && drawPoints.length < 3) ||
      (['point', 'text'].includes(drawTool) && drawPoints.length < 1) ||
      (['rectangle', 'circle'].includes(drawTool) && drawPoints.length < 2);
    els.drawUndoBtn.disabled = !active || !drawPoints.length;
    els.drawCancelBtn.disabled = !active;
    if (!active) {
      els.drawStatus.textContent = 'Escolha uma ferramenta e toque no mapa de satélite.';
      return;
    }
    let extra = '';
    if (drawTool === 'line' && drawPoints.length >= 2) {
      extra = ' Distância: ' + formatDistance(v2PathDistance(drawPoints)) + '.';
    }
    if (drawTool === 'polygon' && drawPoints.length >= 3) {
      const ring = drawPoints.map(p => [p.lon, p.lat]);
      extra = ' Área: ' + formatHa(v2RingAreaSqM(ring) / 10000) + '.';
    }
    if (drawTool === 'circle' && drawPoints.length >= 2) {
      extra = ' Raio: ' + formatDistance(v2Haversine(drawPoints[0], drawPoints[1])) + '.';
    }
    els.drawStatus.textContent = DRAW_LABELS[drawTool] + ': ' + drawPoints.length +
      ' ponto(s) tocado(s).' + extra;
  }
  function drawTempLayer() {
    if (!map) return;
    groups.temp.clearLayers();
    if (tempMarker) { tempMarker.addTo(groups.temp); }
    if (!drawPoints.length) return;
    const latlngs = drawPoints.map(p => [p.lat, p.lon]);
    for (const ll of latlngs) {
      L.circleMarker(ll, { radius: 6, color: '#b45309', fillColor: '#fff', fillOpacity: 1 })
        .addTo(groups.temp);
    }
    if (drawTool === 'polygon' && latlngs.length >= 3) {
      L.polygon(latlngs, { color: '#b45309', fillColor: '#f59e0b', fillOpacity: 0.2 }).addTo(groups.temp);
    } else if (latlngs.length >= 2 && drawTool !== 'circle' && drawTool !== 'rectangle') {
      L.polyline(latlngs, { color: '#b45309', weight: 3 }).addTo(groups.temp);
    }
    if (drawTool === 'rectangle' && latlngs.length >= 2) {
      L.rectangle([latlngs[0], latlngs[1]],
        { color: '#b45309', fillColor: '#f59e0b', fillOpacity: 0.2 }).addTo(groups.temp);
    }
    if (drawTool === 'circle' && drawPoints.length >= 2) {
      L.circle(latlngs[0], {
        radius: v2Haversine(drawPoints[0], drawPoints[1]),
        color: '#b45309', fillColor: '#f59e0b', fillOpacity: 0.2
      }).addTo(groups.temp);
    }
  }
  function onSatMapClick(e) {
    const point = { lat: e.latlng.lat, lon: e.latlng.lng };
    if (satTapMode === 'marker') {
      satTapMode = null;
      els.modeBanner.hidden = true;
      const name = window.prompt('Nome do marcador:', 'Marcador');
      if (name == null) return;
      const page = state.georef ? state.georef.geoToPage(point.lat, point.lon) : null;
      state.markers.push({
        id: v2Id('marcador'), name: name.trim() || 'Marcador', note: '',
        lat: point.lat, lon: point.lon,
        x: page ? page.x : null, y: page ? page.y : null,
        source: 'satélite', createdAt: new Date().toISOString()
      });
      bridge.saveState(); bridge.renderMarkerList(); renderMarkersSat(); bridge.drawOverlay();
      bridge.toast('Marcador salvo neste aparelho.');
      return;
    }
    if (!drawTool) return;
    if (['point', 'text'].includes(drawTool)) drawPoints = [point];
    else if (['rectangle', 'circle'].includes(drawTool) && drawPoints.length >= 2) {
      drawPoints = [drawPoints[0], point];
    } else drawPoints.push(point);
    updateDrawUi();
    drawTempLayer();
    if (['point', 'text', 'rectangle', 'circle'].includes(drawTool) &&
        drawPoints.length >= (drawTool === 'point' || drawTool === 'text' ? 1 : 2)) {
      els.drawStatus.textContent += ' Toque em Desenhar → Concluir desenho para salvar.';
    }
  }
  function finishDrawing() {
    if (!drawTool) return;
    const kind = drawTool;
    const pts = drawPoints.slice();
    let geometry = null, center = null, radiusM = null, distanceM = null, areaHa = null, text = '';
    if (kind === 'point' || kind === 'text') {
      center = pts[0];
      geometry = { type: 'Point', coordinates: [pts[0].lon, pts[0].lat] };
      if (kind === 'text') {
        text = window.prompt('Texto do desenho:', '');
        if (text == null || !text.trim()) return;
        text = text.trim();
      }
    } else if (kind === 'line') {
      geometry = { type: 'LineString', coordinates: pts.map(p => [p.lon, p.lat]) };
      distanceM = v2PathDistance(pts);
    } else if (kind === 'polygon') {
      const ring = pts.map(p => [p.lon, p.lat]);
      ring.push(ring[0].slice());
      geometry = { type: 'Polygon', coordinates: [ring] };
      areaHa = geometryAreaHa(geometry);
      distanceM = v2PathDistance(pts.concat([pts[0]]));
    } else if (kind === 'rectangle') {
      const minLat = Math.min(pts[0].lat, pts[1].lat), maxLat = Math.max(pts[0].lat, pts[1].lat);
      const minLon = Math.min(pts[0].lon, pts[1].lon), maxLon = Math.max(pts[0].lon, pts[1].lon);
      geometry = { type: 'Polygon', coordinates: [[
        [minLon, minLat], [maxLon, minLat], [maxLon, maxLat], [minLon, maxLat], [minLon, minLat]
      ]] };
      areaHa = geometryAreaHa(geometry);
    } else if (kind === 'circle') {
      center = pts[0];
      radiusM = v2Haversine(pts[0], pts[1]);
      areaHa = Math.PI * radiusM * radiusM / 10000;
      const ring = [];
      for (let i = 0; i <= 48; i++) {
        const ang = i / 48 * Math.PI * 2;
        ring.push([
          center.lon + (radiusM * Math.sin(ang)) /
            (V2_EARTH_R * Math.cos(center.lat * V2_DEG)) / V2_DEG,
          center.lat + (radiusM * Math.cos(ang)) / V2_EARTH_R / V2_DEG
        ]);
      }
      geometry = { type: 'Polygon', coordinates: [ring] };
    }
    const defaultName = kind === 'text' ? text : DRAW_LABELS[kind] + ' ' + (state.drawings.length + 1);
    const name = kind === 'text' ? text : window.prompt('Nome do desenho:', defaultName);
    if (name == null) return;
    state.drawings.push({
      id: v2Id('desenho'), kind, kindLabel: DRAW_LABELS[kind],
      name: name.trim() || defaultName, text, geometry, center, radiusM,
      distanceM, areaHa, createdAt: new Date().toISOString()
    });
    bridge.saveState();
    setDrawTool(null);
    renderDrawings();
    bridge.switchTab('desenhar');
    bridge.toast('Desenho salvo neste aparelho.');
  }

  /* ---------- Satélite offline ---------- */
  function offlineBounds() {
    const scope = els.offlineScope.value;
    if (scope === 'all') return { bounds: allFieldsBounds(), key: 'all', label: 'Todas as fazendas' };
    if (scope === 'farm') {
      const farm = groupFarms(state.fields).find(f => f.key === els.offlineFarm.value);
      return farm ? { bounds: farm.bounds, key: 'farm:' + farm.key, label: farm.farm } : null;
    }
    if (!map) return null;
    const b = map.getBounds();
    return {
      bounds: { minLat: b.getSouth(), maxLat: b.getNorth(), minLon: b.getWest(), maxLon: b.getEast() },
      key: 'current:' + Date.now().toString(36), label: 'Área atual do mapa'
    };
  }
  function updateOfflineEstimate() {
    if (!els.offlineEstimate) return;
    const target = offlineBounds();
    if (!target || !target.bounds) {
      els.offlineEstimate.textContent = els.offlineScope.value === 'current'
        ? 'Abra o mapa de satélite na área desejada e toque em Estimar.'
        : 'Importe talhões primeiro para baixar o satélite das fazendas.';
      return null;
    }
    const est = estimateOffline(target.bounds, offlineQuality);
    els.offlineEstimate.textContent = target.label + ' · qualidade ' +
      OFFLINE_QUALITIES[offlineQuality].label + ' (zoom ' + est.minZoom + ' a ' + est.maxZoom +
      '): cerca de ' + est.tiles.toLocaleString('pt-BR') + ' blocos, aproximadamente ' +
      (est.estimatedBytes / 1048576).toFixed(1).replace('.', ',') + ' MB.' +
      (est.overLimit
        ? ' Passa do limite de ' + OFFLINE_TILE_LIMIT.toLocaleString('pt-BR') +
          ' blocos por download: escolha qualidade menor ou uma área menor.'
        : '');
    return { target, est };
  }
  function tileUrl(tile) {
    return 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/' +
      tile.z + '/' + tile.y + '/' + tile.x;
  }
  async function downloadOffline() {
    if (offlineRunning) return;
    const info = updateOfflineEstimate();
    if (!info) return;
    if (info.est.overLimit) {
      bridge.toast('Área grande demais para essa qualidade. Diminua a qualidade ou a área.', 7000);
      return;
    }
    if (!window.confirm('Baixar cerca de ' + info.est.tiles.toLocaleString('pt-BR') +
        ' blocos de satélite (' +
        (info.est.estimatedBytes / 1048576).toFixed(1).replace('.', ',') +
        ' MB aprox.)? Use Wi-Fi se puder.')) return;
    const tiles = listTiles(info.target.bounds, info.est.minZoom, info.est.maxZoom, OFFLINE_TILE_LIMIT);
    offlineRunning = true;
    offlineCancel = false;
    els.offlineDownloadBtn.disabled = true;
    els.offlineCancelBtn.disabled = false;
    els.offlineProgress.hidden = false;
    els.offlineProgress.value = 0;
    let done = 0, failed = 0, index = 0;
    try {
      const cache = await caches.open('mapa-tiles-v1');
      const worker = async () => {
        while (index < tiles.length && !offlineCancel) {
          const tile = tiles[index++];
          const url = tileUrl(tile);
          try {
            const cached = await cache.match(url);
            if (!cached) {
              const response = await fetch(url, { mode: 'cors' });
              if (!response.ok) throw new Error('HTTP ' + response.status);
              await cache.put(url, response.clone());
            }
          } catch (e) { failed++; }
          done++;
          if (done % 10 === 0 || done === tiles.length) {
            els.offlineProgress.value = Math.round(done / tiles.length * 100);
            els.offlineStatus.textContent = 'Baixando satélite: ' + done.toLocaleString('pt-BR') +
              ' de ' + tiles.length.toLocaleString('pt-BR') + ' blocos' +
              (failed ? ' · ' + failed + ' falharam' : '') + '.';
          }
        }
      };
      await Promise.all([worker(), worker(), worker(), worker(), worker(), worker()]);
      if (!offlineCancel) {
        state.offlineMeta[info.target.key] = {
          label: info.target.label, bounds: info.target.bounds,
          quality: offlineQuality, minZoom: info.est.minZoom, maxZoom: info.est.maxZoom,
          tiles: tiles.length - failed, failed, updatedAt: new Date().toISOString()
        };
        bridge.saveState();
      }
      els.offlineStatus.textContent = offlineCancel
        ? 'Download cancelado. Os blocos já baixados continuam guardados.'
        : 'Satélite offline pronto para ' + info.target.label + ': ' +
          (tiles.length - failed).toLocaleString('pt-BR') + ' blocos guardados' +
          (failed ? ' (' + failed + ' falharam; tente de novo com internet para completar)' : '') + '.';
      renderOfflineList();
      renderFarmList();
      renderFarmDetail();
    } catch (e) {
      console.warn(e);
      els.offlineStatus.textContent = 'Não consegui baixar o satélite agora. Confira a internet e tente de novo.';
    } finally {
      offlineRunning = false;
      els.offlineDownloadBtn.disabled = false;
      els.offlineCancelBtn.disabled = true;
      els.offlineProgress.hidden = true;
    }
  }
  function renderOfflineList() {
    if (!els.offlineList) return;
    els.offlineList.textContent = '';
    const entries = Object.entries(state.offlineMeta || {});
    if (!entries.length) {
      const li = document.createElement('li');
      li.className = 'empty';
      li.textContent = 'Nenhum satélite offline baixado ainda.';
      els.offlineList.appendChild(li);
      return;
    }
    for (const [key, meta] of entries) {
      const li = document.createElement('li');
      const grow = document.createElement('div'); grow.className = 'grow';
      const name = document.createElement('div'); name.className = 'name'; name.textContent = meta.label;
      const metaEl = document.createElement('div'); metaEl.className = 'meta';
      metaEl.textContent = (OFFLINE_QUALITIES[meta.quality] || {}).label + ' · ' +
        Number(meta.tiles || 0).toLocaleString('pt-BR') + ' blocos · baixado em ' +
        new Date(meta.updatedAt).toLocaleString('pt-BR');
      grow.append(name, metaEl);
      const del = document.createElement('button');
      del.type = 'button'; del.className = 'btn btn-small btn-danger'; del.textContent = 'Apagar';
      del.addEventListener('click', async () => {
        if (!window.confirm('Apagar o satélite offline de "' + meta.label + '"?')) return;
        try {
          const cache = await caches.open('mapa-tiles-v1');
          const tiles = listTiles(meta.bounds, meta.minZoom, meta.maxZoom, OFFLINE_TILE_LIMIT);
          for (const tile of tiles) await cache.delete(tileUrl(tile));
        } catch (e) { console.warn(e); }
        delete state.offlineMeta[key];
        bridge.saveState();
        renderOfflineList(); renderFarmList(); renderFarmDetail();
        bridge.toast('Satélite offline apagado.');
      });
      li.append(grow, del);
      els.offlineList.appendChild(li);
    }
  }

  /* ---------- PDFs gerados ---------- */
  function pdfSafeText(text) {
    return String(text == null ? '' : text)
      .replace(/[^\x20-\x7EÀ-ÿ]/g, '?');
  }
  async function generateFarmPdf(farm) {
    if (typeof PDFLib === 'undefined') { bridge.toast('Biblioteca de PDF não carregou.'); return; }
    try {
      const { PDFDocument, StandardFonts, rgb } = PDFLib;
      const doc = await PDFDocument.create();
      const page = doc.addPage([595, 842]);
      const font = await doc.embedFont(StandardFonts.Helvetica);
      const bold = await doc.embedFont(StandardFonts.HelveticaBold);
      let y = 790;
      const line = (text, size, useBold) => {
        page.drawText(pdfSafeText(text), {
          x: 48, y, size: size || 12, font: useBold ? bold : font,
          color: rgb(0.09, 0.16, 0.11)
        });
        y -= (size || 12) + 10;
      };
      line('Mapa de Campo — Ficha da fazenda', 18, true);
      line(farm.farm + (farm.code ? ' · cód. ' + farm.code : ''), 15, true);
      line('Área total: ' + formatHa(farm.areaHa));
      line('Total de talhões: ' + farm.fields.length);
      line('Satélite offline: ' + offlineStatusForFarm(farm.key));
      if (farm.centroid) {
        line('Centro aproximado: ' + farm.centroid.lat.toFixed(6) + ', ' + farm.centroid.lon.toFixed(6));
      }
      line('Gerado em ' + new Date().toLocaleString('pt-BR'));
      y -= 8;
      line('Talhões', 14, true);
      for (const field of farm.fields) {
        if (y < 60) break;
        line('- ' + field.talhao + ': ' + formatHa(field.areaHa), 11);
      }
      const bytes = await doc.save();
      const blob = new Blob([bytes], { type: 'application/pdf' });
      const id = v2Id('pdf');
      const name = 'FAZ-' + farm.farm.replace(/[^\wÀ-ÿ-]+/g, '_') +
        (farm.code ? '-' + farm.code : '') + '.pdf';
      await bridge.idbPut('files', 'pdfgen:' + id, { blob, meta: { name, size: blob.size } });
      state.generatedPdfs.push({
        id, name, farm: farm.farm, code: farm.code, size: blob.size,
        createdAt: new Date().toISOString()
      });
      bridge.saveState();
      renderGeneratedPdfs();
      bridge.switchTab('mais');
      bridge.toast('PDF da fazenda gerado e guardado em PDFs gerados.');
    } catch (e) {
      console.warn(e);
      bridge.toast('Não consegui gerar o PDF da fazenda.');
    }
  }
  function renderGeneratedPdfs() {
    if (!els.generatedPdfList) return;
    els.generatedPdfList.textContent = '';
    if (!state.generatedPdfs.length) {
      const li = document.createElement('li');
      li.className = 'empty';
      li.textContent = 'Nenhum PDF gerado ainda. Abra a ficha de uma fazenda e toque em PDF da fazenda.';
      els.generatedPdfList.appendChild(li);
      return;
    }
    for (const item of state.generatedPdfs.slice().reverse()) {
      const li = document.createElement('li');
      const grow = document.createElement('div'); grow.className = 'grow';
      const name = document.createElement('div'); name.className = 'name'; name.textContent = item.name;
      const meta = document.createElement('div'); meta.className = 'meta';
      meta.textContent = Math.max(1, Math.round(item.size / 1024)) + ' KB · ' +
        new Date(item.createdAt).toLocaleString('pt-BR');
      grow.append(name, meta);
      const openBtn = document.createElement('button');
      openBtn.type = 'button'; openBtn.className = 'btn btn-small'; openBtn.textContent = 'Abrir';
      openBtn.addEventListener('click', async () => {
        const saved = await bridge.idbGet('files', 'pdfgen:' + item.id);
        if (!saved || !saved.blob) { bridge.toast('PDF não encontrado neste aparelho.'); return; }
        const url = URL.createObjectURL(saved.blob);
        window.open(url, '_blank', 'noopener');
        setTimeout(() => URL.revokeObjectURL(url), 60000);
      });
      const downBtn = document.createElement('button');
      downBtn.type = 'button'; downBtn.className = 'btn btn-small'; downBtn.textContent = 'Baixar';
      downBtn.addEventListener('click', async () => {
        const saved = await bridge.idbGet('files', 'pdfgen:' + item.id);
        if (!saved || !saved.blob) { bridge.toast('PDF não encontrado neste aparelho.'); return; }
        bridge.download(item.name, saved.blob, 'application/pdf');
      });
      const delBtn = document.createElement('button');
      delBtn.type = 'button'; delBtn.className = 'btn btn-small btn-danger'; delBtn.textContent = 'Excluir';
      delBtn.addEventListener('click', async () => {
        try { await bridge.idbDelete('files', 'pdfgen:' + item.id); } catch (e) { /* já não havia */ }
        state.generatedPdfs = state.generatedPdfs.filter(x => x.id !== item.id);
        bridge.saveState(); renderGeneratedPdfs();
        bridge.toast('PDF apagado.');
      });
      li.append(grow, openBtn, downBtn, delBtn);
      els.generatedPdfList.appendChild(li);
    }
  }

  /* ---------- Reserva, camadas e eventos ---------- */
  async function importBackupFile(file) {
    try {
      const data = validateBackup(JSON.parse(await file.text()));
      if (!window.confirm('Importar a reserva vai substituir talhões, marcadores, desenhos e trilhas atuais. Continuar?')) return;
      state.fields = data.fields;
      state.markers = data.markers;
      state.drawings = data.drawings;
      state.tracks = data.tracks;
      state.calibrations = data.calibrations;
      state.generatedPdfs = data.generatedPdfs;
      state.offlineMeta = data.offlineMeta;
      state.layers = Object.assign(state.layers, data.layers);
      state.pdfOverlay = Object.assign(state.pdfOverlay, data.pdfOverlay);
      state.follow = data.follow;
      if (els.followCheck) els.followCheck.checked = state.follow;
      bridge.saveState();
      bridge.renderMarkerList();
      bridge.renderTrackList();
      bridge.rebuildGeoref();
      setBaseLayer(data.baseLayer || 'satellite');
      renderAll();
      fitSatellite();
      bridge.toast('Reserva importada. O GeoPDF e o satélite offline não vêm nela; importe/baixe de novo se precisar.', 7000);
    } catch (e) {
      console.warn(e);
      bridge.toast('Não consegui importar a reserva: ' + (e && e.message ? e.message : 'arquivo inválido.'), 7000);
    }
  }
  function initV2() {
    ['satMap', 'searchBar', 'searchInput', 'searchClear', 'searchResults', 'modeToggle',
     'satEmpty', 'emptyState', 'outsideWarning', 'outsideText', 'outsideSatBtn',
     'modeBanner', 'modeBannerText', 'fieldsSummary', 'baseSatBtn', 'baseStreetsBtn',
     'pdfOverlayCheck', 'pdfOpacity', 'pdfBoundsInfo', 'outsideInfo', 'followCheck',
     'farmSearch', 'farmSummary', 'farmList', 'farmDetail', 'labelStatus', 'labelList',
     'drawFinishBtn', 'drawUndoBtn', 'drawCancelBtn', 'drawStatus', 'drawingList',
     'exportDrawingsGeoJsonBtn', 'exportDrawingsKmlBtn',
     'offlineScope', 'offlineFarmWrap', 'offlineFarm', 'offlineEstimate',
     'offlineEstimateBtn', 'offlineDownloadBtn', 'offlineCancelBtn',
     'offlineProgress', 'offlineStatus', 'offlineList',
     'layerFields', 'layerLabels', 'layerMarkers', 'layerDrawings', 'layerTracks',
     'clearFieldsBtn', 'generatedPdfList', 'backupExportBtn', 'backupImportBtn',
     'fieldsInput', 'backupInput', 'fileInput', 'northBtn', 'layersBtn']
      .forEach((id) => { els[id] = $(id); });
    ensureState();
    document.body.classList.add('mode-satellite');
    initMap();
    setBaseLayer(state.baseLayer);
    setMapMode('satellite');

    document.querySelectorAll('[data-mapmode]').forEach((b) =>
      b.addEventListener('click', () => setMapMode(b.dataset.mapmode)));
    document.querySelectorAll('[data-action="import-fields"]').forEach((b) =>
      b.addEventListener('click', () => els.fieldsInput.click()));
    els.fieldsInput.addEventListener('change', async () => {
      const file = els.fieldsInput.files && els.fieldsInput.files[0];
      els.fieldsInput.value = '';
      if (file) await importFieldsFile(file);
    });
    els.searchInput.addEventListener('input', renderSearchResults);
    els.searchInput.addEventListener('focus', renderSearchResults);
    els.searchClear.addEventListener('click', () => {
      els.searchInput.value = '';
      renderSearchResults();
      els.searchInput.focus();
    });
    document.addEventListener('click', (e) => {
      if (!e.target.closest('#searchBar')) els.searchResults.hidden = true;
    });
    els.farmSearch.addEventListener('input', renderFarmList);
    els.baseSatBtn.addEventListener('click', () => setBaseLayer('satellite'));
    els.baseStreetsBtn.addEventListener('click', () => setBaseLayer('streets'));
    els.pdfOverlayCheck.addEventListener('change', () => {
      state.pdfOverlay.enabled = els.pdfOverlayCheck.checked;
      bridge.saveState(); applyLayerVisibility();
    });
    els.pdfOpacity.addEventListener('input', () => {
      state.pdfOverlay.opacity = Number(els.pdfOpacity.value) / 100;
      if (pdfOverlayLayer) pdfOverlayLayer.setOpacity(state.pdfOverlay.opacity);
      bridge.saveState();
    });
    $('modeCancel').addEventListener('click', () => {
      if (drawTool) setDrawTool(null);
      satTapMode = null;
    });
    els.northBtn.addEventListener('click', () => {
      if (state.mapMode === 'satellite') fitSatellite();
      else bridge.fitPage();
      bridge.toast('Norte para cima.');
    });
    els.layersBtn.addEventListener('click', () => bridge.switchTab('mais'));
    els.outsideSatBtn.addEventListener('click', () => {
      setMapMode('satellite');
      bridge.switchTab('mapa');
      if (state.gpsPos) showLatLon(state.gpsPos.lat, state.gpsPos.lon, 'Minha posição');
      else fitBounds(state.pdfBounds);
    });

    document.querySelectorAll('[data-draw]').forEach((b) =>
      b.addEventListener('click', () => setDrawTool(drawTool === b.dataset.draw ? null : b.dataset.draw)));
    els.drawFinishBtn.addEventListener('click', finishDrawing);
    els.drawUndoBtn.addEventListener('click', () => {
      drawPoints.pop(); updateDrawUi(); drawTempLayer();
    });
    els.drawCancelBtn.addEventListener('click', () => setDrawTool(null));
    els.exportDrawingsGeoJsonBtn.addEventListener('click', () => {
      if (!state.drawings.length) { bridge.toast('Nenhum desenho para exportar.'); return; }
      bridge.download('desenhos.geojson', drawingsToGeoJson(state.drawings), 'application/geo+json');
    });
    els.exportDrawingsKmlBtn.addEventListener('click', () => {
      if (!state.drawings.length) { bridge.toast('Nenhum desenho para exportar.'); return; }
      bridge.download('desenhos.kml', drawingsToKml(state.drawings),
        'application/vnd.google-earth.kml+xml');
    });

    els.offlineScope.addEventListener('change', () => {
      els.offlineFarmWrap.hidden = els.offlineScope.value !== 'farm';
      updateOfflineEstimate();
    });
    els.offlineFarm.addEventListener('change', updateOfflineEstimate);
    document.querySelectorAll('[data-quality]').forEach((b) =>
      b.addEventListener('click', () => {
        offlineQuality = b.dataset.quality;
        document.querySelectorAll('[data-quality]').forEach((x) =>
          x.classList.toggle('active', x === b));
        updateOfflineEstimate();
      }));
    els.offlineEstimateBtn.addEventListener('click', updateOfflineEstimate);
    els.offlineDownloadBtn.addEventListener('click', downloadOffline);
    els.offlineCancelBtn.addEventListener('click', () => { offlineCancel = true; });

    for (const [id, key] of [['layerFields', 'fields'], ['layerLabels', 'labels'],
      ['layerMarkers', 'markers'], ['layerDrawings', 'drawings'], ['layerTracks', 'tracks']]) {
      els[id].addEventListener('change', () => {
        state.layers[key] = els[id].checked;
        bridge.saveState(); applyLayerVisibility();
      });
    }
    els.clearFieldsBtn.addEventListener('click', () => {
      if (!state.fields.length) { bridge.toast('Nenhum talhão importado.'); return; }
      if (!window.confirm('Apagar todos os talhões importados deste aparelho?')) return;
      state.fields = [];
      selectedFarmKey = null;
      bridge.saveState(); renderFields(); renderFarmDetail(); updateOfflineEstimate();
      bridge.toast('Talhões apagados.');
    });
    els.backupExportBtn.addEventListener('click', () => {
      bridge.download('mapa-de-campo-reserva.json',
        JSON.stringify(makeBackup(state), null, 2), 'application/json');
      bridge.toast('Reserva exportada. O GeoPDF e o satélite offline não vão nela.', 6000);
    });
    els.backupImportBtn.addEventListener('click', () => els.backupInput.click());
    els.backupInput.addEventListener('change', async () => {
      const file = els.backupInput.files && els.backupInput.files[0];
      els.backupInput.value = '';
      if (file) await importBackupFile(file);
    });

    document.addEventListener('mapa:state-loaded', () => {
      ensureState();
      setBaseLayer(state.baseLayer);
      renderAll();
      if (state.fields.length) fitBounds(allFieldsBounds());
    });
    document.addEventListener('mapa:pdf-open', async () => {
      updateSatEmpty();
      updateOutsideInfo();
      await renderPdfOverlay();
      await extractPdfLabels();
      if (!state.fields.length && state.pdfBounds) fitBounds(state.pdfBounds);
    });
    document.addEventListener('mapa:georef', async () => {
      updateOutsideInfo();
      lastOverlayKey = '';
      await renderPdfOverlay();
      if (state.pdfPage && state.georefLabel !== lastLabelGeoref) {
        lastLabelKey = '';
        await extractPdfLabels();
      }
    });
    document.addEventListener('mapa:gps', () => { renderGpsSat(); renderTracksSat(); });
    document.addEventListener('mapa:markers', renderMarkersSat);
    document.addEventListener('mapa:tracks', renderTracksSat);
    document.addEventListener('mapa:pdf-cleared', () => {
      lastOverlayKey = ''; lastLabelKey = '';
      if (groups.pdf) groups.pdf.clearLayers();
      pdfOverlayLayer = null;
      renderLabelList(); renderLabels(); updateOutsideInfo(); updateSatEmpty();
    });
    document.addEventListener('mapa:tab', (e) => {
      if (e.detail && e.detail.tab === 'mapa' && map) {
        setTimeout(() => map.invalidateSize(), 40);
      }
      if (e.detail && e.detail.tab === 'offline') updateOfflineEstimate();
    });
    window.addEventListener('resize', () => { if (map) map.invalidateSize(); });

    renderAll();
  }

  window.MapaCampoV2 = {
    setMapMode, showLatLon, renderAll,
    zoom(delta) { if (map) map.setZoom(map.getZoom() + delta); },
    fit() { fitSatellite(); },
    gpsButton() {
      if (state.gpsWatchId == null) bridge.startGps();
      if (state.gpsPos) {
        map.setView([state.gpsPos.lat, state.gpsPos.lon], Math.max(map.getZoom(), 16));
        renderGpsSat();
      } else {
        bridge.toast('GPS ligado, buscando sua posição…');
      }
    },
    quickMarker() {
      setMapMode('satellite');
      satTapMode = 'marker';
      els.modeBanner.hidden = false;
      els.modeBannerText.textContent = 'Toque no mapa de satélite onde quer o marcador.';
    }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initV2);
  } else {
    initV2();
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    geometryAreaHa, geometryBounds, geometryCentroid, normalizeText, normalizeKey,
    parseNumberPt, normalizeFieldFeature, parseGeoJsonFields, parseKmlFields,
    unzipEntries, utmToLatLon, detectUtmFromPrj, parseDbf, parseShapefile,
    parseFieldsFile, farmKey, groupFarms, searchFields, formatHa,
    fieldsToGeoJson, fieldsToKml, drawingsToGeoJson, drawingsToKml,
    lonLatToTile, tileRangeForBounds, countTiles, listTiles,
    OFFLINE_QUALITIES, OFFLINE_TILE_LIMIT, estimateOffline,
    isUsefulLabel, groupTextItems, labelsFromTextItems,
    makeBackup, validateBackup
  };
}
