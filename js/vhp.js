// VHP/KOIN page: chart, price and arb panel (moved out of vhp.html so the page can forbid inline scripts).
{
const PAIR='1NqLghiFRwkXZR7NBFHHiCJkF5gLHyJap1';
const RPC='https://api.koinos.io';
const PAGE=100, CACHE_KEY='vhpkoin-cache-v1';
let rows=[];            // {seq,id,t,a,b,swap} a=VHP reserve, b=KOIN reserve (raw 8-dec)
let oldestSeq=null, tf=3600, mode='candle', inv=false, koinUsd=null, koinUsdSrc=null, busy=false;

const $=id=>document.getElementById(id);
const status=s=>$('status').textContent=s;
const rpc=async(m,p,tries=3)=>{
  for(let k=0;k<tries;k++){
    try{const r=await fetch(RPC,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:m,params:p})});
      const j=await r.json(); if(j.error) throw new Error(j.error.data||j.error.message); return j.result;}
    catch(e){ if(k===tries-1) throw e; await new Promise(r=>setTimeout(r,800*(k+1))); }
  }
};
const b64=s=>Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
const pb=u=>{const o={};let i=0;const vr=()=>{let r=0n,s=0n,b;do{b=u[i++];r|=BigInt(b&127)<<s;s+=7n}while(b&128);return r};
  while(i<u.length){const k=Number(vr()),f=k>>3,t=k&7;if(t===0)o[f]=vr();else if(t===2){const l=Number(vr());o[f]=u.slice(i,i+l);i+=l}else break}return o};

function parse(values){
  const out=[];
  for(const v of values){
    if(!v.trx) continue;
    const ev=(v.trx.receipt?.events||[]).filter(e=>e.source===PAIR);
    const syncs=ev.filter(e=>e.name==='core.sync_event');
    if(!syncs.length) continue;
    const d=pb(b64(syncs[syncs.length-1].data));
    const kind=ev.some(e=>e.name==='core.swap_event')?'Swap':ev.some(e=>e.name==='core.mint_event')?'Add liq.':ev.some(e=>e.name==='core.burn_event')?'Remove liq.':'Sync';
    out.push({seq:+v.seq_num,id:v.trx.transaction.id,a:Number(d[1]||0n)/1e8,b:Number(d[2]||0n)/1e8,kind,t:null});
  }
  return out;
}

async function addTimes(list){
  const need=list.filter(r=>!r.t);
  for(let i=0;i<need.length;i+=50){
    const chunk=need.slice(i,i+50);
    const tx=await rpc('transaction_store.get_transactions_by_id',{transaction_ids:chunk.map(r=>r.id)});
    const blkOf={};
    (tx.transactions||[]).forEach((t,k)=>{const id=t.transaction?.id||chunk[k].id;blkOf[id]=t.containing_blocks?.[0];});
    const bids=[...new Set(Object.values(blkOf).filter(Boolean))];
    if(!bids.length) continue;
    const bl=await rpc('block_store.get_blocks_by_id',{block_ids:bids,return_block:true,return_receipt:false});
    const tsOf={};
    for(const b of bl.block_items||[]) tsOf[b.block_id]=Number(b.block?.header?.timestamp||0);
    for(const r of chunk){const ts=tsOf[blkOf[r.id]]; if(ts) r.t=Math.floor(ts/1000);}
  }
}

async function fetchPage(beforeSeq){
  const p={address:PAIR,limit:PAGE,ascending:false,irreversible:false};
  if(beforeSeq!=null) p.seq_num=String(beforeSeq);
  const h=await rpc('account_history.get_account_history',p);
  return h.values||[];
}

function save(){try{localStorage.setItem(CACHE_KEY,JSON.stringify(rows.slice(-6000)))}catch(e){}}
function load(){try{const r=JSON.parse(localStorage.getItem(CACHE_KEY)||'[]');if(Array.isArray(r))rows=r.filter(x=>x.t)}catch(e){rows=[]}}
function merge(list){
  const m=new Map(rows.map(r=>[r.seq,r]));
  for(const r of list) if(r.t) m.set(r.seq,r);
  rows=[...m.values()].sort((x,y)=>x.seq-y.seq);
  oldestSeq=rows.length?rows[0].seq:oldestSeq;
}

