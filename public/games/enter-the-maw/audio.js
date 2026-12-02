// Original eight-bar arcade score, synthesized locally after the player enables sound.
const ArcadeAudio = (() => {
  let ctx, master, timer, step = 0;
  function tone(midi, length, wave, level, delay = 0, slide = 0) {
    if (!ctx || !timer) return;
    const when = ctx.currentTime + delay, osc = ctx.createOscillator(), amp = ctx.createGain();
    const hz = 440 * 2 ** ((midi - 69) / 12);
    osc.type = wave;
    osc.frequency.setValueAtTime(hz, when);
    if (slide) osc.frequency.exponentialRampToValueAtTime(hz * slide, when + length);
    amp.gain.setValueAtTime(.0001, when);
    amp.gain.exponentialRampToValueAtTime(level, when + .009);
    amp.gain.exponentialRampToValueAtTime(.0001, when + length);
    osc.connect(amp).connect(master); osc.start(when); osc.stop(when + length + .01);
  }
  function beat() {
    if (document.hidden) return;
    const bass = [36,36,39,34,36,43,39,34][Math.floor(step / 8) % 8];
    if (step % 2 === 0) tone(bass, .22, 'triangle', .22);
    if (step % 4 === 0) tone(45, .095, 'sine', .35, 0, .23);
    if (step % 4 === 2) tone(90,.048,'square',.018,0,.45);
    const phrase = [12,null,19,15,null,22,19,null];
    if (phrase[step % 8] !== null) tone(bass + 12 + phrase[step%8], .18,'sine',.12);
    step++;
  }
  async function toggle() {
    if (timer) { clearInterval(timer); timer = null; await ctx.suspend(); return false; }
    ctx ||= new AudioContext();
    if (!master) { master = ctx.createGain(); master.gain.value=.26; master.connect(ctx.destination); }
    await ctx.resume(); timer=setInterval(beat, 150); beat(); return true;
  }
  function effect(kind) {
    if (kind==='charge') [65,72].forEach((n,i)=>tone(n,.2,'triangle',.4,i*.09));
    if (kind==='overload') [48,55,63,72,79,87].forEach((n,i)=>tone(n,.38,'triangle',.5,i*.07));
    if (kind==='stop') tone(68,.06,'triangle',.38,0,.7);
    if (kind==='spin') tone(54,.2,'sine',.35,0,2);
    if (kind==='maw') {tone(36,.65,'sawtooth',.25,0,.25);tone(80,.4,'triangle',.35,.45,1.5);}
    if (kind==='win') [0,4,7,12].forEach((n,i)=>tone(72+n,.27,'triangle',.45,i*.085));
  }
  function cascade(index){
    const key=[48,51,55,58,60,63,67,70,72,79][Math.min(index,9)];
    tone(key,.28,'triangle',.4);tone(key+7,.22,'sine',.35,.09);
  }
  return {toggle,effect,cascade};
})();
