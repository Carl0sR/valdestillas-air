# SKILL: Valladolid 3D navegable con datos abiertos

Versión 1.0 — 2026-12-28. Para OpenCode o Hermes en el HP Z440 de Benito
(Linux, Xeon, 92 GB RAM, RTX 4060 Ti 16 GB + RTX 5060 Ti 16 GB).

## Objetivo

Prototipo navegable del centro de Valladolid —Plaza Mayor, catedral y
San Pablo— en un cuadrado de 800×800 m, solo con datos públicos:
edificios del Catastro extruidos por plantas, calles y nombres de
OpenStreetMap, ortofoto PNOA del IGN como suelo, emblemas low-poly en
Blender y paseo en navegador con React Three Fiber. Todo local, gratis
y sin publicar nada.

Límite honesto que hay que decir a Benito al entregar: es una maqueta
viva, no un gemelo fotorrealista. Edificios como bloques con altura
aproximada y fachadas planas, salvo los emblemas modelados.

## Seguridad y alcance

- Entorno propio `~/valladolid-3d/`. Nada se instala en el sistema sin
  el sí de Benito; si falta Node, Python o Blender, parar y preguntar.
- Servidor de desarrollo solo en `127.0.0.1`, sin autenticación porque
  no sale de la máquina. Nunca `--host 0.0.0.0`, nunca publicar ni
  exponer por LAN, Tailscale o túnel sin su sí expreso.
- Solo se descargan datos públicos de Catastro, OSM e IGN. Nada de
  Google Earth, Street View ni texturas con licencia dudosa.
- Los datos originales del Catastro no se redistribuyen: solo el
  producto transformado (el GLB extruido). Créditos visibles en la
  escena, texto exacto en la fase 5.

## Fase 0. Comprobaciones previas

```bash
mkdir -p ~/valladolid-3d/{datos,scripts,web/public,emblemas}
cd ~/valladolid-3d
python3 --version; node --version; npm --version; blender --version | head -1
df -h . | tail -1
```

Esperado: Python 3.11+, Node LTS 20+, Blender presente, al menos
5 GB libres. Si algo falta, parar y preguntar a Benito antes de
instalar nada en el sistema.

Entorno Python propio, sin tocar el del sistema:

```bash
python3 -m venv .venv
. .venv/bin/activate
pip install --upgrade pip
pip install geopandas shapely pyproj trimesh mapbox-earcut pillow requests
pip freeze > scripts/requirements-congelado.txt
```

## Fase 1. Área y origen local

Centro aproximado Plaza Mayor: lat 41.6520, lon -4.7286. Cuadrado de
800×800 m. Todo se trabaja en UTM huso 30N (EPSG:25830) y se resta un
origen local para que las coordenadas de la escena sean metros pequeños
y no haya errores de precisión en el navegador.

`scripts/area.py` calcula y guarda el área; el resto de scripts lo lee:

```python
# area.py — define el cuadrado del prototipo y el origen local
import json
from pyproj import Transformer

LAT, LON, LADO = 41.6520, -4.7286, 800
tr = Transformer.from_crs("EPSG:4326", "EPSG:25830", always_xy=True)
cx, cy = tr.transform(LON, LAT)
mitad = LADO / 2
area = {
    "centro_utm": [cx, cy],
    "origen_utm": [cx - mitad, cy - mitad],   # esquina suroeste
    "lado_m": LADO,
    "bbox_utm": [cx - mitad, cy - mitad, cx + mitad, cy + mitad],
}
# bbox lat/lon para Overpass: se calcula de las esquinas, no a mano
inv = Transformer.from_crs("EPSG:25830", "EPSG:4326", always_xy=True)
lon_s, lat_s = inv.transform(cx - mitad, cy - mitad)
lon_n, lat_n = inv.transform(cx + mitad, cy + mitad)
area["bbox_latlon"] = [lat_s, lon_s, lat_n, lon_n]
json.dump(area, open("datos/area.json", "w"), indent=1)
print(area)
```