async function loadOlder(pages){
  for(let p=0;p<pages;p++){
    const start=oldestSeq!=null?oldestSeq-1:null;
    if(start!=null&&start<0){status('Reached the start of the pool history');return;}
    status(`Loading older trades… (${rows.length} loaded)`);
    const vals=await fetchPage(start);
    if(!vals.length) return;
    const list=parse(vals); await addTimes(list); merge(list);
    const minSeq=Math.min(...vals.map(v=>+v.seq_num));
    oldestSeq=Math.min(oldestSeq??minSeq,minSeq);
    render();
  }
}

async function loadNew(){
  const newest=rows.length?rows[rows.length-1].seq:-1;
  let start=null, got=[];
  for(let p=0;p<20;p++){
    const vals=await fetchPage(start);
    if(!vals.length) break;
    got.push(...parse(vals));
    const minSeq=Math.min(...vals.map(v=>+v.seq_num));
    if(minSeq<=newest||newest<0) break;
    start=minSeq-1;
  }
  got=got.filter(r=>r.seq>newest);
  if(got.length){await addTimes(got);merge(got);}
}

// ---- chart ----
const el=$('chart');
const chart=LightweightCharts.createChart(el,{
  layout:{background:{color:'#171a20'},textColor:'#b4bac8',fontFamily:'Inter, system-ui, sans-serif',fontSize:14},
  grid:{vertLines:{color:'#20242c'},horzLines:{color:'#20242c'}},
  rightPriceScale:{borderColor:'#262a33'},
  timeScale:{borderColor:'#262a33',timeVisible:true,secondsVisible:false},
  crosshair:{mode:0},autoSize:true
});
const fmt={type:'price',precision:6,minMove:0.000001};
const candles=chart.addCandlestickSeries({upColor:'#26a69a',downColor:'#ef5350',borderVisible:false,wickUpColor:'#26a69a',wickDownColor:'#ef5350',priceFormat:fmt});
const line=chart.addLineSeries({color:'#ff7a1a',lineWidth:2,priceFormat:fmt,visible:false});
const vol=chart.addHistogramSeries({priceScaleId:'vol',priceFormat:{type:'volume'},color:'#2a3140'});
chart.priceScale('vol').applyOptions({scaleMargins:{top:0.8,bottom:0}});

const px=r=>{const p=r.b/r.a;return inv?1/p:p};
const n=(x,d=4)=>x.toLocaleString(undefined,{maximumFractionDigits:d,minimumFractionDigits:Math.min(d,2)});

