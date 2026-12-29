import {request} from './transport.js';

// The Web Audio clock also drives the captions and pose.
let ctx, analyser, current, animation, turn, token = 0, recordCtx, stream, node, micGen = 0;
const wave = document.querySelector('#wave');
const painter = wave.getContext('2d');
let envelope, demo;
export const busy = () => !!turn;
export const playing = () => !!current?.append;
export const presenting = () => !!current;
export const sampling = () => !!current?.sample;
export const replayId = () => turn?.replay ? turn.id : null;
export const preparing = id => turn?.id === id && turn.voiced && !current;
export const progress = () => !turn?.cues.length ? '正在准备语音' :
  '正在合成 '+turn.decoded+'/'+turn.cues.length;
export function unlock() {
  if (!ctx) {
    ctx = new AudioContext();
    analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    analyser.connect(ctx.destination);
  }
  if (ctx.state === 'suspended') ctx.resume();
}
function paint(ratio) {
  if (!envelope) return;
  const {width, height} = wave;
  painter.clearRect(0, 0, width, height);
  envelope.forEach((v,i) => {
    painter.fillStyle = i < ratio * envelope.length ? '#ff838b' : '#ccc1cb';
    const h = Math.max(4, v * height);
    painter.fillRect(i * 9, (height - h) / 2, 4, h);
  });
}
export async function prepare() {
  const file = await fetch('/assets/sample.wav');
  if (!file.ok) throw Error('项目中的试听文件不可用');
  demo = await new OfflineAudioContext(1,1,32000).decodeAudioData(await file.arrayBuffer());
  const pcm = demo.getChannelData(0), length = Math.floor(pcm.length / 67);
  envelope = Array.from({length:67}, (_,i) => {
    let sum = 0;
    for (const x of pcm.subarray(length*i,length*(i+1))) sum += x*x;
    return Math.sqrt(sum/length);
  });
  const peak = Math.max(.001, ...envelope);
  envelope = envelope.map(x => Math.sqrt(x/peak) * .92);
  paint(0);
  document.querySelector('#sample time').textContent = '0:' + String(Math.round(demo.duration)).padStart(2,'0');
}
// Schedule each newly available buffer against a common audio clock. The next
// segment can start on the very next sample without waiting for an end event.
function play(buffer, sample, ui, batch=null, offsets=null, index=0) {
  const live = new Set(), timeline = [];
  const bytes = new Float32Array(analyser.fftSize);
  let until = 0, cursor = -1, resolve;
  const complete = new Promise(done=>{resolve=done;});
  function ended(natural=true) {
    if (current?.ended !== ended) return;
    current = null;
    cancelAnimationFrame(animation);
    for (const src of live) {
      src.stop();
      src.disconnect();
    }
    live.clear();
    if (sample) paint(0);
    ui.level(0);
    if (batch) ui.line(null,natural);
    ui.state();
    resolve();
  }
  function append(part, i, joined=null) {
    const src = ctx.createBufferSource();
    src.buffer = part;
    src.connect(analyser);
    const rate = part.sampleRate;
    const from = i && !joined ? boundary(part.getChannelData(0),false,rate)/rate : 0;
    const trim = batch && !joined && (i+1<batch.cues.length || !batch.final);
    const tail = trim ? boundary(part.getChannelData(0),true,rate)/rate : 0;
    const duration = part.duration - from - tail;
    const start = Math.max(ctx.currentTime,until);
    src.onended = () => {
      if (!live.delete(src)) return;
      src.disconnect();
      if (!live.size) ended();
    };
    try { src.start(start,from,duration); }
    catch (e) { src.disconnect(); throw e; }
    live.add(src);
    until = start + duration;
    const markers = joined || [0];
    markers.forEach((at,n)=>timeline.push({i:i+n, start:start+at,
      seconds:(markers[n+1] ?? duration)-at}));
  }
  function frame() {
    if (current?.ended !== ended) return;
    while (cursor+1 < timeline.length && ctx.currentTime >= timeline[cursor+1].start) cursor++;
    const line = timeline[cursor];
    if (batch && line && line.i !== batch.index) {
      batch.index = line.i;
      ui.line({...batch.cues[line.i],seconds:line.seconds,more:!batch.final||line.i+1<batch.cues.length,
               elapsedSeconds:()=>Math.max(0,ctx.currentTime-line.start)});
    }
    analyser.getFloatTimeDomainData(bytes);
    let sum = 0;
    for (const v of bytes) sum += v*v;
    ui.level(Math.min(1, Math.sqrt(sum / bytes.length) * 8));
    if (sample) paint((ctx.currentTime-timeline[0].start) / buffer.duration);
    animation = requestAnimationFrame(frame);
  }
  append(buffer,index,offsets);
  current = {append, sample, ended};
  frame();
  ui.state();
  return complete;
}