Verificación: el centro UTM debe caer cerca de x≈356 000,
y≈4 612 000. Si sale otra cosa, el orden lat/lon está cruzado: parar.

## Fase 2. Descarga de datos

### 2.1 Edificios del Catastro (INSPIRE ATOM)

Código catastral del municipio de Valladolid: **47900** (gerencia 47,
municipio 900; no es el código INE 47186). El servicio ATOM de
edificios se navega por provincia; no se adivina la URL final del ZIP,
se lee del feed:

```bash
cd ~/valladolid-3d/datos
curl -sL "https://www.catastro.hacienda.gob.es/INSPIRE/buildings/47/ES.SDGC.bu.atom_47.xml" \
  -o atom_47.xml
grep -o 'href="[^"]*47900[^"]*"' atom_47.xml | head
```

Del enlace que contenga `47900` y termine en `.zip`, descargar ese ZIP
exacto tal como venga en el feed:

```bash
# Sustituir por el href real leído del feed, sin modificarlo
curl -L "<href-del-feed>" -o catastro_47900.zip
unzip -l catastro_47900.zip
unzip -o catastro_47900.zip -d catastro/
ls catastro/
```

Esperado dentro del ZIP: `A.ES.SDGC.BU.47900.building.gml`,
`A.ES.SDGC.BU.47900.buildingpart.gml`,
`A.ES.SDGC.BU.47900.otherconstruction.gml` y metadatos XML.
La capa útil es **buildingpart**: cada parte con volumen homogéneo y
`numberOfFloorsAboveGround` (plantas sobre rasante). Si el feed no
responde o no aparece 47900, parar y decirlo a Benito; no buscar
descargas en sitios de terceros.

### 2.2 Calles y nombres de OpenStreetMap (Overpass)

Endpoint público verificado: `https://overpass-api.de/api/interpreter`.
Una sola consulta pequeña para el cuadrado; nada de barridos.

```bash
cd ~/valladolid-3d
python3 - <<'PY'
import json, requests
area = json.load(open("datos/area.json"))
s, w, n, e = area["bbox_latlon"]
q = f"""
[out:json][timeout:60];
(
  way["highway"]({s},{w},{n},{e});
  way["leisure"="park"]({s},{w},{n},{e});
  node["name"]["amenity"]({s},{w},{n},{e});
);
out geom;
"""
r = requests.post("https://overpass-api.de/api/interpreter",
                  data={"data": q}, timeout=90)
r.raise_for_status()
json.dump(r.json(), open("datos/osm.json", "w"))
print("elementos OSM:", len(r.json()["elements"]))
PY
```

Esperado: cientos de elementos. Si Overpass devuelve 429 o 504,
esperar unos minutos y reintentar una vez; no martillear el servicio.

### 2.3 Ortofoto PNOA del IGN (WMS)

Servicio verificado: `https://www.ign.es/wms-inspire/pnoa-ma`, capa
`OI.OrthoimageCoverage`, CRS EPSG:25830, tamaño máximo 4096×4096.
Se pide exactamente el cuadrado del área a 4096 px:

```bash
python3 - <<'PY'
import json, requests
area = json.load(open("datos/area.json"))
x0, y0, x1, y1 = area["bbox_utm"]
params = {
    "SERVICE": "WMS", "VERSION": "1.3.0", "REQUEST": "GetMap",
    "LAYERS": "OI.OrthoimageCoverage", "STYLES": "",
    "CRS": "EPSG:25830", "BBOX": f"{x0},{y0},{x1},{y1}",
    "WIDTH": 4096, "HEIGHT": 4096, "FORMAT": "image/jpeg",
}
r = requests.get("https://www.ign.es/wms-inspire/pnoa-ma",
                 params=params, timeout=120)
r.raise_for_status()
assert r.headers["content-type"].startswith("image/"), r.headers
open("datos/ortofoto.jpg", "wb").write(r.content)
print("ortofoto bytes:", len(r.content))
PY
```

