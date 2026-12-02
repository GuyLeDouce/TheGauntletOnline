'use strict';
const $ = id => document.getElementById(id);
const E = MawEngine;
const symbols = [
  ['Ugly Cap #210','210','#b4c496'], ['Bandana #212','212','#c5b2d1'],
  ['Space Cowboy #2748','2748','#e5bd9c'], ['3D Specs #328','328','#a8c7bf'],
  ['Beige Half Cut #1497','1497','#e4c17d'], ['Mutation Wild','wild','#553e5b'], ['Portal Scatter','scatter','#54405f']
];
const opening = [[0,2,1],[3,1,5],[1,4,0],[6,0,3],[4,3,2]];
let buyMultiple=20;
let bets = [5,10,25,50,100,250,500,1000];
let playerName='', playerDay='';
const UNIT=()=>window.MAW_PRACTICE?'practice points':'credits';
const balText=n=>window.MAW_PRACTICE?'Practice':fmt(n);
const fresh=()=>({balance:0,bet:25,free:0,last:0,bonusTotal:0,charges:{},revision:0});
let archive=[];
try {
  const saved=JSON.parse(localStorage.getItem('ugly-arcade-test-maw-archive'));
  if(Array.isArray(saved))archive=[...new Set(saved.filter(id=>Number.isInteger(id)&&id>=0&&id<5))];
} catch {}
function preservePortraits(column){
  const added=[...new Set(column.filter(id=>id<5&&!archive.includes(id)))];
  archive.push(...added);
  try{localStorage.setItem('ugly-arcade-test-maw-archive',JSON.stringify(archive));}catch{}
  $('found').textContent=archive.length+' / 5';
  return added;
}
$('found').textContent=archive.length+' / 5';
$('archive').onclick=()=>{
  openDialog('<div class="eyebrow peach">UGLYDEX · MAW ARCHIVE</div><h2>What the Maw ate</h2><p>When the Maw eats a Squig, its portrait survives here. Discover all five in Feeding Frenzy.</p><div class="specimens">'+symbols.slice(0,5).map(([name,file],id)=>'<div class="'+(archive.includes(id)?'discovered':'unseen')+'"><img src="/assets/arcade/'+file+'.webp" alt=""><strong>'+name+'</strong><small>'+(archive.includes(id)?'Recovered':'Undiscovered')+'</small></div>').join('')+'</div>');
};
let state=fresh(), busy=false, autoLeft=0, autoTimer;
state.charges=Object.fromEntries(bets.map(b=>[b,[0,1,2].includes(state.charges?.[b])?state.charges[b]:0]));
function paintCharge(value){
  [...$('capacitor').children].forEach((node,i)=>node.classList.toggle('full',i<value));
  $('capacitor').setAttribute('aria-label',value+' of 3 charges');
  $('capacitor').parentElement.classList.toggle('primed',value===2);
}
const wait = ms => new Promise(resolve=>setTimeout(resolve,ms));
const fmt=n=>n.toLocaleString('en-US');

