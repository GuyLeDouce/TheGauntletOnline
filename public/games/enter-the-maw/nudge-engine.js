'use strict';
// Isolated no-value practice prototype. Not calibrated for any paid economy.
const MawNudge = (function makeEngine(){
 const WILD=5,GOLD=6,ARROW=7,CAP=4444,MAX_RESPINS=60;
 const pay=[[1,3,10],[1.5,4,12],[2,5,15],[3,8,25],[5,15,50]];
 const lines=[];
 for(let r=0;r<4;r++)lines.push([r,r,r,r,r]);
 for(let r=0;r<4;r++)for(let s=0;s<4;s++)if(r!==s)lines.push([r,s,r,s,r],[r,r,s,r,r],[r,s,s,s,r]);
 const unique=[...new Map(lines.map(l=>[l.join(","),l])).values()].slice(0,40);
 function random(n){const a=new Uint32Array(1),limit=4294967296-4294967296%n;do{crypto.getRandomValues(a)}while(a[0]>=limit);return a[0]%n}
 const weights=[30,25,18,12,8,7];
 function symbol(c,feature,ignite,draw){
  const roll=draw(1000);
  if(c>=1&&c<=3&&roll<20){const t=draw(1000);const mult=ignite?(t<900?50:t<980?100:t<998?500:1000):(t<500?1:t<750?2:t<880?3:t<950?5:t<985?10:t<997?15:25);return {id:GOLD,mult}}
  if(feature&&c===4&&roll<25)return {id:ARROW,mult:1};
  let x=draw(100);for(let i=0;i<weights.length;i++){if(x<weights[i])return {id:i,mult:1};x-=weights[i]}throw Error("Invalid draw");
 }
 const goldCount=b=>b.flat().filter(x=>x.id===GOLD).length;
 function score(board){const wins=[];for(const [line,rows] of unique.entries()){const cells=rows.map((r,c)=>board[c][r]);let best=null;for(let id=0;id<5;id++){let len=0;while(len<5&&[id,WILD,GOLD].includes(cells[len].id))len++;if(len<3)continue;const mult=Math.max(1,...cells.slice(0,len).map(x=>x.id===GOLD?x.mult:1));const amount=Math.round(pay[id][len-3]*mult*100/unique.length)/100;if(!best||amount>best.amount)best={line,cells:rows.slice(0,len).map((r,c)=>[c,r]),amount,mult}}if(best)wins.push(best)}return wins}
 function round(ignite=false,draw=random){let board=Array.from({length:5},(_,c)=>Array.from({length:4},()=>symbol(c,false,ignite,draw))),frames=[],total=0,feature=goldCount(board)>=2;
 function add(arrow=false){const wins=score(board),raw=wins.reduce((s,x)=>s+x.amount,0),amount=Math.min(Math.round(raw*100)/100,Math.round((CAP-total)*100)/100);total=Math.round((total+amount)*100)/100;frames.push({board:board.map(c=>c.map(x=>({...x}))),wins,amount,total,arrow});}
 add();
 for(let i=0;feature&&i<MAX_RESPINS&&total<CAP;i++){const old=board;board=Array.from({length:5},(_,c)=>Array.from({length:4},(_,r)=>r>0&&old[c][r-1].id===GOLD?{...old[c][r-1]}:symbol(c,true,ignite,draw)));const arrow=board[4].some(x=>x.id===ARROW);if(arrow){for(let c=1;c<=3;c++){const locked=board[c].filter(x=>x.id===GOLD);const rest=board[c].filter(x=>x.id!==GOLD);board[c]=[...locked,...rest]}}add(arrow);if(!goldCount(board))break;}
 return {frames,total,feature,capped:total>=CAP,limit:frames.length===MAX_RESPINS+1&&goldCount(board)>0&&total<CAP};
 }
 return {round,score,lines:unique,pay,CAP,MAX_RESPINS,WILD,GOLD,ARROW};
})();
