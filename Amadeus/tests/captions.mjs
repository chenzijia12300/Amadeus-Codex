import test from 'node:test';
import assert from 'node:assert/strict';
import {splitPairs, pageAt, createCaptions} from '../web/captions.js';

test('keep matched sentence boundaries, including closing punctuation',()=>{
  assert.deepEqual(splitPairs('先看这里！再点一下。','ここを見て！押してね。'),[
    {zh:'先看这里！',ja:'ここを見て！'},{zh:'再点一下。',ja:'押してね。'},
  ]);
  const pairs=splitPairs('先打开页面，再发截图。','開いてね。画像を送って。');
  assert.deepEqual(pairs.map(p=>p.zh),['先打开页面，','再发截图。']);
});

test('narrow captions preserve both texts, graphemes and even unbroken URLs',()=>{
  const segmenter=new Intl.Segmenter('ja',{granularity:'grapheme'});
  for(const zh of ['','这次我来试试，打开页面后告诉我结果。','👩🏻‍💻'.repeat(14),'https://localhost:11568/login']){
    for(const ja of ['','次はどうしましょう。まず画面を確認してください。','あ'.repeat(83)]){
      const pages=splitPairs(zh,ja,6,8);
      for(const [lang,text,max] of [['zh',zh,6],['ja',ja,8]]){
        const parts=pages.map(p=>p[lang]);
        assert.equal(parts.join(''),text);
        const units=t=>Array.from(segmenter.segment(t),s=>s.segment);
        assert.deepEqual(parts.flatMap(units),units(text));
        assert.ok(parts.every(t=>units(t).length<=max));
      }
    }
  }
});

test('advance by spoken duration, keep last page after playback and clear on cut',t=>{
  const pages=[{zh:'你好。',ja:'はい。'},{zh:'一起看吧。',ja:'見てみましょう。'}];
  assert.equal(pageAt(pages,.2),0);
  assert.equal(pageAt(pages,.3),1);
  assert.equal(pageAt(pages,1.1),1);
  let tick,elapsed=0;
  const win={getComputedStyle:()=>({paddingLeft:'8px',paddingRight:'8px',fontSize:'16px'}),
    requestAnimationFrame:f=>{tick=f;return 1;},cancelAnimationFrame:()=>{tick=null;}};
  Object.assign(globalThis,win);
  t.after(()=>{for(const k in win)delete globalThis[k];});
  const panel={clientWidth:300,classList:{add(){},remove(){}}},sub={},jp={};
  const api=createCaptions(panel,sub,jp);
  api.show({zh:'你好。一起看吧。',ja:'はい。見てみましょう。',seconds:10,elapsedSeconds:()=>elapsed});
  assert.equal(sub.textContent,'你好。');
  elapsed=3;
  tick();
  assert.equal(sub.textContent,'一起看吧。');
  api.finish();
  assert.equal(jp.textContent,'見てみましょう。');
  assert.equal(tick,null);
  api.show(null);
  assert.ok(panel.hidden);
  assert.equal(sub.textContent,'');
});