function message(text){$('status').textContent=text;}
function tile(id){
  const node=document.createElement('div'), img=new Image();
  node.className='tile'+(id>=5?' special':id===4?' legend':'');
  node.style.setProperty('--bg',symbols[id][2]);
  img.src='/assets/arcade/'+symbols[id][1]+'.webp'; img.alt=symbols[id][0]; node.append(img); return node;
}
function draw(grid) {
  $('reels').replaceChildren(...grid.map(col=>{
    const reel=document.createElement('div');reel.className='reel';reel.append(...col.map(tile));return reel;
  }));
  $('reels').setAttribute('aria-label',grid.map((col,i)=>'Reel '+(i+1)+': '+col.map(id=>symbols[id][0]).join(', ')).join('. '));
}
function refresh(){
  const notice=document.getElementById('fundsNotice');if(notice)notice.hidden=window.MAW_PRACTICE||!playerName||state.free>0||state.balance>=state.bet;
  paintCharge(state.charges[state.bet]);
  for(const id of ['archive','info','paytable'])$(id).disabled=busy;
  $('identity').disabled=busy||autoLeft>0;
  const lock=busy || state.free>0 || autoLeft>0;
  $('balance').textContent=balText(state.balance);$('bet').textContent=fmt(state.bet);
  $('lastWin').textContent=fmt(state.last);
  $('spintext').textContent=busy?'SPINNING':state.free?'FREE SPIN':'SPIN';
  $('minus').disabled=lock||state.bet===bets[0];$('plus').disabled=$('max').disabled=lock||state.bet===bets.at(-1);
  $('spin').disabled=busy||autoLeft>0||!playerName;$('auto').disabled=state.free>0||!playerName||(busy&&!autoLeft);
  $('auto').textContent=autoLeft?'■ Stop ('+autoLeft+')':'⟳ Auto spin';
  $('frenzyEntry').disabled=!playerName||busy||state.free>0||autoLeft>0||buyMultiple===null||state.balance<buyMultiple*state.bet;
  $('frenzyPrice').textContent=buyMultiple===null?(window.MAW_PRACTICE?'Not in practice · portals only':'Natural scatters only'):'Buy · '+fmt(buyMultiple*state.bet)+' credits';
}
function stopAuto(){clearTimeout(autoTimer);autoLeft=0;refresh();}
function openDialog(html){
  stopAuto();$('contents').innerHTML=html;if(!$('modal').open)$('modal').showModal();
}
let portalTimer;
function schedulePortal(){
  clearTimeout(portalTimer);
  const pending=state.free;
  if(!pending||busy||document.hidden||$('modal').open||!playerName)return;
  portalTimer=setTimeout(()=>{
    if(!busy&&!document.hidden&&!$('modal').open&&(state.free)>0)play(true);
  },950);
}
document.addEventListener('visibilitychange',schedulePortal);
$('modal').addEventListener('close',schedulePortal);
async function rupture(factor,bet){
  const layer=$('rupture');
  const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
  layer.hidden=false;layer.classList.remove('burst');
  $('ruptureMode').textContent='THIRD CHARGE · CORE BREACH';
  $('ruptureFactor').textContent='OVERLOAD';
  $('ruptureAward').textContent='Breaking the core…';
  paintCharge(3);ArcadeAudio.effect('maw');
  await wait(reduced?180:760);
  layer.classList.add('burst');$('ruptureFactor').textContent=factor+'×';
  $('ruptureAward').textContent=fmt(bet)+' bet × '+factor+' = +'+fmt(bet*factor)+' '+UNIT();
  ArcadeAudio.effect('overload');
  await wait(reduced?1100:2100);
  layer.hidden=true;
}
let activeLadder, rungNodes;
function setLadder(extended){
  const ladder=extended?E.LADDER:E.ORIGINAL_LADDER;
  if(activeLadder===ladder)return;
  activeLadder=ladder;
  rungNodes=ladder.map(factor=>{
    const node=document.createElement('span');node.textContent=fmt(factor)+'×';return node;
  });
  const rungs=$('rungs');
  rungs.replaceChildren(...rungNodes);
  rungs.style.setProperty('--rung-count',ladder.length);
  rungs.style.setProperty('--mobile-rung-count',extended?6:ladder.length);
  markWave(state.free?state.portalWaves:0);
}
function markWave(count){
  const active=Math.min(count,activeLadder.length)-1;
  rungNodes.forEach((n,i)=>{n.className=i===active?'active':i<active?'passed':'';});
  $('chainCount').textContent=count?'Win '+count+' · '+fmt(activeLadder[active])+'×':'First win pays 1×';
}
setLadder(false);
async function tumble(result){
  const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
  let subtotal=0;
  for(const [index,wave] of result.waves.entries()){
    const number=(result.waveOffset||0)+index+1;
    markWave(number);
    const reels=[...$('reels').children];
    for(const win of wave.wins)for(const [col,row] of win.cells)reels[col].children[row].classList.add('crumble');
    subtotal+=wave.amount;
    message('Win '+number+' · '+wave.multiplier+'×'+(result.factor>1?' × '+result.factor+' Maw':'')+' · +'+fmt(wave.amount));
    $('lastWin').textContent=fmt(subtotal);
    ArcadeAudio.cascade(index);
    await wait(reduced?190:660);
    for(const [col,reel] of reels.entries()){
      const old=[...reel.children];
      const origins=wave.origins[col];
      const count=origins.filter(row=>row===null).length;
      const entries=origins.map((row,y)=>{
        const node=row===null?tile(wave.next[col][y]):old[row];
        node.classList.remove('linked','crumble');
        return node;
      });
      reel.replaceChildren(...entries);
      if(!reduced)entries.forEach((node,y)=>{
        const distance=origins[y]===null?count:y-origins[y];
        if(distance)node.animate([{transform:'translateY(calc(-'+distance+' * (100% + 3px)))'},{transform:'translateY(0)'}],{duration:360,easing:'cubic-bezier(.35,.02,.7,1)'});
      });
    }
    $('reels').setAttribute('aria-label',wave.next.map((c,i)=>'Reel '+(i+1)+': '+c.map(id=>symbols[id][0]).join(', ')).join('. '));
    await wait(reduced?120:470);
  }
}
function revealPayout(title,credits,bet,detail){
  $('payoutTitle').textContent=title;
  $('payoutMultiple').textContent=fmt(credits/bet)+'×';
  $('payoutCredits').textContent=fmt(credits)+' '+UNIT()+(window.MAW_PRACTICE?' (practice)':' won');
  $('payoutDetail').textContent=detail;
  $('payoutReveal').hidden=false;
}
async function play(portalOnly=false,buyFrenzy=false,quotedMultiple=buyMultiple){
  if(busy||$('modal').open||!playerName)return;
  $('payoutReveal').hidden=true;
  busy=true;refresh();markWave(state.free?state.portalWaves:0);
  let priorCharge, result, free, settledBet;
    try{
      const packet=await settleSpin(portalOnly,buyFrenzy,quotedMultiple);
      settledBet=packet.bet;result=packet.result;free=packet.free;priorCharge=packet.priorCharge;
      applyRules(packet.rules);applyState(packet.state);playerDay=packet.day;
    }catch(error){
      busy=false;stopAuto();if(error.rules)applyRules(error.rules);if(error.state)applyState(error.state);
      message(error.message);refresh();return;
    }
  $('spin').disabled=true;refresh();
  paintCharge(priorCharge);
  // Keep the settled credit changes hidden until the reels have stopped.
  $('balance').textContent=balText(state.balance-result.totalWin);$('lastWin').textContent='—';
  message(free?'Feeding Frenzy · The Maw is watching':'Reels in motion…');
  ArcadeAudio.effect('spin');
  const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
  $('winflash').className='';
  draw(result.initialGrid);
  const reels=[...$('reels').children];reels.forEach(r=>r.classList.add('rolling'));
  const timers = reels.map((reel,column) => {
    let frame=column;
    if(reduced) return null;
    return setInterval(()=>{frame++;reel.replaceChildren(...[0,1,2].map(row=>tile((frame*3+row+column)%7)));},95);
  });
  await wait(reduced?40:350);
  for(const [i,reel] of reels.entries()){
    clearInterval(timers[i]);reel.replaceChildren(...result.initialGrid[i].map(tile));
    reel.classList.remove('rolling');ArcadeAudio.effect('stop');await wait(reduced?10:115);
  }
  if(result.charged){
    result.grid.forEach((col,x)=>col.forEach((id,y)=>{if(id===5||id===6)reels[x].children[y].classList.add('linked');}));
    paintCharge(priorCharge+1);ArcadeAudio.effect('charge');
    message('Wild + Portal · Core charge '+(priorCharge+1)+' / 3');
    await wait(reduced?100:600);
    if(result.overload)await rupture(result.overload,settledBet);
  }
  let recovered=[];
  if(free){
    const target=reels[result.mawReel];target.classList.add('feast');message('The Maw devours reel '+(result.mawReel+1)+' · '+result.factor+'× multiplier');
    ArcadeAudio.effect('maw');await wait(reduced?100:780);
    recovered=preservePortraits(result.initialGrid[result.mawReel]);
    target.replaceChildren(...result.grid[result.mawReel].map(tile));target.classList.remove('feast');target.classList.add('mutated');
    $('reels').setAttribute('aria-label','Reel '+(result.mawReel+1)+' mutated into three wilds. Win multiplier '+result.factor+'.');
    await wait(reduced?50:420);
  }
  await tumble(result);
  if(result.totalWin){
    ArcadeAudio.effect('win');
    const legendary=result.wins.some(w=>w.symbol===4);
    $('winflash').textContent=(legendary?'✦ LEGENDARY · ':result.totalWin>=10*settledBet?'BIG WIN · ':'WIN · ')+'+'+fmt(result.totalWin);
    $('winflash').className='show'+(legendary?' gold':'');
  }
  const lines=result.wins.length;
  const outcome=result.totalWin?'Won '+fmt(result.totalWin)+' · '+lines+' '+(lines===1?'line':'lines')+' / '+result.waves.length+' '+(result.waves.length===1?'wave':'waves'):'No line win';
  const remaining=state.free;
  message(outcome+(free?' · '+result.factor+'× · '+remaining+' free left':'')+(recovered.length?' · '+recovered.length+' archived':''));
  if(result.overload)message('Maw Overload '+result.overload+'× · +'+fmt(settledBet*result.overload)+' · Total win '+fmt(result.totalWin));
  else if(result.charged)message(outcome+' · Core '+result.nextCharge+'/3');
  if(result.maxWinHit){
    busy=false;stopAuto();
    const cap=E.MAX_WIN*settledBet;
    if(result.roundPayout>cap){
      revealPayout('MAX WIN HIT',result.roundPayout,settledBet,'Previously credited before the new limit');
      message('Feeding Frenzy complete · existing payout exceeds the new '+fmt(E.MAX_WIN)+'× limit');
      loadRanks();
      return;
    }
    revealPayout('MAX WIN HIT',cap,settledBet,free?'Feeding Frenzy complete · full round payout':'Maximum round payout');
    message('MAX WIN HIT · '+fmt(E.MAX_WIN)+'× · '+fmt(cap)+' '+UNIT()+' for this round');
    loadRanks();
    return;
  }
  if(result.totalWin>50*settledBet){
    revealPayout('Big win',result.totalWin,settledBet,'Single spin · '+fmt(settledBet)+' bet');
    await wait(1800);
  }
  if(free && !remaining){
    revealPayout('Feeding Frenzy complete',state.bonusTotal,settledBet,'Total bonus payout · '+fmt(settledBet)+' bet');
  }
  busy=false;refresh();
  loadRanks();
  if(result.freeAward){stopAuto();message(free?'Portal retrigger · +2 free spins · '+remaining+' remaining':'Portal open · 3 automatic free spins');schedulePortal();return;}
  if(free&&remaining){schedulePortal();return;}
  if(free&&!remaining)message('Frenzy complete · '+fmt(state.bonusTotal)+' '+UNIT()+' in bonus wins');
  if(autoLeft){autoLeft--;refresh();if(autoLeft)autoTimer=setTimeout(()=>play(),900);}
}
$('spin').onclick=()=>play();
$('auto').onclick=()=>{if(autoLeft)stopAuto();else{autoLeft=10;refresh();play();}};
document.addEventListener('visibilitychange',()=>{if(document.hidden)stopAuto();});
for(const [id,delta] of [['plus',1],['minus',-1],['max',99]])$(id).onclick=()=>{state.bet=bets[Math.min(bets.length-1,Math.max(0,bets.indexOf(state.bet)+delta))];refresh();};
$('frenzyEntry').onclick=()=>{
  if(buyMultiple===null)return;
  const quotedMultiple=buyMultiple;
  const cost=quotedMultiple*state.bet;
  openDialog('<div class="eyebrow peach">FEEDING FRENZY</div><h2>Buy three bonus spins?</h2><p>Play at '+fmt(state.bet)+' credits per spin. Entry costs '+fmt(cost)+' credits ('+quotedMultiple+'× your bet).</p><button id="buyFrenzy" class="dialogbtn">Spend '+fmt(cost)+' credits</button>');
  $('buyFrenzy').onclick=()=>{$('modal').close();play(false,true,quotedMultiple);};
};
$('sound').onclick=async()=>{const active=await ArcadeAudio.toggle();$('sound').setAttribute('aria-label',active?'Mute sound':'Turn sound on');$('sound').setAttribute('aria-pressed',String(active));$('sound').title=active?'Mute sound':'Turn sound on';};
$('city').onclick=()=>{const active=document.querySelector('.scene').classList.toggle('lit');$('city').innerHTML=active?'✦ &nbsp; NEON CITY':'✧ &nbsp; UGLY CITY';$('city').setAttribute('aria-pressed',String(active));};
$('close').onclick=()=>$('modal').close();
$('modal').addEventListener('click',ev=>{if(ev.target===$('modal')){const r=$('modal').getBoundingClientRect();if(ev.clientX<r.left||ev.clientX>r.right||ev.clientY<r.top||ev.clientY>r.bottom)$('modal').close();}});
function guide(){
  openDialog('<div class="eyebrow peach">UGLYDEX FIELD GUIDE</div><h2>Rules & payouts</h2><p>Five fixed paylines run left to right. Match at least three symbols starting on reel one. Each line pays its highest eligible award. Your total bet is split equally across the five lines.</p><div class="linekeys">'+E.LINES.map((rows,i)=>'<span title="Line '+(i+1)+'">'+Array.from({length:15},(_,n)=>'<i class="'+(rows[n%5]===Math.floor(n/5)?'on':'')+'"></i>').join('')+'</span>').join('')+'</div><table><thead><tr><th>Symbol</th><th>3</th><th>4</th><th>5</th></tr></thead><tbody>'+E.PAYTABLE.map((p,i)=>'<tr><td>'+symbols[i][0]+'</td>'+p.map(v=>'<td>'+v+'×</td>').join('')+'</tr>').join('')+'</tbody></table><p>Multipliers in the table apply to the stake per line.</p><h3>Cascade ladder</h3><p>All winning lines on one board pay at one rung. Winning tiles disappear once, surviving tiles fall in their columns, and fresh tiles fill the gaps. Each consecutive winning board advances the ladder. Each rung pays '+activeLadder.map(n=>fmt(n)+'×').join(', ')+', in order. Later waves repeat the top rung. '+(activeLadder===E.LADDER?'The entire round pays up to 4,444× the selected bet, including Overload and any Feeding Frenzy it triggers. A bought Frenzy has the same cap. Reaching the cap ends the round.':'The total round payout is uncapped.')+' A losing board ends the chain. Each paid spin starts at 1×. A Portal carries the triggering spin’s winning waves through every automatic free spin. An empty free spin holds the rung.</p><p>The free-spin Maw factor multiplies every wave. Overload awards are separate. Portals and Overload charges are checked only on the opening grid.</p><h3>Maw Overload</h3><p>A paid spin opening with both a Wild and a Portal anywhere earns one charge. Three charges at the same bet release an extra award on top of line wins, even when no line pays. Each bet keeps its own meter between visits. Free spins do not charge it.</p><p>Overload pays the total bet × 2 (60%), × 3 (25%), × 5 (10%), × 10 (4%), × 25 (0.9%) or × 100 (0.1%).</p><h3>Feeding Frenzy</h3><p>Three or more Portal Scatters anywhere on the opening grid of a paid spin award three automatic free spins at the triggering bet. '+(buyMultiple===null?'Bonus purchases are closed today.':'You can buy the three spins for '+buyMultiple+'× your bet.')+' A bought Frenzy starts its ladder at 1×. Scatters do not pay a line win. A Mutation Wild substitutes for any portrait.</p><p>On each free spin, the Maw chooses one of five reels equally, swallows all three symbols and returns three wilds. Swallowed portraits are recorded in your local Maw archive. The whole spin gets 2× (70%), 3× (25%) or 5× (5%). Three or more Portal Scatters on a bonus spin’s opening grid award two extra free spins before the Maw changes a reel. Extra spins can retrigger too.</p><p>Auto Spin runs up to ten spins and pauses when the bonus opens.</p>');
}
$('paytable').onclick=guide;
$('info').onclick=()=>openDialog('<div class="eyebrow peach">UGLY ARCADE · TEST PREVIEW</div><h2>Enter the Maw</h2><p>The Watchers came to study us. Now something underneath Ugly City is watching them.</p><p><strong>Test preview.</strong> This build runs on a fake test ledger. Arcade credits here have no value, nothing can be redeemed, and no real CHARM or NFT is involved. Every account opens at zero credits; get test credits from the test wallet.</p><p>The reel engine is the public Enter the Maw client engine, unmodified. The server that settles spins is a new test implementation, so bets, the bonus price and the leaderboard are provisional and not confirmed as the original live game&#8217;s settings.</p><p>Portraits come from the collector&#8217;s UglyDex cards. Character art by Vince / Ugly Labs; no general-use licence is granted. The skyline, Maw creature, feature icons and synthesized score are original arcade artwork and audio.</p><button id="showRules" class="dialogbtn">Rules &amp; payouts</button>');
$('info').addEventListener('click',()=>{$('showRules').onclick=guide;});
$('guidelist').innerHTML=[[5,'Mutation Wild','Substitutes'],[6,'Portal Scatter','Triggers free spins'],[4,'Legendary 1/1','Beige Half Cut']].map(([i,title,desc])=>'<div class="entry"><img src="/assets/arcade/'+symbols[i][1]+'.webp" alt=""><span><strong>'+title+'</strong><small>'+desc+'</small></span></div>').join('');
draw(opening);refresh();if(state.free)message('Feeding Frenzy · '+state.free+' free spins remaining');
