"""Validate raw results and summarize a completed run. Python standard library only."""
import csv,json,math
from pathlib import Path
from collections import Counter
def read(key):
    return json.loads(Path(key+'.json').read_text())
def table(path,rows):
    with open(path+'.csv','w',newline='') as f:
        w=csv.DictWriter(f,lineterminator='\n',fieldnames=list(dict.fromkeys(k for r in rows for k in r)))
        w.writeheader()
        w.writerows(rows)
def q(xs,p=.5):
    a=sorted(xs)
    return a[math.ceil(p*len(a))-1]
def stats(xs):
    return {k:round(q(xs,p),3) for k,p in [('p50',.5),('p95',.95),('max',1)]}
def reduction(raw,out):
    return 100*(1-out/raw)
def frac(rows,unit='Tokens'):
    raw=sum(r['compact'+unit] for r in rows)
    out=sum(r['view'+unit] for r in rows)
    drops=[reduction(r['compact'+unit],r['view'+unit]) for r in rows]
    return dict(n=len(rows),before=raw,after=out,pooled=round(reduction(raw,out),3),median=round(q(drops),3),
                min=round(min(drops),3),max=round(max(drops),3),improved=sum(d>0 for d in drops))
def count(rows,key):
    return len({r[key] for r in rows})
p=read('paired')
f=read('fixtures')
s=read('stdio')
a=read('admission')
assert p['live'] and s['live'] and not f['live']
assert p['bundleSHA256']==s['bundleSHA256']==f['bundleSHA256']
assert all(data['version']=='1.5.0' for data in [p,s,f,a])
arms=['native','strict','node','python']
attempts=p['cases']
assert len(attempts)==54 and len(f['cases'])==20 and all(r['ok'] for r in f['cases'])
assert len(set((r['name'],json.dumps(r['input'],sort_keys=True)) for r in attempts))==54
assert [(r['name'],r['input']) for r in attempts if not r['round']]==[(r['name'],r['input']) for r in f['cases']]
assert Counter(r['round'] for r in attempts)=={0:20,1:17,2:17}
valid=[r for r in attempts if r['ok']]
for r in valid+f['cases']:
    assert set(r['us'])==set(arms)
    assert all(len(samples)==45 and all(0<=x<math.inf for x in samples) for samples in r['us'].values())
    assert all(len(r[k+'SHA256'])==64 for k in ['body','compact','output'])
    assert all(r[k]>0 for k in ['compactBytes','viewBytes','compactTokens','viewTokens'])
assert all(r['status']==200 for r in valid)
rows=[]
for r in attempts:
    row={k:v for k,v in r.items() if k not in ('us','input')}
    row['input']=json.dumps(r['input'],sort_keys=True,separators=(',',':'))
    if r['ok']:
        for unit in ('Tokens','Bytes'):
            row[unit+'ReductionPct']=round(reduction(r['compact'+unit],r['view'+unit]),4)
        for arm in arms:
            for stat,val in stats(r['us'][arm]).items():
                row[arm+'_'+stat+'_us']=val
    rows.append(row)
table('results',rows)
table('stdio',s['calls'])
tools=sorted(r['name'] for r in f['cases'])
pertool=[]
for t in tools:
    group=[r for r in valid if r['name']==t]
    pertool.append(dict(name=t,attempts=sum(r['name']==t for r in attempts),**(frac(group) if group else {'n':0})))
table('tools',pertool)
cores={k:[q(r['us'][k]) for r in valid] for k in arms}
overheads={}
for k in ['native','strict']:
    pairs=list(zip(cores['node'],cores[k]))
    overheads[k]={'delta_us':stats([x-y for x,y in pairs]),'ratio':stats([x/y for x,y in pairs])}
sessions={}
for item in s['sessions']:
    runtime=item['runtime']
    assert item['tools']==20 and item['version']=='1.5.0'
    calls=[r for r in s['calls'] if r['runtime']==runtime]
    assert sorted(c['name'] for c in calls)==tools
    ok=[r for r in calls if r.get('ok')]
    sessions[runtime]=dict(success=len(ok),readyMs=round(item['readyMs'],2),ms=stats([r['ms'] for r in ok]))
assert set(sessions)=={'node','python'} and len(s['calls'])==40
matched=[t for t in tools if any(n==2 for n in Counter(r['outputSHA256'] for r in s['calls'] if r['name']==t and r.get('ok')).values())]
bursts=[]
assert [(r['kind'],r['width']) for r in a['runs']]==[('burst',w) for w in (1,4,8,16)]+[('rate',1),('partition',2)]
for run in a['runs']:
    calls=run['calls']
    assert sum(c['status']=='OK' for c in calls)==run['upstream']
    assert all(c['status'] in ['BUSY','OK'] for c in calls)
    if run['kind']=='burst':
        assert len(calls)==49 and calls[-1]['phase']=='recovery' and calls[-1]['status']=='OK'
        ok=[c['ms'] for c in calls[:-1] if c['status']=='OK']
        busy=[c['ms'] for c in calls[:-1] if c['status']=='BUSY']
        assert len(ok)==48*min(run['width'],4)//run['width'] and run['peak']==min(run['width'],4)
        bursts.append(dict(width=run['width'],ok=len(ok),busy=len(busy),acceptedMs=stats(ok),busyMs=stats(busy) if busy else None))
    elif run['kind']=='rate':
        assert [r['status'] for r in calls]==['OK']*60+['BUSY']
    else:
        assert [(r['id'],r['status']) for r in calls]==[('a','OK'),('a','BUSY'),('b','OK'),('a','OK')]
largest=max(valid,key=lambda r:r['compactTokens'])
summary=dict(attempts=len(attempts),success=len(valid),distinctBodies=count(valid,'bodySHA256'),distinctCompact=count(valid,'compactSHA256'),
    records=sum(r['records'] for r in valid),tools=count(valid,'name'),hosts=count(valid,'host'),failures=[r for r in attempts if not r['ok']],
    tokens=frac(valid),bytes=frac(valid,'Bytes'),largest=[largest['name'],largest['round'],largest['compactTokens']],
    withoutLargest=frac([r for r in valid if r is not largest]),withoutGitHubAPI=frac([r for r in valid if r['host']!='api.github.com']),
    small=frac([r for r in valid if r['compactTokens']<100]),catalogDefaults=frac([r for r in valid if r['round']==0]),
    coreMedianUs={k:stats(v) for k,v in cores.items()},nodeOverhead=overheads,guardedMs=stats([r['captureMs'] for r in valid]),
    stdio=sessions,matchingOutputs=len(matched),bursts=bursts)
w=read('window')
assert w['version']=='1.5.0' and w['upstream']==80 and len(w['calls'])==82
assert all(r['status']==('UPSTREAM_ERROR' if i==7 else 'BUSY' if i in (61,62) else 'OK') and r['i']==i and r['client']==i%2 for i,r in enumerate(w['calls'],1))
assert w['calls'][62]['elapsedMs']-w['calls'][61]['elapsedMs']>=61000
assert sorted(r['name'] for r in w['calls'][62:])==tools
summary['rollingWindow']=dict(Counter(r['status'] for r in w['calls']))
summary['uniqueBodies']=frac(list({r['bodySHA256']:r for r in valid}.values()))
Path('summary.json').write_text(json.dumps(summary,indent=2)+'\n')
