import {icon} from './icons.js';
import {createCaptions,splitPairs} from './captions.js';
import * as audio from './audio.js';
import {mountLab} from './lab/mount.js';
import {createCamera} from './camera.js';
import {connect, isDesktop, notifyProactive, request} from './transport.js';

const $ = selector => document.querySelector(selector);
const id = name => document.getElementById(name);
const elements = name => id(name).elements;
const on = (name, fn) => { id(name).onclick = fn; };
const seconds = () => Date.now()/1000;
const date = (n, full=true) => new Date(n*1000).toLocaleString('zh-CN',{
  ...(full ? {month:'2-digit',day:'2-digit'}:{}),hour:'2-digit',minute:'2-digit',hour12:false
});
function add(parent, tag, cls, text='') {
  const node=document.createElement(tag);
  node.textContent=text;
  node.className=cls;
  parent.append(node);
  return node;
}
let toastTimer;
function toast(message) {
  if (id('editor').open) { $('#edit output').textContent=message; return; }
  id('toast').textContent=message;
  id('toast').hidden=false;
  clearTimeout(toastTimer);
  toastTimer=setTimeout(()=>id('toast').hidden=true,4500);
}
window.addEventListener('unhandledrejection', event=>{
  if (event.reason?.name!=='AbortError') toast(event.reason?.message || '操作未完成，请重试。');
});
async function api(path,method='GET',data,signal) {
  const r=await request('/api/'+path,{method,signal,
    body:data===undefined?undefined:JSON.stringify(data)});
  if (!r.ok) {
    const detail=(await r.json().catch(()=>({}))).detail;
    throw Error(typeof detail==='string'?detail:'请核对输入内容后重试。');
  }
  return r.json();
}
let state, avatar, call, active='chat', lastInput=seconds(), pending=false, partial, speaking=false;
let displayedSession=null;
const currentSession=()=>!!state&&!pageSession&&!switching&&displayedSession===state.session;
let mic=false, starting=false, readAloud=false, pageSession, lastId, editing;
let voiceStart=null, voiceTicket=0;
let liveTurn=0, mutedUntilAccepted=false, autoScroll=true;
let currentCue=null, finalCaption=null, replayButton=null;
let autoThinking=false, autoPlaying=false;
const background=()=>document.hidden||!document.hasFocus();
const appTitle=document.title;
const scroll=id('scroll'), thread=id('thread'), draft=id('draft');
const camera=createCamera({
  brain:()=>state?.brain, canStart:()=>call?.ready && active==='chat' && currentSession(), toast
});
const labContext=()=>avatar?.labContext?.() ?? null;
function messageView(){
  // If a frame fails to capture, never silently upgrade the text fallback.
  const chatOnly=camera.active;
  const frame=camera.snapshot();
  return frame ? {lab:labContext(),camera:frame,provider:state.brain.provider} : {lab:labContext(),chatOnly};
}
function send(op,data={}) {
  if (call?.send({op,...data})) return true;
  toast('本地服务正在重新连接。');
  return false;
}
const countText=value=>Number.isFinite(value)?value.toLocaleString('zh-CN'):'—';
const runKinds={chat:'对话',work:'任务',proactive:'主动开场',invited:'邀请开场',memory:'记忆整理'};
const threadModes={new:'新建会话',continued:'继续会话',resumed:'恢复会话'};
const percent=(used,total)=>Number.isFinite(used)&&total>0?(used*100/total).toFixed(1)+'%':'—';
const outcomes={done:'完成',failed:'失败',interrupted:'已中断',running:'进行中'};
let runClock, runStart=0;
function runProgress(stage,info){
  const codex=state?.brain.base==='codex://local';
  if(!runClock){
    runStart=performance.now();
    const tick=()=>{id('runTime').textContent=((performance.now()-runStart)/1000).toFixed(1)+' 秒';};
    tick();
    runClock=setInterval(tick,200);
  }
  id('runState').hidden=false;
  id('runStage').textContent=stage;
  const meta=[codex?'GPT-6.3 Astra · High':state.brain.model];
  if(info?.access==='full')meta.push('完全访问');
  if(info?.tools)meta.push('工具 '+info.tools+' 次');
  if(info?.usage)meta.push(countText(info.usage.totalTokens)+' tokens');
  if(codex && !info?.tools && !info?.usage)meta.push(threadModes[info?.mode]||(info?.threadId?'独立任务':state.brain.codex_history?'本机 Codex':'临时会话'));
  id('runMeta').textContent=meta.join('  ·  ');
}
function clearProgress(){
  clearInterval(runClock);runClock=null;
  id('runState').hidden=true;
}
on('runStop',()=>cut(true));

function contextLine(parent,context){
  if(!context?.limit)return;
  const label='上下文约 '+percent(context.used,context.limit)+' · '+countText(context.used)+' / '+countText(context.limit);
  add(parent,'small','context-label',label);
  const meter=add(parent,'progress','context-meter');
  meter.max=context.limit;meter.value=context.used;
  meter.setAttribute('aria-label',label);
}
function usageRow(parent,info,archive=false){
  const section=add(parent,'details','usage-row');
  const u=info.usage;
  const summary=add(section,'summary','');
  const heading=archive?date(info.started,true)+' · '+runKinds[info.kind]+' · '+outcomes[info.status]:'Codex';
  add(summary,'span','',heading);
  add(summary,'span','',info.seconds.toFixed(1)+' 秒 · '+(u?countText(u.totalTokens)+' tokens':'用量未返回'));
  add(section,'div','usage-model',info.model+' · '+info.effort+(info.access==='full'?' · 完全访问':'')+' · 工具 '+info.tools+' 次');
  if(u){
    const grid=add(section,'dl','usage-grid');
    for(const [label,key] of [['输入','inputTokens'],['含缓存命中','cachedInputTokens'],['输出','outputTokens'],['含推理','reasoningOutputTokens']]){
      add(grid,'dt','',label);add(grid,'dd','',countText(u[key]));
    }
  }
  if(Number.isFinite(u?.cachedInputTokens) && Number.isFinite(u.inputTokens)){
    add(section,'div','usage-cache','缓存命中 '+percent(u.cachedInputTokens,u.inputTokens)+
      ' · 未缓存输入 '+countText(u.inputTokens-u.cachedInputTokens));
  }
  contextLine(section,info.context);
  if(info.mode)add(section,'div','usage-mode',threadModes[info.mode]+(info.compacted?' · 已压缩上下文':''));
  if(info.threadId){
    add(section,'div','usage-name',info.name||'本机 Codex 线程');
    add(section,'code','usage-id',info.threadId);
    const button=add(section,'button','replay','复制线程 ID');
    button.type='button';
    button.onclick=async()=>{
      try{await navigator.clipboard.writeText(info.threadId);button.textContent='已复制';}
      catch{button.textContent='请选择上方 ID 手动复制';}
    };
  }else add(section,'div','usage-name','无已保存的 Codex 线程');
}
async function showUsage(){
  const dialog=id('usageDialog'), list=id('usageList'), totals=id('usageTotals');
  if(!dialog.open)dialog.showModal();
  totals.replaceChildren();list.textContent='正在读取本机记录…';
  try{
    const data=await api('codex-usage?session='+encodeURIComponent(pageSession||state.session));
    totals.replaceChildren();list.replaceChildren();
    add(totals,'small','',data.requests+' 次请求 · '+data.reported+' 次有用量');
    add(totals,'strong','',countText(data.total)+' tokens');
    add(totals,'small','','输入 '+countText(data.input)+'   /   输出 '+countText(data.output));
    if(Number.isFinite(data.cached)&&data.measured>0){
      add(totals,'div','usage-cache','缓存命中 '+percent(data.cached,data.measured)+' · 未缓存输入 '+countText(data.measured-data.cached));
      add(totals,'small','','已命中 '+countText(data.cached)+' / '+countText(data.measured)+' 个输入 token（有缓存统计）');
    }
    contextLine(totals,data.context);
    if(!data.recent.length)list.textContent='本会话还没有用量记录。旧版本的记录无法补回。';
    for(const item of data.recent)usageRow(list,item,true);
  }catch(error){list.textContent=error.message;}
}
on('usageOpen',showUsage);
on('usageRefresh',showUsage);
on('usageClose',()=>id('usageDialog').close());