Verificación obligatoria: abrir la imagen y comprobar que se reconoce
la Plaza Mayor. Si sale en blanco o es un XML de error, revisar BBOX y
capa contra el GetCapabilities del servicio antes de seguir. Después,
desaturar suavemente para que los edificios destaquen:

```bash
python3 - <<'PY'
from PIL import Image, ImageEnhance
im = Image.open("datos/ortofoto.jpg").convert("RGB")
im = ImageEnhance.Color(im).enhance(0.55)
im = ImageEnhance.Brightness(im).enhance(0.92)
im.save("web/public/ortofoto.jpg", quality=82)
print(im.size)
PY
```

## Fase 3. Extrusión de edificios a GLB

`scripts/extruir.py`: lee buildingpart, recorta al cuadrado, calcula
altura = plantas × 3,1 m con mínimo 3 m, extruye, fusiona por manzana
aproximada (rejilla de 100 m y mismo color) para bajar llamadas de
dibujo, y exporta `web/public/edificios.glb`. Color plano cálido con
variación leve por altura; tejado en el mismo material en esta fase.

```python
# extruir.py — Catastro buildingpart -> edificios.glb extruido
import json
import geopandas as gpd
import trimesh
from shapely.geometry import box

area = json.load(open("datos/area.json"))
ox, oy = area["origen_utm"]
x0, y0, x1, y1 = area["bbox_utm"]

gdf = gpd.read_file("datos/catastro/A.ES.SDGC.BU.47900.buildingpart.gml")
print("partes en el municipio:", len(gdf), "CRS:", gdf.crs)
gdf = gdf.to_crs("EPSG:25830")
gdf = gdf[gdf.geometry.intersects(box(x0, y0, x1, y1))].copy()
print("partes en el cuadrado:", len(gdf))
# Nombre del campo de plantas según INSPIRE; si difiere, parar y mirar
# las columnas reales con print(gdf.columns) antes de inventar nada.
col = "numberOfFloorsAboveGround"
assert col in gdf.columns, gdf.columns.tolist()

mallas = []
for _, fila in gdf.iterrows():
    plantas = fila[col]
    altura = max(3.0, (plantas if plantas and plantas > 0 else 1) * 3.1)
    geom = fila.geometry
    poligonos = geom.geoms if geom.geom_type == "MultiPolygon" else [geom]
    for pol in poligonos:
        if pol.area < 4:      # casetas y ruido menor de 4 m2 fuera
            continue
        m = trimesh.creation.extrude_polygon(pol, height=altura)
        m.apply_translation([-ox, -oy, 0])
        mallas.append(m)

print("mallas extruidas:", len(mallas))
escena = trimesh.util.concatenate(mallas)
escena.export("web/public/edificios.glb")
print("vertices:", len(escena.vertices), "caras:", len(escena.faces))
```

Verificación que puede fallar: partes en el cuadrado entre cientos y
pocos miles; si salen 0, el recorte o el CRS están mal. Si salen
decenas de miles, el cuadrado no se aplicó. Anotar las cifras reales
para el informe a Benito. Fusionar por manzana queda como mejora si
los FPS de la fase 6 no llegan; primero medir.

Calles OSM a líneas para etiquetas: generar `web/public/calles.json`
con nombre y puntos ya en coordenadas locales (restando el origen,
proyectando con pyproj). Solo vías con `name`; sin nombres, no hay
etiqueta que poner.

## Fase 4. Emblemas en Blender

Cuatro modelos low-poly hechos a mano, en `emblemas/`: catedral con su
torre, Ayuntamiento con reloj, iglesia de la Antigua con su torre y
San Pablo. Reglas:

- Escala real en metros, origen en la base, eje Y hacia el norte.
- Sin texturas fotográficas: color plano y silueta reconocible.
- Exportar cada uno a `web/public/emblemas/<nombre>.glb` y anotar su
  posición local (UTM menos origen) en `web/public/emblemas.json`.
- Donde haya emblema, excluir o rebajar el bloque catastral que lo
  duplique, para que no se solapen dos volúmenes.

