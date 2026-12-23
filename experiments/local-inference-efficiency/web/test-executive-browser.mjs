import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';

const url='http://127.0.0.1:4173/';
const server=spawn(process.execPath,['node_modules/vite/bin/vite.js','preview','--host','127.0.0.1','--port','4173','--strictPort'],{stdio:'inherit'});
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
let browser;
async function waitForServer(){
  for(let i=0;i<60;i++){
    if(server.exitCode!==null)throw new Error('Preview exited');
    try{if((await fetch(url)).ok)return;}catch{}
    await sleep(250);
  }
  throw new Error('Preview did not start');
}
async function inspectLayout(page,label){
  const issues=await page.evaluate(()=>{
    const issues=[];
    const width=document.documentElement.clientWidth;
    if(document.documentElement.scrollWidth>width+1)issues.push('page overflow: '+document.documentElement.scrollWidth+' > '+width);
    if(document.querySelectorAll('h1').length!==1)issues.push('Expected one h1');
    if(document.querySelectorAll('main').length!==1)issues.push('Expected one main');
    for(const node of document.querySelectorAll('main *')){
      if(!node.getClientRects().length||!Array.from(node.childNodes).some(n=>n.nodeType===3&&n.textContent.trim()))continue;
      if(node.closest('[aria-hidden="true"]'))continue;
      const style=getComputedStyle(node);
      if(style.visibility==='hidden'||style.display==='none')continue;
      if(parseFloat(style.fontSize)<13.99)issues.push('Small text: '+node.textContent.trim().slice(0,55)+' '+style.fontSize);
    }
    return issues;
  });
  assert.deepEqual(issues,[],label);
}
try{
  await waitForServer();
  await mkdir('visual-review',{recursive:true});
  browser=await chromium.launch({headless:true});
  for(const [width,height] of [[1440,1000],[768,1024],[390,844],[320,760]]){
    const page=await browser.newPage({viewport:{width,height},colorScheme:'light'});
    const errors=[];
    page.on('pageerror',error=>errors.push(String(error)));
    await page.goto(url+'?theme=light',{waitUntil:'domcontentloaded'});
    await page.locator('h1').waitFor();
    assert.match(await page.locator('.story-number').innerText(),/20\.09/);
    assert.equal(await page.locator('.trial-point').count(),12);
    assert.equal(await page.locator('.story-disclosure[open]').count(),0);
    assert.equal(await page.locator('.cache-column').count(),5);
    await inspectLayout(page,width+' collapsed');
    // Capture the rendered page, rather than a manually constructed mockup.
    await page.screenshot({path:'visual-review/'+width+'-light.png',fullPage:true,animations:'disabled',timeout:20000});
    await page.locator('.cache-column').last().click();
    assert.equal(await page.locator('.cache-column').last().getAttribute('aria-pressed'),'true');
    assert.match(await page.locator('.story-decision').innerText(),/Same read count as 8 GiB/);
    await page.locator('.cache-column').first().click();
    const pairs=page.locator('#deep-pairs');
    await pairs.locator(':scope > summary').click();
    assert.equal(await pairs.getAttribute('open'),'');
    await pairs.getByRole('button',{name:'Prefill',exact:true}).click();
    assert.equal(await pairs.getByRole('button',{name:'Prefill',exact:true}).getAttribute('aria-pressed'),'true');
    await pairs.locator(':scope > summary').click();
    assert.equal(await pairs.getAttribute('open'),null);
    // Inspect the deepest sections at each width, including table overflow containment.
    for(const id of ['deep-cache','deep-gpu','deep-config','deep-ledger']){
      const detail=page.locator('#'+id);
      await detail.locator(':scope > summary').click();
      assert.equal(await detail.getAttribute('open'),'');
      await inspectLayout(page,width+' '+id);
      await detail.locator(':scope > summary').click();
    }
    await page.getByRole('button',{name:'Switch to dark theme'}).click();
    assert.equal(await page.locator('html').getAttribute('data-theme'),'dark');
    await inspectLayout(page,width+' dark');
    if(width===1440||width===390)await page.screenshot({path:'visual-review/'+width+'-dark.png',fullPage:true,animations:'disabled',timeout:20000});
    assert.deepEqual(errors,[],width+' page errors');
    await page.close();
    console.log('Executive visual smoke PASS: '+width+'px');
  }
  const legacy=await browser.newPage({viewport:{width:390,height:844},colorScheme:'light'});
  await legacy.goto(url+'?view=legacy&theme=light',{waitUntil:'domcontentloaded'});
  await legacy.getByRole('heading',{level:1,name:'Qwen4 on Mac mini M6'}).waitFor();
  assert.equal(await legacy.locator('main').count(),1);
  await legacy.close();
  console.log('Legacy view reachable. Screenshot artifacts are evidence for visual review, not a human visual approval.');
}finally{
  if(browser)await browser.close();
  server.kill();
}
