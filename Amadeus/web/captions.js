// Split both languages into the same number of pieces. Preserve text, including
// punctuation, whitespace, combining marks and emoji sequences.
const graphemes = new Intl.Segmenter('ja', {granularity:'grapheme'});
const chinese = new Intl.Segmenter('zh', {granularity:'word'});
const japanese = new Intl.Segmenter('ja', {granularity:'word'});
const units = text => Array.from(graphemes.segment(text), s => s.segment);
const stops = /[。！？!?…\n]/u;
const pause = /[，、,：:；;\s]/u;
const closer = /[」』”’）)\]】》]/u;

function sentences(text) {
  const parts = [];
  let start = 0;
  for (let i=0; i<text.length; i++) {
    if (!stops.test(text[i])) continue;
    while (stops.test(text[i+1]) || closer.test(text[i+1])) i++;
    parts.push(text.slice(start,i+1));
    start = i+1;
  }
  if (start<text.length) parts.push(text.slice(start));
  return parts;
}

// Keep all remaining pages feasible. Prefer a comma near the desired cut,
// then a word boundary. Never split a grapheme even in a long URL.
function divide(chars, count, limit, words, weights=null) {
  if (count===1) return [chars.join('')];
  const bounds = new Set(Array.from(words.segment(chars.join('')), w => w.index));
  let offset=0, start=0, remaining=weights?.reduce((sum,text)=>sum+text.length,0);
  const pages=[];
  for (let n=count; n>1; n--) {
    const weight=weights?.[count-n].length;
    const target=(chars.length-start)*(weights?weight/remaining:1/n);
    if(weights)remaining-=weight;
    const min = Math.max(1,chars.length-start-limit*(n-1));
    const max = Math.min(limit,Math.ceil(2*target)+1,Math.max(1,chars.length-start-(n-1)));
    let best=Infinity, cut=0, next=offset, at=offset;
    for (let k=1; k<=max && start+k<=chars.length; k++) {
      const before = chars[start+k-1], after = chars[start+k];
      at+=before.length;
      if (k<min) continue;
      const cost = Math.abs(target-k)/target +
        (stops.test(before)?-.65:pause.test(before)?-.59:bounds.has(at)?-.21:0) +
        (words===chinese && /[我你他她不在把和]/u.test(before)?.16:0) +
        (stops.test(after)||pause.test(after)||closer.test(after)?1:0);
      if(cost<best){best=cost;cut=k;next=at;}
    }
    pages.push(chars.slice(start,start+cut).join(''));
    start+=cut;
    offset=next;
  }
  pages.push(chars.slice(start).join(''));
  return pages;
}

export function splitPairs(zh='',ja='',maxZh=26,maxJa=32) {
  let left=sentences(zh), right=sentences(ja);
  // A long Chinese sentence may be spoken as two shorter Japanese ones.
  // Realign on nearby punctuation before fitting each pair into its box.
  if(left.length<right.length && left.length && zh.length>=right.length*2)
    left=divide(units(zh),right.length,zh.length,chinese,right);
  if(right.length<left.length && right.length && ja.length>=left.length*2)
    right=divide(units(ja),left.length,ja.length,japanese,left);
  const aligned=left.length===right.length && left.length>1;
  const result=[];
  for(let i=0; i<(aligned?left.length:1); i++) {
    const source=aligned?left[i]:zh, translation=aligned?right[i]:ja;
    if(source.length<=maxZh && translation.length<=maxJa){
      result.push({zh:source,ja:translation});
      continue;
    }
    const cn=units(source), jp=units(translation);
    const count=Math.max(1,Math.ceil(cn.length/maxZh),Math.ceil(jp.length/maxJa));
    const a=divide(cn,count,maxZh,chinese), b=divide(jp,count,maxJa,japanese);
    for(let j=0;j<count;j++) result.push({zh:a[j],ja:b[j]});
  }
  return result;
}

// Advance at Japanese character boundaries, not at equal time intervals.
// No alignment data are available inside one synthesized audio clip.
export function pageAt(pages, fraction) {
  const weights=pages.map(p=>p.ja.length||p.zh.length||1);
  let left=Math.max(0,fraction)*weights.reduce((a,b)=>a+b,0);
  for(let i=0; i<pages.length; i++){
    if(left<weights[i])return i;
    left-=weights[i];
  }
  return pages.length-1;
}

export function createCaptions(panel,sub,jp) {
  let cue, pages, clock, frame, shown=-1;
  function render(){
    const fraction=clock();
    const index=pageAt(pages,fraction);
    if(index!==shown){
      shown=index;
      const pair=pages[index];
      sub.textContent=pair.zh || (cue.zh?.length<=4 ? cue.zh : '');
      jp.textContent=pair.ja || (cue.ja?.length<=4 ? cue.ja : '');
    }
    if(index<pages.length-1)frame=requestAnimationFrame(render);
  }
  function layout(){
    if(!cue)return;
    cancelAnimationFrame(frame);
    // Read the actual maximum box, including narrow camera preview layouts.
    panel.classList.add('measuring');
    const css=getComputedStyle(panel);
    const width=panel.clientWidth-parseFloat(css.paddingLeft)-parseFloat(css.paddingRight)-4;
    panel.classList.remove('measuring');
    if(width<=0)return;
    const capacity=(el,max)=>Math.max(4,Math.min(max,Math.floor(width/parseFloat(getComputedStyle(el).fontSize))));
    pages=splitPairs(cue.zh,cue.ja,capacity(sub,32),capacity(jp,42));
    shown=-1;
    render();
  }
  if(typeof ResizeObserver!=='undefined'){
    const resize=new ResizeObserver(layout);
    resize.observe(panel.parentElement);
    resize.observe(document.getElementById('stage'));
    resize.observe(document.getElementById('cameraPreview'));
  }
  function show(next) {
    cancelAnimationFrame(frame);
    cue=next;
    pages=null;
    panel.hidden=!cue;
    if(!cue){sub.textContent=jp.textContent='';return;}
    const start=performance.now();
    const duration=cue.seconds||Math.max(1.3,.48+.145*(cue.zh||cue.ja).length);
    clock=()=>((cue.elapsedSeconds?.() ?? (performance.now()-start)/1000)/duration);
    layout();
  }
  function finish(){
    if(!cue||!pages)return;
    cancelAnimationFrame(frame);
    clock=()=>1;
    render();
  }
  return {show,finish};
}