function status() {
  const connected=!!call?.ready;
  if(replayButton && audio.replayId()===null){
    replayLabel(replayButton,false);
    replayButton=null;
  }
  document.body.classList.toggle('ready',connected);
  const mode=audio.playing()?'speaking':audio.presenting()?'reading':speaking?'listening':
    pending||audio.busy()?'thinking':mic?'listening':'idle';
  avatar?.setState(mode);
  if(finalCaption&&!audio.busy()&&!audio.presenting()){
    if(id('captions').hidden)caption(finalCaption.zh,finalCaption.ja);
    finalCaption=null;
  }
  id('link').textContent=!connected?'重新连接中':audio.playing()?'正在说话':voiceStart?'语音加载中':
    audio.presenting()?'字幕回复':pending?'正在思考':audio.busy()?audio.progress():starting?'麦克风准备中':mic?'正在聆听':'本地在线';
  id('mic').setAttribute('aria-pressed',String(mic||starting));
  icon(id('mic'),mic?'mic':'micOff');
  id('mic').title=(mic||starting)?'关闭麦克风':'开启连续语音输入';
  icon(id('sound'),readAloud?'sound':'mute');
  id('sound').setAttribute('aria-pressed',String(readAloud));
  id('sound').title=readAloud?'关闭日语语音回复':'启用日语语音回复';
  id('stop').hidden=!(audio.busy()||audio.playing()||pending);
  icon($('#sample b'),audio.sampling()?'stop':'play');
  id('send').disabled=!draft.value.trim()||!connected||!currentSession();
  id('startTopic').hidden=!!pageSession;
  id('resume').hidden=!pageSession;
  id('startTopic').disabled=!connected||!currentSession()||pending||!!draft.value||speaking||starting||audio.busy()||audio.playing()||!!voiceStart;
  if(!audio.busy()&&!audio.presenting())autoPlaying=false;
}
const subtitles=createCaptions(id('captions'),id('sub'),id('jp'));
function caption(zh='',ja='') {
  subtitles.show(zh||ja ? {zh,ja} : null);
}
const ui={state:status,level:v=>avatar?.setMouth(v),error:toast,line:(cue,natural=false)=>{
  currentCue=cue;
  avatar?.setCue(cue,natural);
  if(cue) subtitles.show(cue);
  else if(natural) subtitles.finish();
  else caption();
}};
function cut(sendStop=false) {
  if(sendStop && pending) {mutedUntilAccepted=true; send('stop');}
  finalCaption=null;
  audio.cut();
  currentCue=null;
  avatar?.setCue(null);
  avatar?.setMouth(0);
  pending=false;
  clearProgress();
  autoThinking=autoPlaying=false;
  partial?.remove(); partial=null;
  caption();
  status();
}
async function audition() {
  if(audio.sampling()) {cut();return;}
  cut(true);
  caption($('#intro p').textContent,$('#intro [lang=ja]').textContent);
  const turn=liveTurn;
  await audio.audition(ui);
  if(turn===liveTurn && !pending) caption();
}
on('sample',audition);
on('audition',audition);
on('stop',()=>cut(true));
on('startTopic',()=>{
  if(!currentSession()||!send('invite',{lab:labContext(),target:state.brain.provider}))return;
  mutedUntilAccepted=false;
  id('archive').hidden=true;
  pending=true;
  status();
});
on('expand',()=>{
  const big=document.body.classList.toggle('big');
  icon(id('expand'),big?'shrink':'expand');
  id('expand').title=big?'收起画面':'展开画面';
  id('expand').setAttribute('aria-label',id('expand').title);
});
document.addEventListener('keydown',e=>{
  if(e.key==='Escape'&&!e.repeat&&!document.querySelector('dialog[open]')){
    id('archive').hidden=true;
    if(audio.busy()||audio.playing()||pending) cut(true);
    else if(document.body.classList.contains('big')) id('expand').click();
  }
});
on('sound',async()=>{
  audio.unlock();
  const ticket=++voiceTicket;
  readAloud=!readAloud;
  if(!readAloud){
    voiceStart?.abort();
    voiceStart=null;
    audio.mute();
    status();
    return;
  }
  voiceStart=new AbortController();
  status();
  toast('正在加载 RE:BOOT 日语语音，首次启动需要一点时间。');
  try {
    const ready=await api('voice/start','POST',undefined,voiceStart.signal);
    if(ticket===voiceTicket) toast('日语语音已就绪'+(ready?.voice_device==='cuda'?' · GPU 加速':'')+'，回复时会自动朗读。');
  } catch(e) {
    if(ticket!==voiceTicket)return;
    readAloud=false;
    if(e.name!=='AbortError') toast(e.message);
  } finally {
    if(ticket===voiceTicket){voiceStart=null;status();}
  }
});
function closeMic() {
  starting=mic=speaking=false;
  audio.micStop();
  id('interim').hidden=true;
  status();
}
function discardMic(){
  if(!mic&&!starting)return;
  closeMic();
  send('mic',{on:false,discard:true});
}
on('mic',async()=>{
  if(!currentSession())return toast('回到当前对话后即可使用麦克风。');
  if(mic||starting) {
    closeMic();send('mic',{on:false});return;
  }
  if(!state?.asr) return toast('离线识别模型不可用，请检查设置。');
  if(!navigator.mediaDevices?.getUserMedia) return toast(isDesktop?
    '当前环境无法使用麦克风，请检查 Windows 录音设备。':'当前浏览器不支持麦克风输入。');
  starting=true;
  status();
  audio.unlock();
  if(!send('mic',{on:true,with_view:true,target:state.brain.provider})) closeMic();
});
async function openMic() {
  if(!starting) return;
  try {
    const live=await audio.micStart(buf=>call?.pcm(buf));
    if(live) {
      mic=true;starting=false;status();
      toast('正在聆听。说话时显示临时字幕，停顿约一秒后复核并发送。');
    }
  } catch(e) {
    closeMic();
    send('mic',{on:false});
    const denied=isDesktop?'未获麦克风权限，请检查 Windows 麦克风隐私设置。':'浏览器未获麦克风权限，仍可输入文字。';
    toast(e.name==='NotAllowedError'?denied:'无法开启麦克风，请检查录音设备。');
  }
}
const bottom = (force=false)=>{if(force||autoScroll)scroll.scrollTop=scroll.scrollHeight;};
scroll.onscroll=()=>autoScroll=scroll.scrollHeight-scroll.scrollTop-scroll.clientHeight<80;
function replayLabel(button,active){
  button.classList.toggle('active',active);
  button.title=active?'停止重播':'重播这条日语语音';
  button.setAttribute('aria-label',button.title);
  icon(button,active?'stop':'replay');
  button.append(active?'停止':'重播');
}
function replayMessage(message,button){
  if(audio.replayId()===message.id){cut();return;}
  if(pending||speaking){toast('请先等当前对话结束，或按停止键。');return;}
  if(audio.preparing(message.id)){toast('这条语音正在合成，完成后会自动播放。');return;}
  cut();
  finalCaption=message;
  replayButton=button;
  replayLabel(button,true);
  audio.replay(message.id,signal=>api('playback/'+message.id,'GET',undefined,signal),ui);
}
function speechText(box,zh='',ja=''){
  // Keep each translation under the corresponding spoken text, including
  // during streaming. The whole answer remains selectable in the transcript.
  const pairs=splitPairs(zh,ja,23,28);
  while(box.childElementCount>pairs.length)box.lastElementChild.remove();
  for(const [i,pair] of pairs.entries()){
    let group=box.children[i];
    if(!group){
      group=add(box,'div','speech-pair');
      add(group,'div','msg');
      add(group,'div','lang').lang='ja';
    }
    if(group.firstChild.textContent!==pair.zh)group.firstChild.textContent=pair.zh;
    if(group.lastChild.textContent!==pair.ja)group.lastChild.textContent=pair.ja;
  }
}
function entry(m, parent=thread) {
  const box=add(parent,'article','entry '+m.role+' '+m.origin);
  if(m.id)box.dataset.messageId=m.id;
  if(m.role!=='system'){
    const meta=add(box,'div','meta');
    if(m.role==='assistant')add(meta,'strong','',m.origin==='proactive'?'红莉栖 · 主动联系':
      m.origin==='invited'?'红莉栖 · 新话题':'红莉栖');
    const old=new Date(m.created_at*1000).toDateString()!==new Date().toDateString();
    const stamp=add(meta,'time','',(m.origin==='mic'?'语音 · ':'')+date(m.created_at,old));
    stamp.title=fullTime(m.created_at);
    if(m.role==='assistant'&&m.id&&m.ja){
      const button=add(meta,'button','replay');
      button.type='button';
      replayLabel(button,false);
      button.onclick=()=>replayMessage(m,button);
    }
  }
  if(m.role==='assistant' && (m.ja || !m.id))speechText(add(box,'div','spoken'),m.zh,m.ja);
  else add(box,'div','msg',m.zh);
  if(m.detail){
    const panel=add(box,'details','codex-detail');
    add(panel,'summary','','完整回答 · Codex');
    add(panel,'pre','',m.detail);
    const copy=add(panel,'button','replay','复制正文');
    copy.type='button';
    copy.onclick=async()=>{
      try{await navigator.clipboard.writeText(m.detail);toast('已复制正文');}
      catch{toast('请选中正文后手动复制。');}
    };
    panel.open=true;
  }
  if(m.activity)usageRow(box,m.activity);
  return box;
}
function trimLiveHistory(){
  if(pageSession||!autoScroll||thread.childElementCount<=200)return;
  const rows=thread.querySelectorAll('[data-message-id]');
  if(rows.length<=200)return;
  // Keep older entries on disk and make the new boundary pageable.
  const first=rows[rows.length-100];
  while(thread.firstChild!==first)thread.firstChild.remove();
  lastId=Number(first.dataset.messageId);
  id('older').hidden=false;
}
function forgetHints(){
  thread.querySelectorAll('.info').forEach(n=>n.remove());
}
function hints(d) {
  if(d.removed)forgetHints();
  if(!d.saved.length && (state.brain.configured||d.removed||d.local))return;
  let text=d.saved.length? (d.removed?'已更新记忆':'已记住')+' · '+d.saved.join('，'):
    d.recalled.length?'相关记忆 · '+d.recalled.join('，'):'仅保存在对话记录中';
  const note=add(thread,'button','info'+(d.saved.length?' saved':''),text);
  note.onclick=()=>view('memory');
}
function receive(d) {
  if(d.turn<liveTurn)return;
  liveTurn=d.turn;
  if(d.event==='accepted'||d.event==='done'||d.event==='reminder')trimLiveHistory();
  switch(d.event){
    case 'mic':
      if(d.on) openMic();
      else {closeMic();if(d.detail)toast(d.detail);}
      break;
    case 'asr':
      speaking=d.speech;id('interim').hidden=!d.speech;
      id('interim').textContent=d.partial || '正在聆听…';
      break;
    case 'interrupted':
      mutedUntilAccepted=false;cut();if(d.detail)toast(d.detail);break;
    case 'accepted': {
      if(!currentSession()||d.message.session!==state.session){
        if(!d.local)send('stop');
        break;
      }
      if(d.want_view && d.message.origin==='mic'){
        const context=d.message.session===state.session ? messageView() : {};
        send('view',{turn:d.turn,...context});
      }
      mutedUntilAccepted=false;cut();speaking=false;pending=state.brain.configured&&!d.local;
      if(pending)runProgress(state.brain.base==='codex://local'?'正在连接 Codex':'正在思考');
      pageSession=null;
      id('intro').hidden=true;
      entry(d.message).dataset.turn=d.turn;
      hints(d);
      bottom(true);
      if(active==='memory')loadMemories();
      break;
    }
    case 'thinking':
      mutedUntilAccepted=false;cut();pending=true;
      runProgress('正在准备话题');
      autoThinking=d.origin==='proactive';
      if(autoThinking && (occupied() || (background()&&!state.prefs.background)))send('defer');
      break;
    case 'progress':
      if(pending&&!mutedUntilAccepted)runProgress(d.stage,d.activity);
      break;
    case 'delta':
      if(mutedUntilAccepted)return;
      if(pending)id('runStage').textContent='正在生成回答';
      id('toast').hidden=true;
      if(d.attached)thread.querySelector('.user[data-turn="'+d.turn+'"] time')?.append(' · 已附图');
      if(!partial) partial=entry({role:'assistant',origin:'chat',created_at:seconds(),...d});
      else speechText(partial.querySelector('.spoken'),d.zh,d.ja);
      if(d.cues?.length) audio.enqueue(d.cues,readAloud,ui,{final:false});
      bottom();break;
    case 'done':
      clearProgress();
      pending=autoThinking=false;
      partial?.remove();partial=null;
      if(d.message) {
        const automatic=d.message.origin==='proactive';
        const silent=automatic && (d.background||background()||occupied());
        if(automatic && background() && state.prefs.background){
          document.title='有新消息 · Amadeus';
          notifyProactive();
        }
        if(pageSession || d.message.session!==state.session)break;
        id('intro').hidden=true;
        entry(d.message);
        if(d.message.role==='assistant' && !mutedUntilAccepted && !silent){
          finalCaption=d.message;
          if(d.cues?.length || audio.busy()){
            audio.enqueue(d.cues||[],readAloud,ui,{id:d.message.id});
            autoPlaying=automatic;
          }
        }
        if(d.message.origin==='local') refresh();
        bottom();
      }
      break;
    case 'reminder':
      if(!pageSession) {id('intro').hidden=true;entry(d.message);bottom(true);}
      toast(d.message.zh);refresh();break;
    case 'error':
      if(d.stop_camera||d.stale){
        camera.stop();
        if(d.stale&&d.unsent&&!draft.value){draft.value=d.unsent;draft.oninput();}
        refresh();
      }
      cut();toast(d.detail);add(thread,'div','system',d.detail);bottom(true);break;
  }
  status();
}
let reconnect;
function openCall() {
  call=connect({
    event:receive,
    load:async()=>{
      liveTurn=0;mutedUntilAccepted=false;
      await refresh();
      await transcript();
    },
    ready:status,
    offline:message=>{
      camera.stop();cut();closeMic();
      if(message)toast(message);
      reconnect=setTimeout(openCall,isDesktop?1800:1700);
    },
  });
}
function activity(){
  lastInput=seconds();
  if(autoThinking)send('defer');
}
function visibility(){
  lastInput=seconds();
  if(!background())document.title=appTitle;
  else {
    if(autoThinking&&!state?.prefs.background)send('defer');
    if(autoPlaying)cut();
  }
}
function occupied(){
  return !!(!currentSession()||draft.value||active!=='chat'||id('cameraConsent').open||id('accessDialog').open||!id('archive').hidden||!autoScroll||
    (pending&&!autoThinking)||speaking||starting||audio.busy()||audio.presenting()||voiceStart);
}
document.addEventListener('pointerdown',activity);
document.addEventListener('keydown',activity);
document.addEventListener('wheel',activity,{passive:true});
document.addEventListener('visibilitychange',visibility);
window.addEventListener('blur',visibility);
window.addEventListener('focus',visibility);
window.addEventListener('pagehide',()=>{
  clearTimeout(reconnect);
  voiceStart?.abort();
  audio.micStop();audio.cut();call?.close();
});
window.addEventListener('pageshow',event=>{if(event.persisted)openCall();});
setInterval(()=>{
  if(state && call?.ready) send('tick',{
    idle:seconds()-lastInput,background:background(),session:state.session,lab:labContext(),
    busy:occupied()||(background()&&!state.prefs.background)
  });
},2500);
draft.oninput=()=>{
  activity();
  draft.style.height='auto';
  draft.style.height=draft.scrollHeight+'px';
  status();
};
draft.onkeydown=e=>{
  if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing&&e.keyCode!==229){
    e.preventDefault();id('composer').requestSubmit();
  }
};
id('composer').onsubmit=e=>{
  e.preventDefault();const text=draft.value.trim();
  if(!text||!currentSession())return;
  if(camera.starting)return toast('摄像头正在开启。请等预览出现再发送，或关闭摄像头后发送文字。');
  const work=state.brain.base==='codex://local' && text.startsWith('/work ');
  if(work&&camera.active)return toast('请先关闭摄像头再执行 /work 任务。');
  if(work&&!confirm('允许 Codex 为本次任务执行命令并写入 Tasks 目录？命令可能读取本地文件。只授权你信任的任务。'))return;
  cut(true);
  if(send('say',{text,work,target:state.brain.provider,...messageView()})){draft.value='';draft.oninput();draft.focus();}
};
let transcriptRequest=0,archiveRequest=0,switching=false;
async function transcript(before) {
  const request=++transcriptRequest;
  const session=pageSession||state.session;
  const path='history?'+new URLSearchParams({session,...before&&{before}});
  const messages=await api(path);
  if(request!==transcriptRequest||session!==(pageSession||state.session))return;
  displayedSession=session;
  const pos=scroll.scrollHeight;
  if(!before)thread.replaceChildren();
  const group=document.createDocumentFragment();
  for(const m of messages)entry(m,group);
  thread.prepend(group);
  id('intro').hidden=!!thread.childElementCount;
  id('older').hidden=messages.length<100;
  if(messages.length||!before)lastId=messages[0]?.id;
  id('composer').hidden=!!pageSession;
  renderAccess();
  id('offline').hidden=!!pageSession||state.brain.configured;
  id('new').lastChild.textContent=pageSession?'返回当前对话':'新对话';
  status();
  if(before)scroll.scrollTop+=scroll.scrollHeight-pos;
  else bottom(true);
}
on('older',async()=>{
  id('older').disabled=true;
  try{await transcript(lastId);}finally{id('older').disabled=false;}
});
on('history',async()=>{
  const box=id('archive');
  box.hidden=!box.hidden;
  if(box.hidden)return;
  box.replaceChildren();
  await archivePage(box);
});
async function archivePage(box,more=null,before=null){
  const ticket=++archiveRequest;
  if(more)more.disabled=true;
  let rows;
  try{
    rows=await api('sessions?limit=31'+(before?'&before='+before:''));
  }finally{if(more)more.disabled=false;}
  if(ticket!==archiveRequest||box.hidden)return;
  more?.remove();
  for(const r of rows.slice(0,30)){
    const item=add(box,'button','record',r.title);
    const current=r.session===state.session;
    add(item,'small',current?'current':'',(current?'当前对话 · ':'')+fullTime(r.created_at));
    item.onclick=()=>{
      camera.stop();
      discardMic();
      cut(true);box.hidden=true;
      pageSession=r.session===state.session?null:r.session;
      return transcript();
    };
  }
  if(rows.length>30){
    const button=add(box,'button','more','更早的会话');
    button.onclick=()=>archivePage(box,button,rows[29].last_id);
  }
  if(!box.childElementCount)add(box,'p','hint','还没有对话记录。');
}
async function switchSession(resume){
  if(switching)return;
  switching=true;
  id('new').disabled=id('resume').disabled=id('history').disabled=true;
  try{
    camera.stop();cut(true);id('archive').hidden=true;
    discardMic();
    if(resume){
      apply(await api('session/resume','POST',{session:pageSession,expected_session:state.session}));
    }else if(!pageSession)apply(await api('session','POST'));
    pageSession=null;
    await transcript();
    draft.focus();
  }finally{
    switching=false;
    id('new').disabled=id('resume').disabled=id('history').disabled=false;
    status();
  }
}
on('new',()=>switchSession(false));
on('resume',()=>switchSession(true));
const kinds={fact:'事实',preference:'偏好',goal:'目标',episode:'经历',emotion:'情绪',
  relationship:'关系记忆',self:'红莉栖的自我记忆'};
