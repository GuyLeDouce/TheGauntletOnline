(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MawEngine = api;
})(globalThis, function () {
  'use strict';
  const WILD = 5, SCATTER = 6;
  const WEIGHTS = Object.freeze([25, 23, 19, 15, 10, 5, 3]);
  const pool = WEIGHTS.flatMap((count, symbol) => Array(count).fill(symbol));
  const LINES = [[1,1,1,1,1], [0,0,0,0,0], [2,2,2,2,2], [0,1,2,1,0], [2,1,0,1,2]];
  const PAYTABLE = [[1.5,5.25,18.5], [2,6.75,24], [3.5,9.5,37.5], [4.75,16.5,59], [9.25,31,114]];
  for (const table of [LINES, PAYTABLE]) {
    table.forEach(Object.freeze);
    Object.freeze(table);
  }
  // Rejection sampling gives each integer an equal number of 32-bit representations.
  const buffer = new Uint32Array(512);
  let cursor = buffer.length;
  function randomInt(limit) {
    const ceiling = 4294967296 - (4294967296 % limit);
    let value;
    do {
      if (cursor === buffer.length) {
        globalThis.crypto.getRandomValues(buffer);
        cursor = 0;
      }
      value = buffer[cursor++];
    } while (value >= ceiling);
    return value % limit;
  }
  function lineAward(symbols) {
    let best = null;
    for (let symbol = 0; symbol < PAYTABLE.length; symbol++) {
      let length = 0;
      while (length < 5 && (symbols[length] === symbol || symbols[length] === WILD)) length++;
      if (length < 3) continue;
      const units = PAYTABLE[symbol][length - 3];
      if (!best || units > best.units) best = {symbol, length, units};
    }
    return best;
  }
  function evaluate(grid, bet, factor = 1) {
    const wins = [];
    LINES.forEach((rows, line) => {
      const result = lineAward(rows.map((row, reel) => grid[reel][row]));
      if (!result) return;
      const {symbol, length, units} = result;
      const cells = rows.slice(0, length).map((row, reel) => [reel, row]);
      wins.push({line, symbol, length, cells, amount: units * (bet / LINES.length) * factor});
    });
    return wins;
  }
  const ORIGINAL_LADDER = Object.freeze([1,1.5,2,5,10,20,50,100,200,500]);
  const LADDER = Object.freeze([...ORIGINAL_LADDER,750,1000]);
  const MAX_WIN = 4444;
  function cascades(start,bet,factor,draw=randomInt,startWave=0,budget=MAX_WIN*bet,ladder=LADDER) {
    const waves=[];
    let board=start;
    let award=0;
    while(award<budget){
      const multiplier=ladder[Math.min(startWave+waves.length,ladder.length-1)];
      const wins=evaluate(board,bet,factor*multiplier);
      if(!wins.length)break;
      // A crossing cell pays on each eligible line and is removed exactly once.
      const removed=board.map(()=>new Set());
      let amount=0;
      for(const win of wins){
        for(const [col,row] of win.cells)removed[col].add(row);
        win.amount=Math.min(win.amount,budget-award-amount);
        amount+=win.amount;
      }
      const origins=[];
      const next=board.map((column,col)=>{
        const kept=[0,1,2].filter(row=>!removed[col].has(row));
        const fresh=Array.from({length:3-kept.length},()=>pool[draw(100)]);
        origins.push([...fresh.map(()=>null),...kept]);
        return [...fresh,...kept.map(row=>column[row])];
      });
      waves.push({board,wins,next,origins,multiplier,amount});
      award+=amount;
      board=next;
    }
    return {waves,finalGrid:board,award};
  }
  // One persistent three-cell capacitor per total-bet setting.
  const OVERLOAD = Object.freeze([[2,600],[3,250],[5,100],[10,40],[25,9],[100,1]].map(Object.freeze));
  function overloadFactor(draw = randomInt) {
    let roll = draw(1000);
    for (const [factor,weight] of OVERLOAD) {
      if (roll < weight) return factor;
      roll -= weight;
    }
    throw new RangeError('Invalid overload draw');
  }
  function spin(bet, free = false, draw = randomInt, charge = 0, startWave = 0, alreadyPaid = 0, extendedLadder = true) {
    if (!Number.isSafeInteger(bet) || bet <= 0 || bet % LINES.length) {
      throw new RangeError('The total bet must be a positive multiple of five.');
    }
    const initialGrid = Array.from({length: 5}, () => Array.from({length: 3}, () => pool[draw(100)]));
    const grid = initialGrid.map(column => column.slice());
    const scatterCount = initialGrid.flat().filter(id => id === SCATTER).length;
    const freeAward = scatterCount >= 3 ? (free ? 2 : 3) : 0;
    let mawReel = null, factor = 1;
    if (free) {
      mawReel = draw(5);
      grid[mawReel].fill(WILD);
      const roll = draw(100);
      factor = roll < 70 ? 2 : roll < 95 ? 3 : 5;
    }
    if (![0,1,2].includes(charge)) throw new RangeError('Invalid stored charge');
    const charged = !free && scatterCount > 0 && initialGrid.some(column => column.includes(WILD));
    const overload = charged && charge === 2 ? overloadFactor(draw) : 0;
    const nextCharge = charged ? (charge+1)%3 : charge;
    const waveOffset=free?startWave:0;
    const remaining=extendedLadder?Math.max(0,bet*MAX_WIN-alreadyPaid):Infinity;
    const chain=cascades(grid,bet,factor,draw,waveOffset,remaining-bet*overload,extendedLadder?LADDER:ORIGINAL_LADDER);
    const totalWin=chain.award+bet*overload;
    const maxWinHit=totalWin>=remaining;
    const wins=chain.waves.flatMap(w=>w.wins);
    return {waveOffset,initialGrid, grid, wins, charged, nextCharge, overload, waves:chain.waves, finalGrid:chain.finalGrid, totalWin,maxWinHit,roundPayout:alreadyPaid+totalWin,
      factor, mawReel, freeAward:maxWinHit?0:freeAward, scatterCount};
  }
  return Object.freeze({WILD, SCATTER, WEIGHTS, LINES, PAYTABLE, ORIGINAL_LADDER, LADDER, MAX_WIN, cascades, OVERLOAD, overloadFactor, spin, lineAward, evaluate});
});
