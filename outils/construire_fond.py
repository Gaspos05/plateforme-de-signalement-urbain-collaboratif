import json
from shapely.geometry import shape, mapping, box
from shapely.ops import unary_union
B=box(7.866,48.712,7.956,48.755)
def rnd(o):
    if isinstance(o,float): return round(o,5)
    if isinstance(o,(list,tuple)): return [rnd(x) for x in o]
    return o
def g(geom,tol=0): 
    geom=geom.intersection(B)
    if tol: geom=geom.simplify(tol,preserve_topology=True)
    if geom.geom_type=="GeometryCollection":
        from shapely.geometry import MultiPolygon, MultiLineString
        ps=[x for x in getattr(geom,'geoms',[]) if x.geom_type in("Polygon","MultiPolygon")]
        geom=unary_union(ps) if ps else geom
    m=mapping(geom)
    if "coordinates" not in m: return None
    return {"type":m["type"],"coordinates":rnd(m["coordinates"])}
feats=[]
for r in json.load(open('div.json')):
    if r['subtype']=='locality':
        n=r['names']['primary']
        feats.append({"type":"Feature","properties":{"k":"commune" if n=="Herrlisheim" else "voisine","n":n},"geometry":g(shape(r['g']),0.00005)})
for r in json.load(open('water.json')):
    if r['class']=='swimming_pool': continue  # piscines : souvent privées, hors trame bleue
    s=shape(r['g']).intersection(B)
    if s.is_empty: continue
    feats.append({"type":"Feature","properties":{"k":"eau","c":r['class']},"geometry":g(shape(r['g']),0.00002)})
# trame verte : boisements, prairies, parcs, zones humides, arbres
VERT={"forest":"foret","wood":"foret","scrub":"prairie","grassland":"prairie","meadow":"prairie","grass":"prairie",
      "park":"parc","garden":"parc","cemetery":"parc","pitch":"parc","playground":"parc","allotments":"parc","orchard":"verger",
      "wetland":"humide"}
for f in ('land.json','landuse.json'):
    try: rows=json.load(open(f))
    except FileNotFoundError: continue
    for r in rows:
        sh=shape(r['g'])
        if sh.intersection(B).is_empty: continue
        if r['class'] in ('tree','tree_row'):
            feats.append({"type":"Feature","properties":{"k":"arbre"},"geometry":g(sh)}); continue
        v=VERT.get(r['class'])
        if v: feats.append({"type":"Feature","properties":{"k":"vert","v":v},"geometry":g(sh,0.00002)})
bl=[shape(r['g']) for r in json.load(open('bld.json'))]
u=unary_union(bl)
feats.append({"type":"Feature","properties":{"k":"bati"},"geometry":g(u,0.000015)})
for r in json.load(open('seg.json')):
    if r['subtype']!='road': continue
    n=r['names']['primary'] if r['names'] else ""
    s=shape(r['g']).intersection(B)
    if s.is_empty: continue
    feats.append({"type":"Feature","properties":{"k":"route","c":r['class'],"n":n},"geometry":g(shape(r['g']))})
feats=[f for f in feats if f["geometry"]]
json.dump({"type":"FeatureCollection","features":feats},open('fond-herrlisheim.json','w'),separators=(',',':'))
from collections import Counter
print(Counter(f['properties'].get('c') for f in feats if f['properties']['k']=='route'))