const origins={rule:'规则提取',model:'模型整理',manual:'手动记录'};
const states={active:'当前记忆',superseded:'已替换',completed:'已完成'};
const originOf=m=>origins[m.origin]||(m.source_id!=null?origins.rule:origins.manual);
const confidence=m=>Number.isFinite(m.confidence)?Math.round(100*m.confidence)+'%':'未评估';
const fullTime=n=>new Date(n*1000).toLocaleString('zh-CN',{hour12:false,dateStyle:'medium',timeStyle:'short'});
for(const [value,label] of Object.entries(kinds))elements('edit').kind.add(new Option(label,value));
function editor(m) {
  editing=m?.id;
  const f=elements('edit');
  id('editTitle').textContent=m?'编辑记忆':'添加记忆';
  f.content.value=m?.content||'';
  f.kind.value=m?.kind||'fact';
  f.kind.disabled=!!m;
  f.importance.value=m?.importance||3;
  const meta=id('memoryMeta');
  meta.hidden=!m;meta.replaceChildren();
  if(m){
    const details=[['来源',originOf(m)+(m.source_id!=null?' · 消息 #'+m.source_id:'')],
      ['状态',states[m.state]||states.active],['置信度',confidence(m)],['强化次数',(m.reinforcements??0)+' 次'],
      ['最近更新',fullTime(m.updated_at)]];
    if(m.follow_at)details.push(['待跟进',fullTime(m.follow_at)]);
    for(const [label,value] of details){
      add(meta,'dt','',label);add(meta,'dd','',value);
    }
  }
  id('source').textContent=m?(m.source_text?'原文「'+m.source_text+'」':''):
    '手动保存的记忆会在后续对话中按需调用。';
  id('remove').hidden=!m;
  $('#edit output').textContent='';
  id('editor').showModal();
  id('editor').scrollTop=0;
}
let scope='active',semantic=false,searchTimer,memoryRequest=0,statusRequest=0;
let memoryStatus,checking=false,consolidating=false,lastRecords='';
const pageSize=50;
let memoryPage=0,previousFilter='';
const scopeButtons=document.querySelectorAll('[data-scope]');
function showMemoryStatus(s){
  const available=!!s?.available;
  id('indexState').textContent=available?'本地语义模型已就绪':s?'本地语义模型不可用':'无法读取检索状态';
  id('indexState').classList.toggle('available',available);
  id('indexed').textContent=s?'已索引 '+s.indexed+' / '+s.total+' 条':'';
  const model=s?.model||'';
  const bits=model.match(/\bQ([2-8])_[0-9A-Z]+\b/i)?.[1];
  id('memoryModel').textContent=(model||'仍可按关键词搜索')+(bits?' · '+bits+' 位量化':'');
  id('analysis').textContent=s?.analysis||'';
  id('waiting').textContent=s?.pending?'待整理 '+s.pending+' 条':'';
  id('consolidate').disabled=!s||consolidating;
  id('semantic').disabled=!available;
  if(!available&&semantic){semantic=false;showSearchMode();}
}
async function syncMemoryStatus(manual=false){
  const ticket=++statusRequest;
  checking=true;
  try{
    const next=manual?await api('memory/consolidate','POST'):await api('memory/status');
    if(ticket!==statusRequest)return false;
    const changed=JSON.stringify(next)!==JSON.stringify(memoryStatus);
    memoryStatus=next;
    if(changed||manual)showMemoryStatus(next);
    return changed;
  }catch(error){
    if(ticket!==statusRequest)return false;
    if(manual)throw error;
    const changed=memoryStatus!==null;
    memoryStatus=null;
    if(changed)showMemoryStatus(null);
    return changed;
  }finally{if(ticket===statusRequest)checking=false;}
}
function showSearchMode(){
  for(const button of scopeButtons)button.setAttribute('aria-pressed',String(button.dataset.scope===scope));
  id('semantic').setAttribute('aria-pressed',String(semantic));
  id('search').placeholder=semantic?'按含义搜索当前记忆':scope==='summaries'?'搜索记忆摘要':scope==='old'?'搜索旧记录':'搜索记忆';
  id('memoryHint').textContent=semantic?'本地按含义查找，结果按相关度排列。':
    scope==='old'?'已替换、已完成的记忆保留在这里，后续对话不会再调用。':
    scope==='summaries'?'本机按类别整理记忆，生成只读摘要。编辑或删除来源后，相关摘要会失效。':'';
  id('memoryHint').hidden=!id('memoryHint').textContent;
}
function memoryRow(box,m){
  if(scope==='summaries'){
    const summary=add(box,'article','record');
    const grouped=m.content.match(/^(.{1,20})　(〔\d{4}-\d{2}-\d{2}〕[\s\S]+)/);
    const meta=add(summary,'small','row');
    if(grouped)add(meta,'b','',grouped[1]);
    add(meta,'time','',fullTime(m.updated_at));
    const body=grouped?grouped[2].replace(/。(?!$)(?=〔\d{4}-\d{2}-\d{2}〕)/g,'。\n'):m.content;
    add(summary,'span','memory-content',body);
    return;
  }
  const row=add(box,'button','record');
  row.dataset.id=m.id;
  const meta=add(row,'small','row');
  add(meta,'b','',(kinds[m.kind]||'记忆')+' · '+(states[m.state]&&m.state!=='active'?states[m.state]:'重要度 '+m.importance+'/5'));
  add(meta,'time','',date(m.updated_at));
  add(row,'span','memory-content',m.content);
  const details=add(row,'small','record-details');
  add(details,'span','',originOf(m));
  if(Number.isFinite(m.confidence))add(details,'span','','置信度 '+confidence(m));
  if(m.reinforcements)add(details,'span','','强化 '+m.reinforcements+' 次');
  if(m.follow_at&&scope==='active')add(details,'span','follow','待跟进 '+date(m.follow_at));
  row.onclick=()=>editor(m);
}
async function loadMemories(refreshStatus=true){
  clearTimeout(searchTimer);
  searchTimer=null;
  const ticket=++memoryRequest;
  const q=id('search').value.trim();
  const box=id('records');
  box.setAttribute('aria-busy','true');
  try{
    if(refreshStatus&&!consolidating)await syncMemoryStatus();
    if(ticket!==memoryRequest)return;
    let items,more=false;
    const filter=JSON.stringify([scope,q,semantic]);
    if(filter!==previousFilter){previousFilter=filter;memoryPage=0;}
    if(scope==='summaries'){
      items=(memoryStatus?.summaries||[]).filter(m=>m.content.toLowerCase().includes(q.toLowerCase()));
    }else if(semantic&&q){
      items=await api('recall?q='+encodeURIComponent(q));
    }else{
      const params=new URLSearchParams({q,archived_only:scope==='old',limit:pageSize+1,offset:memoryPage*pageSize});
      const rows=await api('memories?'+params);
      if(ticket!==memoryRequest)return;
      if(!rows.length&&memoryPage){memoryPage=0;return loadMemories(false);}
      more=rows.length>pageSize;
      items=rows.slice(0,pageSize);
    }
    if(ticket!==memoryRequest)return;
    const signature=JSON.stringify([scope,q,semantic,memoryPage,more,items]);
    if(signature===lastRecords)return;
    lastRecords=signature;
    const start=memoryPage*pageSize;
    id('count').textContent=memoryPage||more?'第 '+(start+1)+'–'+(start+items.length)+' 条':
      items.length+(scope==='summaries'?' 条摘要':scope==='old'?' 条旧记录':'');
    id('paging').hidden=!memoryPage&&!more;
    id('prevPage').disabled=!memoryPage;
    id('nextPage').disabled=!more;
    id('pageNumber').textContent='第 '+(memoryPage+1)+' 页';
    const focused=box.contains(document.activeElement)?document.activeElement.dataset.id:null;
    box.replaceChildren();
    for(const m of items)memoryRow(box,m);
    if(!items.length)add(box,'p','hint',q?'没有匹配的记录。':
      scope==='summaries'?'有两条以上同类记忆时，可以点击“本地整理”生成摘要。':scope==='old'?'还没有旧记录。':'还没有长期记忆。聊聊近况吧，比如“我最近在准备考试，有点紧张。”');
    id('clear').hidden=!!q||!items.length||scope==='summaries';
    if(focused)box.querySelector('[data-id="'+CSS.escape(focused)+'"]')?.focus({preventScroll:true});
  }catch(error){
    if(ticket!==memoryRequest)return;
    lastRecords='';box.replaceChildren();
    id('count').textContent='';id('clear').hidden=id('paging').hidden=true;
    add(box,'p','hint',error.message||'读取记忆失败。');
    add(box,'button','','重新加载').onclick=()=>loadMemories();
  }finally{if(ticket===memoryRequest)box.removeAttribute('aria-busy');}
}
for(const [name,step] of [['prevPage',-1],['nextPage',1]])on(name,async()=>{
  if(id('records').hasAttribute('aria-busy'))return;
  memoryPage+=step;
  await loadMemories(false);
  if(active==='memory')id('records').scrollIntoView({block:'start'});
});
for(const button of scopeButtons)button.onclick=()=>{
  scope=button.dataset.scope;
  if(scope!=='active')semantic=false;
  showSearchMode();loadMemories(false);
};
on('semantic',()=>{
  semantic=!semantic;scope='active';showSearchMode();loadMemories(false);id('search').focus();
});
id('search').oninput=e=>{
  clearTimeout(searchTimer);memoryRequest++;
  id('records').removeAttribute('aria-busy');
  if(!e.isComposing)searchTimer=setTimeout(()=>loadMemories(false),semantic?350:120);
};
id('search').onkeydown=e=>{
  if(e.key==='Enter'&&!e.isComposing)loadMemories(false);
};
on('consolidate',async()=>{
  if(consolidating)return;
  consolidating=true;
  const button=id('consolidate');button.disabled=true;button.textContent='提交中…';
  try{
    await syncMemoryStatus(true);
    toast('已提交本地整理，完成后会自动更新。');
    await loadMemories(false);
  }finally{
    consolidating=false;button.disabled=!memoryStatus;button.textContent='本地整理';
  }
});
// Only poll the visible memory view. Background changes must never replace
// an open editor or start another embedding request while the user is typing.
setInterval(async()=>{
  if(active!=='memory'||document.hidden||id('editor').open||checking||consolidating||
    id('records').hasAttribute('aria-busy')||searchTimer)return;
  const before=memoryRequest;
  const changed=await syncMemoryStatus();
  if(active==='memory'&&!id('editor').open&&before===memoryRequest&&(changed||!id('search').value.trim()))await loadMemories(false);
},4000);
on('addMemory',()=>editor());
on('close',()=>id('editor').close());
id('editor').onclose=()=>{
  editing=null;
  id('edit').reset();
  id('source').textContent='';
  id('memoryMeta').replaceChildren();
  loadMemories();
};
id('edit').onsubmit=async e=>{
  e.preventDefault();const f=e.target.elements;
  const values={content:f.content.value,importance:+f.importance.value};
  if(editing){cut(true);await api('memories/'+editing,'PUT',values);forgetHints();}
  else await api('memories','POST',{...values,kind:f.kind.value});
  if(!editing){scope='active';semantic=false;memoryPage=0;id('search').value='';showSearchMode();}
  id('editor').close();
};
on('remove',async()=>{
  if(!confirm('删除这条记忆？原对话仍保留在记录中。'))return;
  cut(true);await api('memories/'+editing,'DELETE');
  forgetHints();
  id('editor').close();
});
on('clear',async()=>{
  if(!confirm('清空全部长期记忆？此操作无法撤销，原对话和提醒仍会保留。'))return;
  cut(true);await api('memories','DELETE');forgetHints();loadMemories();
});
on('reset',async()=>{
  if(!confirm('永久删除本机所有聊天、记忆、提醒与关系状态？接口配置将保留。'))return;
  cut(true);closeMic();await api('data','DELETE');location.reload();
});
function contactStatus(){
  const p=state.prefs, info=state.initiative;
  const paused=info.paused_until>seconds();
  const hour=new Date().getHours();
  const quiet=p.quiet_from<=p.quiet_to ? hour>=p.quiet_from && hour<p.quiet_to : hour>=p.quiet_from || hour<p.quiet_to;
  const next=info.last+p.cooldown*60;
  const blocked=!p.proactive?'已关闭':paused?'暂停至 '+date(info.paused_until,false):
    quiet?'静默时段':info.today>=p.daily_limit?'今天已达上限':info.waiting?'等待你的回复':
    next>seconds()?date(next,false)+' 后可联系':info.retry_after>seconds()?'开场已跳过，稍后再试':
    !state.brain.configured && (p.topic_mode==='fresh'||!p.use_memory)?'等待接入对话 API':
    p.topic_mode==='memory'&&!p.use_memory?'长期记忆已关闭':
    !state.brain.configured||p.topic_mode==='memory'?'等待合适的记忆':'';
  const label=id('contactState');
  label.textContent=blocked||'空闲时可联系';
  label.className=!blocked?'available':p.proactive?'paused':'';
  id('contactDetail').textContent=p.proactive?
    '今日已联系 '+info.today+' / '+p.daily_limit+' 次'+(info.waiting?' · 未回复不再发起':''):
    '可在对话页点「她来开场」试一次';
  id('snooze').hidden=!p.proactive;
  id('snooze').textContent=paused?'恢复联系':'暂停 1 小时';
}
function contactOptions(){
  const f=elements('behavior');
  f.background.disabled=!f.proactive.checked;
  const mode=f.topic_mode.value;
  id('topicHint').textContent=!state.brain.configured?
    (mode==='fresh'?'需要接入对话 API。':'接入 API 后可自主选题，离线时只能跟进已有记忆。'):
    mode==='fresh'?'让她凭自己的性格与兴趣开场，不向模型提供聊天记录或个人记忆。':
    mode==='memory'?'只选一件适合跟进的事交给模型，关闭长期记忆后暂停。':
    state.prefs.use_memory?'她会结合自身设定和对你的了解，自己决定聊什么。模型会收到筛选后的近期对话、用过的开场和最多 6 条记忆。':
    '她会根据自身设定和近期对话选题。已关闭长期记忆，模型只会收到筛选后的近期对话和开场。';
  const where=isDesktop?'在任务栏闪烁':'在标签页标题提示';
  id('backgroundHint').textContent=f.background.checked && f.proactive.checked?
    '保持在对话页。后台来信只'+where+'，不会自动朗读。':'只在对话页处于前台，且没有输入或播放时发起。';
}
id('behavior').onchange=contactOptions;
on('jumpAlarm',()=>{
  id('alarmHeading').scrollIntoView({block:'start'});
  elements('alarm').title.focus({preventScroll:true});
});
on('snooze',async()=>{
  id('snooze').disabled=true;
  try{
    const paused=state.initiative.paused_until<=seconds();
    apply(await api('proactive/snooze','POST',{paused}));
    toast(paused?'主动联系已暂停一小时。':'已恢复主动联系。');
  }finally{id('snooze').disabled=false;}
});
setInterval(()=>{if(active==='plan'&&state)contactStatus();},15000);
const accessLevels={off:'仅聊天',keyboard:'完全访问 · 仅键盘',voice:'完全访问 · 键盘和语音'};
let accessTarget;
function renderAccess(){
  const grant=state.brain.computer;
  id('accessStrip').hidden=!grant||!!pageSession;
  id('computerSetting').hidden=!grant;
  if(!grant)return;
  const full=grant.mode!=='off';
  id('accessName').textContent=full?accessLevels[grant.mode]:'电脑访问 · 仅聊天';
  id('accessScope').textContent=full?(grant.remember?'已记住授权':'仅本次对话'):'点击更改';
  id('accessStrip').classList.toggle('unlocked',full);
  id('accessSettings').textContent=accessLevels[grant.mode];
}
function accessPreview(){
  const full=elements('accessForm').level.value!=='off';
  id('accessRisk').hidden=!full;
  id('accessApply').textContent=full?'开启完全访问':'使用仅聊天';
}
function openAccess(){
  const grant=state?.brain.computer;
  if(!grant||pageSession||switching)return toast('请先回到当前对话。');
  accessTarget=state.brain.provider;
  elements('accessForm').level.value=grant.mode;
  id('accessRemember').checked=grant.remember;
  accessPreview();
  id('accessDialog').showModal();
}
for(const key of ['accessSettings','accessOpen'])on(key,openAccess);
for(const key of ['accessClose','accessCancel'])on(key,()=>id('accessDialog').close());
id('accessForm').onchange=accessPreview;
id('accessForm').onsubmit=async e=>{
  e.preventDefault();
  if(id('accessApply').disabled)return;
  const mode=elements('accessForm').level.value, full=mode!=='off';
  if(!id('accessDialog').open||accessTarget!==state.brain.provider||(full&&id('accessRisk').hidden)){
    id('accessDialog').close();
    return toast('对话或权限已变化，请重新选择。');
  }
  discardMic();
  cut(true);
  id('accessApply').disabled=true;
  try{
    apply(await api('computer-access','PUT',{mode,confirmed:full,target:accessTarget,
      remember:full&&id('accessRemember').checked}));
    toast('当前对话已切换为「'+accessLevels[mode]+'」。');
  }catch(err){
    toast(err.message);
    await refresh();
  }finally{
    id('accessDialog').close();
    id('accessApply').disabled=false;
  }
};
let voicePoll, voiceSaving=false;
function renderVoice(next){
  clearTimeout(voicePoll);
  if(voiceSaving)return;
  id('voiceMode').value=next.voice_mode||'fast';
  id('voicePreload').checked=!!next.voice_preload;
  const status=next.voice_warming?'预热中':next.voice_preload_error?'预热失败，朗读时重试':
    ({ready:'已就绪',starting:'启动中',off:'按需加载',missing:'未找到环境'})[next.voice];
  id('tts').textContent='RE:BOOT · v5dev · '+status+(next.voice_device?' · '+next.voice_device.toUpperCase():'');
  if(active==='settings'&&next.voice_warming){
    const token=voicePoll=setTimeout(async()=>{
      if(active!=='settings')return;
      const update=await api('state');
      if(token===voicePoll&&active==='settings')renderVoice(update);
    },2000);
  }
}
async function saveVoice(){
  if(voiceSaving)return;
  clearTimeout(voicePoll);
  const mode=id('voiceMode'), preload=id('voicePreload');
  voiceSaving=mode.disabled=preload.disabled=true;
  try{
    apply(await api('voice/mode','PUT',{mode:mode.value,preload:preload.checked}));
  }catch(err){toast(err.message);}
  finally{
    voiceSaving=mode.disabled=preload.disabled=false;
    renderVoice(state);
  }
}
id('voiceMode').onchange=id('voicePreload').onchange=saveVoice;
function apply(next) {
  const switched=state&&state.session!==next.session;
  if(state && (state.brain.provider!==next.brain.provider || switched)){
    camera.stop();
    discardMic();
    cut(true);
  }
  state=next;
  if(switched&&!switching&&!pageSession&&call?.ready){
    status();
    transcript();
    toast('已同步其他窗口切换的对话，发送前请核对。');
  }
  renderAccess();
  id('usageOpen').hidden=state.brain.base!=='codex://local';
  id('configError').hidden=!state.brain.config_error;
  contactStatus();
  id('pending').hidden=!state.reminders.length;
  id('offline').hidden=!!pageSession||state.brain.configured;
  draft.placeholder=state.brain.computer&&state.brain.computer.mode!=='off'?'输入消息或直接安排本机任务…':
    state.brain.base==='codex://local'?'和红莉栖说话，或键入 /work 执行任务':state.brain.configured?'和红莉栖说点什么…':'试试“我喜欢喝红茶”';
  const box=id('reminders');box.replaceChildren();
  for(const r of state.reminders){
    const item=add(box,'div','record');
    add(item,'span','',r.title);
    const line=add(item,'div','row');add(line,'small','',new Date(r.due*1000).toLocaleString('zh-CN',{hour12:false}));
    add(line,'button','danger','取消提醒').onclick=async()=>apply(await api('reminders/'+r.id,'DELETE'));
  }
  if(!state.reminders.length)add(box,'p','hint','暂无待办事项。');
  id('asr').textContent=state.asr?'本地双遍识别 · 已就绪':'未安装';
  id('asr').title=state.asr?'X-ASR 实时转写，SenseVoiceSmall 整句复核。音频仅在本机处理。':'';
  renderVoice(state);
}
async function refresh(){apply(await api('state'));}
async function view(name){
  clearApiTest();
  active=name;
  id('archive').hidden=true;
  // Populate forms before revealing them. A slow fetch must never overwrite
  // the first value a user has already entered.
  if(name!=='chat'){
    camera.stop();
    await refresh();
    if(active!==name)return;
  }
  for(const btn of document.querySelectorAll('[data-page]')){
    const selected=btn.dataset.page===name;
    btn.classList.toggle('active',selected);
    if(selected)btn.setAttribute('aria-current','page');else btn.removeAttribute('aria-current');
    id(btn.dataset.page).hidden=!selected;
  }
  if(name==='chat'){bottom(true);return;}
  if(name==='memory')await loadMemories();
  if(name==='settings'){
    id('settings').scrollTop=0;
    const f=elements('api');
    const codex=state.brain.base==='codex://local';
    f.backend.value=codex?'codex':'http';
    f.codex_history.checked=state.brain.codex_history!==false;
    f.base.value=codex?'':state.brain.base;
    f.model.value=codex?'':state.brain.model;f.key.value='';
    id('keep').hidden=!state.brain.has_key;
    f.keep.checked=state.brain.has_key;
    f.key.oninput=()=>{if(f.key.value)f.keep.checked=false;};
    for(const el of f)el.disabled=state.brain.locked&&el.id!=='testApi';
    f.backend.onchange=()=>{
      const local=f.backend.value==='codex';
      id('httpFields').hidden=local;
      id('codexNote').hidden=!local;
      id('codexHistory').hidden=!local;
      id('apiNote').hidden=local&&!state.brain.locked;
      for(const el of [f.base,f.model,f.key,f.keep])el.disabled=local||state.brain.locked;
      clearApiTest();
    };
    f.backend.onchange();
    if(state.brain.locked)id('apiNote').textContent='已通过启动环境设置，修改环境变量后重启生效。';
    stylePrefs();
    memoryPrefs();
  }
  if(name==='plan'){
    id('plan').scrollTop=0;
    const f=elements('behavior');
    for(const [key,value] of Object.entries(state.prefs)){
      if(!f[key])continue;
      if(typeof value==='boolean')f[key].checked=value;else f[key].value=value;
    }
    contactOptions();
    const soon=new Date(Date.now()+600000);
    elements('alarm').due.value=new Date(soon-soon.getTimezoneOffset()*60000).toISOString().slice(0,16);
  }
}
for(const btn of document.querySelectorAll('[data-page]'))btn.onclick=()=>view(btn.dataset.page);
on('configure',async()=>{
  await view('settings');
  if(active==='settings')id('api').scrollIntoView({block:'nearest'});
});
function connectionDraft(){
  const f=elements('api');
  if(f.backend.value==='codex')return {base:'codex://local',model:'gpt-6.3-astra',key:'',keep_key:false,codex_history:f.codex_history.checked};
  return {base:f.base.value,model:f.model.value,key:f.key.value,keep_key:f.keep.checked};
}
let apiTest;
function clearApiTest(){
  apiTest?.abort();
  apiTest=null;
  id('testApi').disabled=false;
  id('apiResult').hidden=true;
  id('apiResult').textContent='';
}
id('api').oninput=clearApiTest;
on('testApi',async()=>{
  if(apiTest||!id('api').reportValidity())return;
  const controller=apiTest=new AbortController();
  const result=id('apiResult');
  id('testApi').disabled=true;
  result.hidden=false;
  result.classList.remove('danger');
  result.textContent='正在查询模型列表…';
  try{
    const reply=await api('connection/test','POST',connectionDraft(),controller.signal);
    if(!controller.signal.aborted)result.textContent=reply.message;
  }catch(error){
    if(controller.signal.aborted)return;
    result.classList.add('danger');
    result.textContent=error.message||'连接测试未完成，请重试。';
  }finally{
    if(apiTest===controller){
      apiTest=null;
      id('testApi').disabled=false;
    }
  }
});
id('api').onsubmit=async e=>{
  e.preventDefault();clearApiTest();cut(true);
  const wasActive=state.prefs.proactive;
  apply(await api('connection','PUT',connectionDraft()));
  e.target.elements.key.value='';
  toast(wasActive&&!state.prefs.proactive?'已保存新接口。请在「提醒」重新开启主动联系。':'已保存，发送下一条消息时生效。');
  await view('chat');
};
on('detach',async()=>{
  if(!confirm('移除服务地址、模型名称和本机保存的密钥？'))return;
  clearApiTest();cut(true);apply(await api('connection','PUT',{base:'',model:'',key:''}));
  if(active==='settings')await view('settings');
});
id('alarm').onsubmit=async e=>{
  e.preventDefault();const f=e.target.elements;
  apply(await api('reminders','POST',{title:f.title.value,due:+new Date(f.due.value)/1000}));
  f.title.value='';toast('提醒已添加。');
};
id('behavior').onsubmit=async e=>{
  e.preventDefault();const f=e.target.elements;
  const prefs={...state.prefs,expected_version:state.prefs_version,proactive:f.proactive.checked,topic_mode:f.topic_mode.value,
    background:f.proactive.checked&&f.background.checked};
  for(const key of ['idle','cooldown','quiet_from','quiet_to','daily_limit'])prefs[key]=+f[key].value;
  apply(await api('preferences','PUT',prefs));toast('互动设置已保存。');
  f.background.checked=state.prefs.background;
  contactOptions();
};
const styleChoices={
  reply_length:['回复长度',{auto:'自然',short:'简短',detailed:'详细'}],
  banter:['调侃程度',{auto:'自然',less:'克制',more:'多一点'}],
  questions:['追问频率',{auto:'自然',less:'少追问'}],
};
for(const [key,[label,options]] of Object.entries(styleChoices)){
  const row=add(id('style'),'div','row');
  add(row,'span','',label).id=key+'Label';
  const group=add(row,'div','options');
  group.setAttribute('role','radiogroup');
  group.setAttribute('aria-labelledby',key+'Label');
  for(const [value,text] of Object.entries(options)){
    const input=add(add(group,'label','',text),'input','');
    input.type='radio';input.name=key;input.value=value;
    input.onchange=()=>saveStyle({[key]:value});
  }
}
function stylePrefs(message=''){
  for(const input of id('style').querySelectorAll('input')){
    input.checked=state.prefs[input.name]===input.value;
    input.disabled=savingPrefs;
  }
  id('resetStyle').disabled=savingPrefs||Object.keys(styleChoices).every(k=>state.prefs[k]==='auto');
  id('styleStatus').textContent=message||'下次回复时生效。临时要求和当下心情优先。';
  id('styleStatus').classList.toggle('saved',message.includes('已保存'));
}
async function saveStyle(changes){
  const prefs={...state.prefs,...changes,expected_version:state.prefs_version};
  savingPrefs=true;
  memoryPrefs();
  id('resetStyle').disabled=true;
  for(const input of id('style').querySelectorAll('input'))input.disabled=true;
  let result='未保存，请重新打开设置后重试。';
  try{
    apply(await api('preferences','PUT',prefs));
    result='已保存，下次回复时生效。临时要求和当下心情优先。';
  }finally{
    savingPrefs=false;stylePrefs(result);memoryPrefs();
  }
}
on('resetStyle',()=>saveStyle({reply_length:'auto',banter:'auto',questions:'auto'}));
const memoryKeys=['use_memory','auto_memory','reflect','continuity'];
let savingPrefs=false;
function memoryPrefs(){
  const {use_memory,auto_memory,reflect}=state.prefs;
  const enabled=use_memory&&auto_memory&&state.brain.configured;
  id('use_memory').checked=use_memory;
  id('auto_memory').checked=auto_memory;
  id('reflect').checked=!!(reflect&&enabled);
  id('continuity').checked=state.prefs.continuity;
  id('continuity').disabled=savingPrefs||!use_memory||!state.brain.configured;
  id('use_memory').disabled=savingPrefs;
  id('auto_memory').disabled=savingPrefs||!use_memory;
  id('reflect').disabled=savingPrefs||!enabled;
  id('reflectHelp').hidden=enabled;
  id('reflectHelp').textContent=!use_memory||!auto_memory?'先开启长期记忆和自动提取，再启用 API 整理。':
    '先在上方连接对话模型，再启用 API 整理。';
}
for(const key of memoryKeys)id(key).onchange=async e=>{
  const prefs={...state.prefs,expected_version:state.prefs_version,[key]:e.target.checked};
  if(!prefs.use_memory||!prefs.auto_memory||!state.brain.configured)prefs.reflect=false;
  savingPrefs=true;
  stylePrefs();
  for(const name of memoryKeys)id(name).disabled=true;
  try{
    if(key!=='reflect')cut(true);
    apply(await api('preferences','PUT',prefs));
  }finally{savingPrefs=false;memoryPrefs();stylePrefs();}
};
id('showJa').checked=localStorage.getItem('ja')!=='off';
id('showJa').onchange=()=>{
  document.body.classList.toggle('noja',!id('showJa').checked);
  localStorage.setItem('ja',id('showJa').checked?'on':'off');
};
id('showJa').onchange();
async function previewFaces() {
  const busy=()=>pending||mic||starting||speaking||voiceStart||audio.busy()||audio.presenting();
  if (busy()) return toast('请在对话或朗读结束后试演。');
  const turn=liveTurn;
  try {
    const cues=await api('expression-preview');
    if (busy() || turn!==liveTurn) return;
    const demoUI={...ui,line(cue,natural) {
      ui.line(cue,natural);
      if (!cue) caption();
    }};
    audio.enqueue(cues,false,demoUI);
  } catch (error) { toast(error.message); }
}
mountLab(id('avatar'),false,previewFaces).then(a=>{
  avatar=a;avatar.setCue(currentCue);id('loading').hidden=true;status();
}).catch(e=>id('loading').textContent=e.message);
audio.prepare().catch(e=>toast(e.message));
openCall();
