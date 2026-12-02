'use strict';
/*
  Adapter for the Ugly Arcade TEST ledger. Replaces the original players.js (Discord login,
  live leaderboard, live API). Talks only to /api/test-arcade/*. Test credits only.
*/
function applyRules(rules){
  if(!rules)return;
  setLadder(rules.extendedLadder);
  bets=rules.bets;
  buyMultiple=rules.buyMultiple;
  if(!state.free && !bets.includes(state.bet))state.bet=bets.at(-1);
}
function applyState(next){
  state={...next,bet:next.free?next.bet:Math.min(next.bet,bets.at(-1)),charges:Object.fromEntries(bets.map(b=>[b,next.charges[b]||0]))};
  window.dispatchEvent(new CustomEvent('arcade:balance'));
}
async function requestApi(path,body){
  const url='/api/test-arcade/maw/'+path;
  const options={cache:'no-store'};
  if(body!==undefined)Object.assign(options,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const retryable=path==='spin'||path==='session';
  for(let attempt=0;;attempt++){
    let response,error;
    try{
      response=await fetch(url,options);
      let packet;
      try{packet=await response.json();}catch{}
      if(response.ok && packet)return packet;
      error=new Error(packet?.error||'The arcade could not confirm this request.');
      error.state=packet?.state;error.rules=packet?.rules;error.code=response.status;error.reason=packet?.code;
    }catch{error=new Error('Connection interrupted.');}
    error.transient=!error.code||error.code===408||error.code===429||error.code>=500;
    if(!retryable||!error.transient||attempt>=2){
      if(path==='spin' && error.transient)error.message='Spin confirmation delayed. Tap Spin to check the same spin.';
      throw error;
    }
    await wait(650*3**attempt+Math.random()*250);
  }
}
let pending=null;
async function settleSpin(portalOnly=false,buyFrenzy=false,quotedMultiple=20){
  if(!pending)pending={portalOnly,buyFrenzy,buyMultiple:quotedMultiple,bet:state.bet,revision:state.revision,request:crypto.randomUUID()};
  try{const result=await requestApi('spin',pending);pending=null;return result;}
  catch(e){
    if(!e.transient)pending=null;
    if(e.code===404){playerName='';showLogin();}
    throw e;
  }
}
document.getElementById('modeBadge').textContent='TEST ONLY · NO REAL VALUE';document.getElementById('acctTitle').textContent='Your test wallet';document.getElementById('acctNote').textContent='Credits here are play money on a fake ledger. They start at zero.';
function identity(){
  $('identity').textContent=playerName?'New test account':'Test wallet unavailable';
  $('who').textContent=playerName?'Playing as '+playerName:'';
}
function showLogin(){
  openDialog('<div class="eyebrow peach">UGLY ARCADE · TEST PREVIEW</div><h2>Test arcade is off</h2><p id="loginError" role="alert">The test ledger is not enabled on this server, so Enter the Maw cannot be played here. Nothing real is involved either way.</p><a class="discord-login" href="/">Back to the lobby</a>');
}
function accept(p){
  pending=null;playerName=p.name;playerDay=p.day;applyRules(p.rules);applyState(p.state);identity();refresh();schedulePortal();
}
async function loadRanks(){
  $('rankDate').textContent='Not part of this preview';
}
$('identity').onclick=async()=>{
  stopAuto();
  if(!playerName)return;
  if(!confirm('Start a new test account? It opens at zero credits and zero TEST-CHARM, and the current one is left behind.'))return;
  try{
    const r=await fetch('/api/test-arcade/session/reset',{method:'POST',cache:'no-store'});
    if(!r.ok)throw new Error('Could not start a new test account.');
    pending=null;state=fresh();$('payoutReveal').hidden=true;draw(opening);markWave(0);
    accept(await requestApi('session'));message('New test account · 0 credits');
  }catch(e){message(e.message);}
};
async function syncVisit(initial=false){
  if(busy||autoLeft)return;
  try{const p=await requestApi('session');accept(p);if(initial)message(p.state.balance?'Welcome back, '+p.name:'Test account · 0 credits · get test credits to play');}
  catch(e){if(e.code===404){playerName='';identity();refresh();if(initial)showLogin();}else message(e.message);}
}
window.addEventListener('arcade:external-balance',()=>syncVisit());
syncVisit(true);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)syncVisit();});