function render(){
  if(!rows.length) return;
  const bars=new Map(); let prev=null;
  for(const r of rows){
    if(!r.a||!r.b) {prev=r;continue;}
    const p=px(r), k=Math.floor(r.t/tf)*tf;
    const dK=prev&&r.kind==='Swap'?Math.abs(r.b-prev.b):0;
    let c=bars.get(k);
    if(!c){const o=prev&&prev.a&&prev.b?px(prev):p;c={time:k,open:o,high:Math.max(o,p),low:Math.min(o,p),close:p,v:0};bars.set(k,c);}
    c.high=Math.max(c.high,p);c.low=Math.min(c.low,p);c.close=p;c.v+=dK;
    prev=r;
  }
  const arr=[...bars.values()].sort((x,y)=>x.time-y.time);
  candles.setData(arr.map(({time,open,high,low,close})=>({time,open,high,low,close})));
  line.setData(arr.map(c=>({time:c.time,value:c.close})));
  vol.setData(arr.map(c=>({time:c.time,value:c.v,color:c.close>=c.open?'rgba(38,166,154,.35)':'rgba(239,83,80,.35)'})));
  candles.applyOptions({visible:mode==='candle'});line.applyOptions({visible:mode==='line'});

  const last=rows[rows.length-1], p=px(last);
  $('price').textContent=n(p,6);
  $('priceLbl').textContent=inv?'VHP per KOIN':'KOIN per VHP';
  $('res').textContent=`${n(last.a,0)} / ${n(last.b,0)}`;
  const now=Date.now()/1000, dayAgo=rows.filter(r=>r.t<=now-86400).pop();
  if(dayAgo){const c=(p/px(dayAgo)-1)*100;$('chg').textContent=(c>=0?'+':'')+c.toFixed(2)+'%';$('chg').className=c>=0?'up':'down';}
  else $('chg').textContent='—';
  let v=0;for(let i=1;i<rows.length;i++){const r=rows[i];if(r.t>now-86400&&r.kind==='Swap')v+=Math.abs(r.b-rows[i-1].b);}
  $('vol').textContent=n(v,0);
  const vhpKoin=last.b/last.a;
  // KOIN | USD (the visitor's choice, js/koin-value.js): in KOIN, VHP's value is this pool's KOIN per VHP
  if(window.KoinValue&&KoinValue.get()==='KOIN'){$('usd').textContent=`VHP ${n(vhpKoin,5)} KOIN`;$('usdLbl').textContent='Value in KOIN (this pool)';}
  else{$('usd').textContent=koinUsd?`VHP $${n(vhpKoin*koinUsd,5)}`:'—';
  $('usdLbl').textContent=koinUsd?`≈ USD · KOIN $${n(koinUsd,5)} (${koinUsdSrc?koinUsdSrc.label+(koinUsdSrc.thin?', thin: rough':''):'KoinDX'})`:'≈ USD (no deep enough KOIN pool right now)';}

  const tb=[];
  for(let i=rows.length-1;i>=Math.max(1,rows.length-40);i--){
    const r=rows[i],q=rows[i-1],dK=r.b-q.b,dV=r.a-q.a;
    const id=String(r.id);
    tb.push(`<tr><td>${new Date(r.t*1000).toLocaleString()}</td><td>${r.kind}</td><td>${n(px(r),6)}</td><td class="${dK>=0?'up':'down'}">${(dK>=0?'+':'')+n(dK,2)}</td><td class="${dV>=0?'up':'down'}">${(dV>=0?'+':'')+n(dV,2)}</td><td><a href="https://koinosscan.com/tx/${encodeURIComponent(id)}" target="_blank" rel="noopener">${id.slice(6,14).replace(/[^0-9a-zA-Z]/g,'')}…</a></td></tr>`);
  }
  $('trades').innerHTML=tb.join('');
  const first=rows[0];
  arb();
  for(const h of window.KC.hooks)try{h()}catch(e){console.error(e)}
  status(`${rows.length} pool updates since ${new Date(first.t*1000).toLocaleDateString()} · updated ${new Date().toLocaleTimeString()}`);
}

// ---- arbitrage vs burning (burn: 1 KOIN -> 1 VHP) ----
const FEE=0.9975;
const swapOut=(rin,rout,x)=>rout*FEE*x/(rin+FEE*x);
// best x maximises out(x)-x  =>  rin+FEE*x = sqrt(rin*rout*FEE)
const bestSize=(rin,rout)=>Math.max(0,(Math.sqrt(rin*rout*FEE)-rin)/FEE);
const breakEven=(rin,rout)=>Math.max(0,(rout*FEE-rin)/FEE);
let bestBuy=0;
function arb(){
  const last=rows[rows.length-1]; if(!last||!last.a||!last.b) return;
  const V=last.a, K=last.b, inK=window.KoinValue&&KoinValue.get()==='KOIN';
  const usd=v=>inK?` (≈ ${n(v*K/V,2)} KOIN)`:koinUsd?` ($${n(v*koinUsd,2)})`:''; // v VHP, in the visitor's unit
  // buy VHP with KOIN in pool
  const buyRate=FEE*V/K, bx=bestSize(K,V), bo=swapOut(K,V,bx), bg=bo-bx;
  bestBuy=bx;
  const buyOpen=buyRate>1;
  $('buyRate').textContent=n(buyRate,5)+' VHP / KOIN';
  $('buyBig').textContent=buyOpen?`+${((buyRate-1)*100).toFixed(3)}% vs burning`:`${((buyRate-1)*100).toFixed(3)}%: burning is better`;
  $('buyBig').className='big '+(buyOpen?'up':'down');
  $('buyBest').textContent=buyOpen?n(bx,2)+' KOIN':'—';
  $('buyOut').textContent=buyOpen?n(bo,2)+' VHP':'—';
  $('buyGain').textContent=buyOpen?'+'+n(bg,2)+' VHP'+usd(bg):'—';
  $('buyAvg').textContent=buyOpen?n(bo/bx,5)+' VHP / KOIN':'—';
  $('buyBE').textContent=buyOpen?n(breakEven(K,V),2)+' KOIN':'—';
  const edge=(buyRate-1)*100;
  $('arbTitle').textContent=edge>=thr()?`Buying VHP beats burning by ${edge.toFixed(2)}%, above your ${thr()}% alert level`:bg>=0.01?'Buying VHP in the pool beats burning right now':buyOpen?'Tiny edge right now: not worth a trade yet':'No edge right now: burning is as good or better';
  $('arb').classList.toggle('live',edge>=thr());
  calc();
}

