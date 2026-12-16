import json,sys
a=json.load(open(sys.argv[1])); b=json.load(open(sys.argv[2]))
skip={'ms','elapsed','took','t','time'}
diffs=[]
def walk(x,y,p):
    if isinstance(x,dict) and isinstance(y,dict):
        for k in sorted(set(x)|set(y)):
            if k in skip: continue
            if k not in x or k not in y: diffs.append((p+'.'+k,'missing', x.get(k), y.get(k))); continue
            walk(x[k],y[k],p+'.'+k)
    elif isinstance(x,list) and isinstance(y,list):
        if len(x)!=len(y): diffs.append((p,'len',len(x),len(y)))
        for i,(u,v) in enumerate(zip(x,y)): walk(u,v,f'{p}[{i}]')
    elif x!=y:
        if isinstance(x,(int,float)) and isinstance(y,(int,float)) and abs(x-y)<1e-6: return
        diffs.append((p,'val',x,y))
walk(a,b,'')
print('diffs:',len(diffs))
for d in diffs[:40]: print(d)
