"""Create a portable blind review bundle without pipeline names or source paths."""
from __future__ import annotations

import json
import shutil
import tempfile
from pathlib import Path
from typing import Any


def write_review_bundle(
    run: Path, cases: dict[str, list[dict[str, Any]]], schedule: dict[str, Any],
) -> None:
    from PIL import Image

    destination = run / "efficiency_review"
    if destination.exists():
        raise FileExistsError(destination)
    tmp = Path(tempfile.mkdtemp(prefix=".review-", dir=run))
    try:
        by_id = {r["artifact_id"]: r for records in cases.values() for r in records if r["valid"]}
        names: dict[str, str] = {}
        pairs = []
        for pair in schedule["pairs"]:
            images = []
            for side in ("a", "b"):
                artifact_id = pair[side]
                if artifact_id not in names:
                    name = f"image-{len(names):05d}.png"
                    row = by_id[artifact_id]
                    with Image.open(run / row["artifact_path"]) as image:
                        image.convert("RGB").save(tmp / name, format="PNG")
                    names[artifact_id] = name
                images.append(names[artifact_id])
            records = cases[pair["case_id"]]
            pairs.append({
                "pair_id": pair["pair_id"], "images": images,
                "prompt": records[0]["prompt"], "criteria": pair["criteria"],
            })
        payload = json.dumps({
            "schedule_hash": schedule["schedule_hash"], "pairs": pairs,
        }).replace("<", "\\u003c")
        (tmp / "index.html").write_text(HTML.replace("__PAYLOAD__", payload), encoding="utf-8")
        tmp.rename(destination)
    finally:
        if tmp.exists():
            shutil.rmtree(tmp)


HTML = """<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Blind image review</title>
<style>
*{box-sizing:border-box}body{font:15px system-ui;margin:0;background:#111827;color:#eee}
main{max-width:1300px;margin:auto;padding:20px}header,.controls{display:flex;gap:12px;align-items:center;flex-wrap:wrap}
img{width:100%;aspect-ratio:1;object-fit:contain;background:#090e17}
.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
button,input{font:inherit;padding:8px 12px;border:1px solid #536274;border-radius:6px}
button{color:#eee;background:#27364a;cursor:pointer}button.active{background:#08775e}
fieldset{display:flex;gap:8px;align-items:center;border:0;padding:5px 0}
legend{float:left;width:180px;padding:8px}small{color:#aab8ca}
</style><main><h1>Blind image review</h1>
<p>Choose independently for each criterion. A tie means comparable; Skip means unable to judge.
Judge detail plausibility, not sharpness alone. Pipeline identity is hidden.</p>
<header><label>Reviewer ID <input id="reviewer" placeholder="Pseudonym"></label>
<button id="prev">Previous</button><button id="next">Next</button><span id="progress"></span>
<button id="export">Export votes</button></header>
<p id="prompt"></p><div class="grid"><div><strong>Image A</strong><img id="a" alt="Image A"></div>
<div><strong>Image B</strong><img id="b" alt="Image B"></div></div><div id="criteria"></div></main>
<script>
const data=__PAYLOAD__, $=id=>document.getElementById(id);
let index=0, votes={}; const storage=()=> 'efficiency-review:'+data.schedule_hash+':'+$('reviewer').value.trim();
$('reviewer').onchange=()=>{votes={};try{votes=JSON.parse(localStorage.getItem(storage())||'{}')}catch{} render()};
function render(){
 const p=data.pairs[index]; if(!p){$('progress').textContent='No valid pairs';return}
 $('progress').textContent=(index+1)+' / '+data.pairs.length+' · '+Object.keys(votes).length+' choices';
 $('prompt').textContent=p.prompt; $('a').src=p.images[0];$('b').src=p.images[1];
 $('prev').disabled=index===0;$('next').disabled=index===data.pairs.length-1;
 $('criteria').replaceChildren();
 for(const criterion of p.criteria){
  const field=document.createElement('fieldset'), label=document.createElement('legend');
  label.textContent=criterion.replaceAll('_',' ');field.append(label);
  const key=p.pair_id+':'+criterion;
  for(const choice of ['a','tie','b','skip']){
   const b=document.createElement('button');b.textContent=choice.toUpperCase();
   b.className=votes[key]?.choice===choice?'active':'';
   b.onclick=()=>{if(!$('reviewer').value.trim()){alert('Enter reviewer ID first');return}votes[key]={pair_id:p.pair_id,criterion,choice};
     try{localStorage.setItem(storage(),JSON.stringify(votes))}catch{} render()};
   field.append(b)
  } $('criteria').append(field)
 }
}
$('prev').onclick=()=>{if(index>0)index--;render()};
$('next').onclick=()=>{if(index+1<data.pairs.length)index++;render()};
$('export').onclick=()=>{const reviewer=$('reviewer').value.trim();if(!reviewer){alert('Enter reviewer ID');return}
 const blob=new Blob([JSON.stringify({reviewer,schedule_hash:data.schedule_hash,votes:Object.values(votes)},null,2)],{type:'application/json'});
 const url=URL.createObjectURL(blob), a=document.createElement('a');a.href=url;a.download='efficiency-votes.json';a.click();URL.revokeObjectURL(url)};
render();
</script></html>"""