// alert level for the headline (the edge-history chart was removed)
const thr=()=>5;
function calc(){
  const last=rows[rows.length-1]; if(!last||!last.a) return;
  const x=parseFloat($('amt').value);
  if(!(x>0)){$('calcOut').textContent='—';$('calcDiff').textContent='—';$('calcRate').textContent='—';return;}
  const o=swapOut(last.b,last.a,x), d=o-x;
  $('calcOut').textContent=`${n(o,4)} VHP`;
  $('calcDiff').textContent=`${d>=0?'+':''}${n(d,4)} VHP`;
  $('calcDiff').className=d>=0?'up':'down';
  $('calcRate').textContent=`${n(o/x,5)} VHP / KOIN`;
}
$('amt').addEventListener('input',calc);
$('calc').addEventListener('submit',e=>{e.preventDefault();calc();});
$('useBest').addEventListener('click',()=>{const x=bestBuy;if(x>0){$('amt').value=x.toFixed(2);calc();}});

// liquidity-weighted median of the KOIN/stablecoin pools (js/koinprice.js), so one near-empty pool can't move the
// USD price shown; no single-pool fallback (no usable pool = no USD price)
async function getUsd(){try{
  if(!window.KoinPrice)return;
  const p=await window.KoinPrice.read(rpc,typeof utils!=='undefined'?utils.encodeBase58:undefined);koinUsd=p?p.price:null;koinUsdSrc=p;}catch(e){}}

async function refresh(){
  if(busy) return; busy=true;
  try{await loadNew();render();save();}
  catch(e){status('Refresh failed: '+e.message+' (will retry)');}
  busy=false;
}

function group(id,fn){$(id).addEventListener('click',e=>{const b=e.target.closest('button');if(!b)return;
  for(const x of $(id).children)x.classList.toggle('on',x===b);fn(b.dataset.v);});}
group('tf',v=>{tf=+v;render();try{localStorage.setItem('vhpkoin-tf',v)}catch(e){}});
group('inv',v=>{inv=v==='1';render();});
$('more').addEventListener('click',async()=>{if(busy)return;busy=true;try{await loadOlder(5);save();}catch(e){status('Load failed: '+e.message);}busy=false;render();});
$('reload').addEventListener('click',refresh);

addEventListener('afp:unit',()=>{try{render()}catch(e){}});
window.KC={get rows(){return rows},get koinUsd(){return koinUsd},rpc,pb,b64,refresh,hooks:[]};
(async()=>{
  try{const s=localStorage.getItem('vhpkoin-tf');if(s){tf=+s;for(const x of $('tf').children)x.classList.toggle('on',x.dataset.v===s);}}catch(e){}
  load(); if(rows.length){oldestSeq=rows[0].seq;render();}
  getUsd().then(render);
  busy=true;
  try{
    await loadNew();
    if(rows.length<800) await loadOlder(Math.ceil((800-rows.length)/PAGE));
    render();save();chart.timeScale().fitContent();
  }catch(e){status('Could not reach Koinos RPC: '+e.message);}
  busy=false;
  setInterval(refresh,30000);
  setInterval(()=>getUsd().then(render),300000);
})();
}