Esto es trabajo manual de modelado: hacerlo con Benito mirando el
resultado, no prometer detalle que no exista. Si un emblema no sale
reconocible, se deja el bloque catastral y se dice.

## Fase 5. Paseo con React Three Fiber

```bash
cd ~/valladolid-3d
npm create vite@latest web -- --template react
cd web
npm install
npm install three @react-three/fiber @react-three/drei
```

La app, en español, debe llevar:

- Suelo de 800×800 m con `ortofoto.jpg` como textura, orientada con
  el norte hacia -Z y comprobada contra la Plaza Mayor real.
- `edificios.glb` y emblemas cargados con `useGLTF`.
- Dos modos: paseo en primera persona a 1,7 m y vuelo libre, con
  cambio por tecla y botón visible.
- Ciclo día/noche con hora real por defecto y control manual; niebla
  suave de Valladolid como guiño, desactivable.
- Etiquetas de calles y emblemas al acercar, desde `calles.json`.
- Marca «Nitisimo» discreta en una esquina.
- Créditos visibles, texto exacto, sin resumir:

> Edificios: Dirección General del Catastro, información transformada. Calles y nombres: © OpenStreetMap contributors, ODbL. Ortofoto y terreno: PNOA cedido por © Instituto Geográfico Nacional, CC BY 4.0.

Arranque solo local:

```bash
npm run dev -- --host 127.0.0.1 --port 5173
ss -tlnp | grep 5173    # debe mostrar 127.0.0.1:5173, nunca 0.0.0.0
```

Si `ss` muestra `0.0.0.0`, parar el servidor y corregir el arranque
antes de seguir. Sin claves ni cuentas: no hay nada que proteger
porque no sale de la máquina.

## Fase 6. Verificación

Checklist con resultados esperados, todo anotado para Benito:

1. Edificios contados: partes en el cuadrado y mallas extruidas,
   cifras de la fase 3. Cero o decenas de miles = fallo.
2. Alturas: muestra de 10 edificios conocidos comparando plantas×3,1
   con la realidad o con LiDAR PNOA si se descarga la tesela del
   centro desde el Centro de Descargas del CNIG
   (centrodedescargas.cnig.es, producto LiDAR). Desviaciones grandes
   en iglesias y torres son esperables: ahí manda el emblema manual.
3. Orientación: Plaza Mayor, catedral y San Pablo en su sitio y el
   norte correcto, mirando la escena y la ortofoto a la vez.
4. FPS en la Z440 y, si Benito lo prueba, en su móvil por la red
   local solo con su sí. Objetivo: paseo fluido, 30 FPS o más.
5. Tamaño total de descarga inicial (GLB + ortofoto + JS) menor de
   20–30 MB: `du -sh web/public web/dist` tras `npm run build`.
6. Créditos y marca Nitisimo visibles en pantalla, captura incluida.

## Fase 7. Opcional, solo si Benito lo pide

- **Godot** (MIT) si quiere videojuego de verdad: colisiones,
  personaje, misiones. Se reutilizan los mismos GLB.
- **3D Tiles / Cesium** solo si el prototipo crece a ciudad completa
  con teselas y niveles de detalle. Para 800×800 m es innecesario.
- Versiones históricas 1521, 1808 o 1936 cambiando edificios y
  rótulos, en la línea de sus vídeos de batallas.

## Licencias, en corto

- Catastro INSPIRE: uso y productos de valor añadido, incluido
  comercial, siempre transformando; no redistribuir el dato original.
- OpenStreetMap: ODbL, citar «© OpenStreetMap contributors»; una base
  de datos derivada publicada iría bajo ODbL.
- IGN/PNOA: CC BY 4.0, citar al Instituto Geográfico Nacional.

## Actualización y desinstalación

Actualizar datos: repetir la fase 2 (el ATOM se renueva dos veces al
año) y regenerar el GLB; guardar antes copia de `web/public`.
Desinstalar: borrar `~/valladolid-3d/` entero; no queda nada en el
sistema porque todo vive en esa carpeta y en su `.venv`.
