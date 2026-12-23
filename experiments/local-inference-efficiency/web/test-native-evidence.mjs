import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const e=JSON.parse(readFileSync(new URL('./src/native-evidence.json',import.meta.url),'utf8'));
const median=xs=>{const s=[...xs].sort((a,b)=>a-b);return (s[Math.floor((s.length-1)/2)]+s[Math.floor(s.length/2)])/2};
assert.equal(e.schema,'qwen4-native-evidence/v1');
assert.equal(e.archives.length,5);
for(const [name,sha] of e.archives){assert.match(name,/^p0-.*\.zip$/);assert.match(sha,/^[0-9a-f]{64}$/)}
assert.equal(new Set(e.comparisons.map(c=>c.id)).size,e.comparisons.length);
assert.equal(e.comparisons.reduce((s,c)=>s+c.pairs.length*2,0),76);
for(const c of e.comparisons){
  assert.ok(c.pairs.length>=2);
  assert.ok(c.pairs.every(p=>p.length===4&&p.every(v=>Number.isFinite(v)&&v>0)));
}
const ref=e.comparisons[0];
assert.equal(ref.pairs.length,6);
assert.equal(ref.pairs.filter(p=>p[0]<15).length,2);
assert.equal(ref.pairs.filter(p=>p[1]<15).length,0);
assert.ok(Math.abs(median(ref.pairs.map(([a,b])=>b/a))-1.023249)<1e-5);
for(const c of e.cache){
  assert.equal(c.hits+c.misses,81920);
  assert.equal(c.reads,c.misses*1769472);
  assert.ok(c.resident<=c.slots);
  if(c.comparison)assert.ok(e.comparisons.some(x=>x.id===c.comparison));
}
const [a,b]=e.cache.slice(-2);
for(const key of ['resident','hits','misses','evictions','reads'])assert.equal(a[key],b[key]);
assert.equal(e.profile.encoderCount,793520);
assert.ok(Math.abs(e.profile.stages.reduce((s,x)=>s+x[1],0)-e.profile.rawMs)<.01);
assert.ok(e.profile.kernels.reduce((s,x)=>s+x[1],0)<=e.profile.rawMs);
assert.equal(e.roofline.reduce((s,x)=>s+x[3],0),191);
assert.equal(e.roofline.reduce((s,x)=>s+x[4].length*8,0),240);
for(const [,k,n,count,conditions,r] of e.roofline){
  assert.ok(k>0&&n>0&&r>0);
  assert.equal(conditions[0][0],1);assert.equal(conditions[0][1],1);
  assert.equal(conditions.at(-1)[0],count);
  assert.ok(conditions.every(row=>row.length===4&&row.every(v=>Number.isFinite(v)&&v>0)));
}
assert.equal(e.roofline.at(-1)[1]*e.roofline.at(-1)[2]*2,1017118720);
const ex=e.executive;
assert.equal(ex.baselineComparison,ref.id);
assert.equal(ex.parity,'bitwise_pass');
assert.equal(ex.estimatedLatencyPairsMs.length,ref.pairs.length);
for(const p of ex.estimatedLatencyPairsMs) {
  assert.equal(p.length,4);assert.ok(p.every(v=>Number.isFinite(v)&&v>0));
  assert.ok(p[2]>=p[0]&&p[3]>=p[1]);
}
assert.ok(Math.abs(median(ex.estimatedLatencyPairsMs.map(p=>p[1]/p[0]))-0.9114566318993316)<1e-10);
assert.ok(Math.abs(median(ex.estimatedLatencyPairsMs.map(p=>p[3]/p[2]))-0.9698985603160164)<1e-10);
assert.equal(ex.peakRssMedianGiB.length,2);
assert.ok(ex.peakRssMedianGiB.every(v=>Number.isFinite(v)&&v>0));
console.log('Native evidence invariants: PASS (curated dataset only)');