function readCaption(cue, ui) {
  return new Promise(resolve => {
    const ended = (natural=true) => {
      clearTimeout(timer);
      if (current?.ended === ended) {
        current = null;
        ui.line(null,natural);
        ui.state();
      }
      resolve();
    };
    const duration = Math.min(18000, Math.max(1300, 480 + 145 * (cue.zh || cue.ja).length));
    const timer = setTimeout(ended, duration);
    current = {ended};
    ui.level(0);
    ui.line({...cue,seconds:duration/1000});
    ui.state();
  });
}

export function cut() {
  token++;
  turn?.controller.abort();
  turn = null;
  current?.ended(false);
}

export function mute() {
  if (!turn?.voiced) return;
  const batch = turn;
  if (batch.replay) return cut();
  batch.controller.abort();
  batch.voiced = false;
  batch.parts = [];
  batch.ready = [];
  current?.ended(false);
  advance(batch);
}
export async function audition(ui) {
  unlock();
  cut();
  const id = token;
  if (!demo) await prepare();
  if (id === token) return play(demo, true, ui);
}

async function synthesize(cue, signal) {
  const r = await request('/api/voice', {
    method:'POST',
    signal, body:JSON.stringify({text:cue.ja, style:cue.style}),
  });
  if (!r.ok) throw Error((await r.json()).detail || '本句语音不可用');
  return ctx.decodeAudioData(await r.arrayBuffer());
}

// Decoding resamples the worker's mono WAVs to a common rate. Only shorten
// excess digital silence at internal joins. Preserve breaths and punctuation.
function boundary(pcm, fromEnd, rate) {
  const keep = Math.round(rate*.075);
  const limit = Math.min(Math.floor(pcm.length/3), Math.round(rate*.75));
  let i = 0;
  while (i < limit && Math.abs(pcm[fromEnd ? pcm.length-1-i : i]) < .00025) i++;
  return Math.max(0, i-keep);
}

export function joinSpeech(parts) {
  if (parts.length===1) return {buffer:parts[0], offsets:[0]};
  const rate = parts[0].sampleRate;
  const spans = parts.map((part,i) => {
    const pcm = part.getChannelData(0);
    const from = i ? boundary(pcm,false,rate) : 0;
    const end = i===parts.length-1 ? pcm.length : pcm.length-boundary(pcm,true,rate);
    return pcm.subarray(from,end);
  });
  const buffer = ctx.createBuffer(1,spans.reduce((size,s)=>size+s.length,0),rate);
  const output = buffer.getChannelData(0), offsets = [];
  let at = 0;
  for (const span of spans) {
    offsets.push(at/rate);
    output.set(span,at);
    at += span.length;
  }
  return {buffer, offsets};
}

// Keep recent decoded replies in this window only. The persistent transcript
// holds the per-line plan so an evicted or older reply can be spoken again.
const saved = new Map();
let savedBytes = 0;
function remember(id, track) {
  if (!id) return;
  const bytes = track.buffer.length * track.buffer.numberOfChannels * 4;
  if (bytes > 32*1024*1024) return;
  if (saved.has(id)) {
    savedBytes -= saved.get(id).bytes;
    saved.delete(id);
  }
  saved.set(id,{...track,bytes});
  savedBytes += bytes;
  while (saved.size>12 || savedBytes>32*1024*1024) {
    const oldest = saved.keys().next().value;
    savedBytes -= saved.get(oldest).bytes;
    saved.delete(oldest);
  }
}

function newTurn(ui, voiced, replay=false, id=null) {
  return {ui, voiced, replay, id, controller:new AbortController(), index:-1, final:false,
          ready:[], parts:[], scheduled:0, cues:[], decoded:0};
}

// The server already groups sentences. Split a long clause only at a natural
// pause. Never cut a word, number or quotation just to meet a character limit.
function speechParts(cue) {
  const {zh,ja} = cue;
  if (ja.length<=40 || !zh || /[「『“（]/u.test(ja)) return [cue];
  const pauses = [...zh.matchAll(/[、，；。！？]/gu)].map(m=>m.index+1).filter(i=>i<zh.length-1);
  // Only split at corresponding pauses in both languages. The display
  // paginator may use tighter word boundaries; never read those as separate clips.
  for (const mark of ja.matchAll(/[、，；]/gu)) {
    const j = mark.index+1;
    if (j<12 || j>36 || ja.length-j<12) continue;
    const error = i=>Math.abs(i/zh.length-j/ja.length);
    const i = pauses.sort((a,b)=>error(a)-error(b))[0];
    if (i && error(i)<.16) {
      return [{...cue,zh:zh.slice(0,i),ja:ja.slice(0,j)},
              {...cue,zh:zh.slice(i),ja:ja.slice(j)}];
    }
  }
  return [cue];
}

