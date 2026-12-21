import pyarrow.dataset as ds, pyarrow.compute as pc, pyarrow.fs as fs, json, sys, time
from shapely import wkb
from shapely.geometry import mapping
R="overturemaps-us-west-2/release/2026-12-16.0"
f=fs.S3FileSystem(anonymous=True,region="us-west-2")
W,S,E,N=7.866,48.712,7.956,48.755
def get(path,cols,extra=None):
    t=time.time()
    d=ds.dataset(f"{R}/{path}",filesystem=f,format="parquet")
    flt=(pc.field("bbox","xmin")<E)&(pc.field("bbox","xmax")>W)&(pc.field("bbox","ymin")<N)&(pc.field("bbox","ymax")>S)
    if extra is not None: flt=flt&extra
    tb=d.to_table(filter=flt,columns=cols+["geometry"])
    print(path,tb.num_rows,round(time.time()-t),file=sys.stderr)
    out=[]
    for r in tb.to_pylist():
        g=mapping(wkb.loads(r.pop("geometry"))); r["g"]=g; out.append(r)
    return out
which=sys.argv[1]
if which=="div": o=get("theme=divisions/type=division_area",["names","subtype"],pc.field("country")=="FR")
if which=="seg": o=get("theme=transportation/type=segment",["names","class","subtype"])
if which=="bld": o=get("theme=buildings/type=building",["class"])
if which=="water": o=get("theme=base/type=water",["class","subtype"])
if which=="land": o=get("theme=base/type=land",["class","subtype"])
if which=="landuse": o=get("theme=base/type=land_use",["class","subtype"])
json.dump(o,open(which+".json","w"),default=str)
