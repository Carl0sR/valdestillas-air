import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// Load and evaluate the pure geospatial & math functions directly from index.html
const html = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf8');

const LAT_CENTER = 41.480406;
const LON_CENTER = -4.771579;
const AREA_SIZE = 2100;
const HALF_AREA = AREA_SIZE / 2;
const METERS_PER_DEG_LAT = 111320;
const COS_LAT = Math.cos((LAT_CENTER * Math.PI) / 180);
const METERS_PER_DEG_LON = METERS_PER_DEG_LAT * COS_LAT;

// Extract function bodies from index.html to verify exact implementation parity
function extractFn(name: string) {
  const startIdx = html.indexOf(`function ${name}(`);
  assert.ok(startIdx !== -1, `Function ${name} must exist in index.html`);
  const bodyStart = html.indexOf('{', html.indexOf(')', startIdx));
  let depth = 0;
  let endIdx = bodyStart;
  for (let i = bodyStart; i < html.length; i++) {
    if (html[i] === '{') depth++;
    else if (html[i] === '}') {
      depth--;
      if (depth === 0) {
        endIdx = i + 1;
        break;
      }
    }
  }
  return html.slice(startIdx, endIdx);
}

const helpers = new Function(
  'LAT_CENTER',
  'LON_CENTER',
  'HALF_AREA',
  'METERS_PER_DEG_LAT',
  'METERS_PER_DEG_LON',
  `
  ${extractFn('computeBounds')}
  ${extractFn('buildPnoaWmsUrl')}
  ${extractFn('latLonToLocal')}
  ${extractFn('localToLatLon')}
  ${extractFn('parseBuildingHeight')}
  ${extractFn('polygonAreaAndCentroid')}
  ${extractFn('stripClosingVertex')}
  ${extractFn('formatClock')}
  return {
    computeBounds,
    buildPnoaWmsUrl,
    latLonToLocal,
    localToLatLon,
    parseBuildingHeight,
    polygonAreaAndCentroid,
    stripClosingVertex,
    formatClock
  };
`
)(LAT_CENTER, LON_CENTER, HALF_AREA, METERS_PER_DEG_LAT, METERS_PER_DEG_LON);

test('index.html contains required Open Graph metadata, importmap, cache key and legal attribution', () => {
  assert.match(html, /property="og:title"/);
  assert.match(html, /property="og:description"/);
  assert.match(html, /valdestillas_osm_v3/);
  assert.match(html, /Valdestillas 3D — Gemelo Digital/);
  assert.match(html, /Estación de Valdestillas/);
  assert.match(html, /overpass-api\.de\/api\/interpreter/);
  assert.match(html, /overpass\.kumi\.systems\/api\/interpreter/);
  assert.match(html, /https:\/\/www\.ign\.es\/wms-inspire\/pnoa-ma/);
  assert.match(html, /<script type="importmap">/);
  assert.match(html, /BufferGeometryUtils/);
  assert.match(html, /Datos cartográficos © OpenStreetMap contributors \(ODbL\), referencia Catastral \(Dirección General del Catastro, información transformada\) y Ortofoto PNOA cedida por © Instituto Geográfico Nacional \(CC BY 4\.0\)\./);
  assert.match(html, /const CATASTRO_PARTS = \[\[/, 'Real transformed Cadastre BuildingPart geometry must be embedded');
  assert.ok(html.includes('backdrop-filter: blur(10px)'), 'Dock must use translucent backdrop-filter: blur(10px)');
  assert.match(html, /Entre pinares y el río Adaja · Valladolid/);
  assert.match(html, /id="tour-card"/);
  assert.ok(!html.includes('http://'), 'All external URLs must strictly use HTTPS');
});

test('bounds and WMS 1.3.0 BBOX respect 2100x2100m and EPSG:4326 lat,lon order', () => {
  const b = helpers.computeBounds();
  const widthM = (b.lonMax - b.lonMin) * METERS_PER_DEG_LON;
  const heightM = (b.latMax - b.latMin) * METERS_PER_DEG_LAT;
  assert.ok(Math.abs(widthM - 2100) < 0.5, `Expected ~2100m width, got ${widthM}`);
  assert.ok(Math.abs(heightM - 2100) < 0.5, `Expected ~2100m height, got ${heightM}`);

  const url = helpers.buildPnoaWmsUrl(b, 2048, 2048);
  assert.ok(url.startsWith('https://www.ign.es/wms-inspire/pnoa-ma?'));
  assert.ok(url.includes('SERVICE=WMS&VERSION=1.3.0'));
  assert.ok(url.includes('CRS=EPSG:4326'));
  assert.ok(url.includes(`BBOX=${b.latMin},${b.lonMin},${b.latMax},${b.lonMax}`));
  assert.ok(url.includes('WIDTH=2048&HEIGHT=2048'));
});

test('equirectangular local projection round-trips accurately', () => {
  const origin = helpers.latLonToLocal(LAT_CENTER, LON_CENTER);
  assert.ok(Math.abs(origin.x) < 1e-6 && Math.abs(origin.z) < 1e-6);

  const northEast = helpers.latLonToLocal(LAT_CENTER + 0.002, LON_CENTER + 0.002);
  assert.ok(northEast.x > 0, 'East must be +X');
  assert.ok(northEast.z < 0, 'North must be -Z');

  const inv = helpers.localToLatLon(northEast.x, northEast.z);
  assert.ok(Math.abs(inv.lat - (LAT_CENTER + 0.002)) < 1e-7);
  assert.ok(Math.abs(inv.lon - (LON_CENTER + 0.002)) < 1e-7);
});

test('building height parsing honors height, building:levels * 3.2, and 6.5m default', () => {
  assert.equal(helpers.parseBuildingHeight({ height: '14.5 m', 'building:levels': '3' }), 14.5);
  assert.equal(helpers.parseBuildingHeight({ 'building:levels': '4' }), 12.8);
  assert.equal(helpers.parseBuildingHeight({ 'building:levels': '2' }), 6.4);
  assert.equal(helpers.parseBuildingHeight({ building: 'yes' }), 6.5);
  assert.equal(helpers.parseBuildingHeight({}), 6.5);
  assert.equal(helpers.parseBuildingHeight({ building: 'church' }), 14);
});

test('polygon centroid, area, closing vertex strip and clock formatting work', () => {
  const raw = [
    { x: 0, z: 0 },
    { x: 10, z: 0 },
    { x: 10, z: 20 },
    { x: 0, z: 20 },
    { x: 0, z: 0 }
  ];
  const cleaned = helpers.stripClosingVertex(raw);
  assert.equal(cleaned.length, 4);
  const { area, cx, cz } = helpers.polygonAreaAndCentroid(cleaned);
  assert.equal(Math.abs(area), 200);
  assert.equal(cx, 5);
  assert.equal(cz, 10);

  assert.equal(helpers.formatClock(0), '00:00');
  assert.equal(helpers.formatClock(11.5), '11:30');
  assert.equal(helpers.formatClock(23.99), '23:59');
  assert.equal(helpers.formatClock(23.995), '00:00');
  assert.equal(helpers.formatClock(24), '00:00');
});