function stage(batch, cues) {
  const {signal} = batch.controller;
  for (const original of cues) {
    if (!original.ja) continue;
    for (const cue of batch.voiced ? speechParts(original) : [original]) {
      const index = batch.cues.push(cue)-1;
      if (!batch.voiced) continue;
      // Keep at most one request waiting behind the GPU's current sentence.
      const previous = batch.ready.at(-2);
      batch.ready.push((async()=>{
        if (previous) await previous;
        if (signal.aborted || batch.failed) return;
        try {
          const part = await synthesize(cue,signal);
          if (signal.aborted) return;
          batch.parts[index] = part;
          batch.decoded++;
        } catch (error) {
          if (signal.aborted) return;
          batch.failed = error;
        }
        advance(batch);
      })());
    }
  }
}

function finish(batch) {
  if (turn !== batch) return;
  turn = null;
  batch.ui.state();
}

// Drain the contiguous decoded prefix immediately, even while the model is
// generating later lines. A late final message seals the cache, not playback.
function advance(batch) {
  if (turn !== batch) return;
  const {ui} = batch;
  if (batch.voiced) {
    while (!batch.failed && batch.parts[batch.scheduled]) {
      const i = batch.scheduled, part = batch.parts[i];
      try {
        if (current) current.append(part,i);
        else play(part,false,ui,batch,null,i).then(()=>advance(batch));
        batch.scheduled++;
      } catch (e) {
        batch.failed = e;
      }
    }
    if (current) return;
    if (batch.failed) {
      batch.controller.abort();
      batch.voiced = false;
      ui.error(batch.failed.message || '本句语音不可用，余下内容仅显示字幕。');
      if (batch.replay) return finish(batch);
      batch.index = batch.scheduled-1;
    } else {
      if (!batch.final || batch.scheduled < batch.cues.length) return;
      if (batch.id && batch.parts.length) remember(batch.id,{...joinSpeech(batch.parts), cues:batch.cues});
      return finish(batch);
    }
  }
  if (current || !batch.final) return;
  if (batch.index+1 < batch.cues.length) {
    readCaption(batch.cues[++batch.index],ui).then(()=>advance(batch));
  } else finish(batch);
}

export function enqueue(cues, voiced, ui, {final=true,id=null}={}) {
  if (turn?.final) cut();
  const batch = turn ??= newTurn(ui,voiced);
  stage(batch,cues);
  if (final) {
    batch.id = id;
    batch.final = true;
  }
  advance(batch);
  ui.state();
}

export async function replay(id, load, ui) {
  unlock();
  cut();
  const batch = turn = newTurn(ui,true,true,id);
  ui.state();
  try {
    const cached = saved.get(id);
    if (cached) {
      batch.cues = cached.cues;
      batch.final = true;
      play(cached.buffer,false,ui,batch,cached.offsets).then(()=>finish(batch));
      return;
    }
    const cues = await load(batch.controller.signal);
    if (turn !== batch) return;
    if (!cues.length) throw Error('这条回复没有可播放的日语。');
    stage(batch,cues);
    batch.final = true;
    advance(batch);
  } catch (error) {
    if (turn !== batch) return;
    turn = null;
    ui.error(error.message || '读取语音失败。');
    ui.state();
  }
}

export async function micStart(send) {
  const id = ++micGen;
  const input = await navigator.mediaDevices.getUserMedia({audio:{
    channelCount:1, echoCancellation:true, noiseSuppression:true, autoGainControl:true
  }, video:false});
  if (id !== micGen) {
    input.getTracks().forEach(t=>t.stop());
    return false;
  }
  stream = input;
  recordCtx = new AudioContext({sampleRate:16000});
  await recordCtx.audioWorklet.addModule('/web/pcm.js');
  if (id !== micGen) return false;
  await recordCtx.resume();
  if (id !== micGen) return false;
  node = new AudioWorkletNode(recordCtx, 'recorder');
  node.port.onmessage = e => { if (micGen === id) send(e.data); };
  recordCtx.createMediaStreamSource(input).connect(node);
  node.connect(recordCtx.destination);
  return true;
}
export function micStop() {
  micGen++;
  stream?.getTracks().forEach(t => t.stop());
  node?.disconnect();
  recordCtx?.close();
  stream = recordCtx = node = null;
}
