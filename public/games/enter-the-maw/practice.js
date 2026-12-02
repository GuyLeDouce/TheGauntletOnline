'use strict';
/*
  Production adapter: PRACTICE MODE. No wallet, no balance, no credits, no CHARM, no prizes.
  Spins call /api/arcade/maw/practice/spin, which runs the public engine and returns an outcome in
  practice points (no value). Practice state lives in this page only and is never saved.
*/
window.MAW_PRACTICE=true;
let pstate={balance:0,bet:25,free:0,last:0,bonusTotal:0,charges:{},revision:0,portalWaves:0,roundPaid:0};
function applyRules(rules){
  if(!rules)return;
  setLadder(rules.extendedLadder);bets=rules.bets;buyMultiple=null;
  if(!state.free&&!bets.includes(state.bet))state.bet=bets.at(-1);
}
function applyState(next){
  pstate={...next,balance:0};
  state={...next,balance:0,bet:next.free?next.bet:Math.min(next.bet,bets.at(-1)),charges:Object.fromEntries(bets.map(b=>[b,next.charges[b]||0]))};
}
async function requestApi(body){
  let response,packet;
  try{
    response=await fetch('/api/arcade/maw/practice/spin',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),cache:'no-store'});
    packet=await response.json().catch(()=>null);
  }catch{const e=new Error('Connection interrupted. Tap Spin to try again.');e.transient=true;throw e;}
  if(response.ok&&packet)return packet;
  const e=new Error(packet?.error||'The practice spin could not be completed.');
  e.code=response.status;throw e;
}
async function settleSpin(portalOnly=false){
  return requestApi({portalOnly,bet:state.bet,state:{free:pstate.free,bet:pstate.bet,portalWaves:pstate.portalWaves,roundPaid:pstate.roundPaid,bonusTotal:pstate.bonusTotal,charges:pstate.charges,revision:pstate.revision}});
}
function identity(){
  $('identity').style.display='none';
  $('who').textContent='Practice mode · no wallet, no balance, no prizes';
}
function showLogin(){}
function loadRanks(){$('rankDate').textContent='No leaderboard in practice';return Promise.resolve();}
(function boot(){
  playerName='Practice';
  applyRules({extendedLadder:true,bets:bets,buyMultiple:null});
  state={...fresh(),balance:0,charges:Object.fromEntries(bets.map(b=>[b,0]))};
  const label=document.querySelector('.stats div label');if(label)label.textContent='Wallet';
  identity();refresh();message('Practice mode · free play, no value · press Spin');
  document.addEventListener('visibilitychange',()=>{});
})();
$('info').onclick=()=>openDialog('<div class="eyebrow peach">UGLY ARCADE · PRACTICE MODE</div><h2>Enter the Maw</h2><p>The Watchers came to study us. Now something underneath Ugly City is watching them.</p><p><strong>Free practice, no value.</strong> There is no wallet, no balance and no credits. Wins are shown in practice points, which cannot be kept, converted or redeemed. Nothing is saved when you leave. Real CHARM is not used, and the exchange is switched off.</p><p>The reel engine is the public Enter the Maw client engine, unmodified. Spins are resolved by a new practice endpoint, not the original game server, so the bet sizes shown and the rules are the client&#8217;s published defaults and are not confirmed as the original game&#8217;s settings. Buying the Feeding Frenzy and the leaderboard are not part of practice.</p><p>Character art by Vince / Ugly Labs, from the collector&#8217;s UglyDex cards. No general-use asset licence is granted.</p><button id="showRules" class="dialogbtn">Rules &amp; payouts</button>');
