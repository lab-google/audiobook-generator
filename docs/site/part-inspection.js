"use strict";
// Read a local producer ledger. No network, upload, persistence or credential.
(function(root){
 const stageColumns=[
  ["generate_subtitle","字幕檔"],["merge_video","合併影片"],["validate_video","影片檢查"],
  ["generate_metadata_cover","資料與封面"],["archive_hf","成品備份"],
  ["upload_video","影片上傳"],["upload_thumbnail","縮圖上傳"],
  ["add_playlist","納入播放清單"],["final_validation","該部最後檢查"]
 ];
 const labels={completed:"紀錄完成",failed:"紀錄失敗",running:"紀錄處理中",pending:"紀錄等待",paused:"紀錄暫停"};
 const integer=n=>typeof n==="number"&&Number.isSafeInteger(n)&&n>0;
 const run=v=>(typeof v==="string"||integer(v))&&/^[1-9]\d{0,15}$/.test(String(v))&&Number.isSafeInteger(Number(v))?String(v):"";
 const object=v=>v!==null&&typeof v==="object"&&!Array.isArray(v);
 const safeArray=xs=>Array.isArray(xs)&&xs.length<=50000&&xs.every(integer)&&new Set(xs).size===xs.length;
 function stageStatus(record,key){
  const state=record?.steps?.[key];
  if(state?.status==="completed"){
   if(key==="upload_video"&&!/^[\w-]{11}$/.test(String(record?.upload?.video_id||state.youtube_video_id||"")))return "缺影片回執";
   if(key==="add_playlist"&&(!record?.playlist?.playlist_item_id||
      !Number.isSafeInteger(record.playlist.position)||record.playlist.position<0))return "缺播放清單回執";
  }
  return typeof state?.status==="string"&&Object.hasOwn(labels,state.status)?labels[state.status]:"沒有紀錄";
 }
 // Compress only consecutive values in producer order. A gap stays visible.
 function chapterSpans(ids){
  const groups=[];
  for(const id of ids){
   const last=groups.at(-1);
   if(last&&id===last[1]+1)last[1]=id;
   else groups.push([id,id]);
  }
  return groups.map(([a,b])=>a===b?String(a):a+"–"+b);
 }
 async function inspectLedger(data,expected){
  if(!object(data)||data.schema_version!==2||data.plan_status!=="locked")throw Error("此檔不是已鎖定的逐部製作紀錄。");
  if(!expected?.task||!expected.run||data.task_id!==expected.task||run(data.execution_run_id)!==expected.run)
   throw Error("檔案不是這項作品目前的後製紀錄，未顯示結果。");
  if(expected.profile&&data.book_profile_id!==expected.profile)
   throw Error("檔案的作品設定與目前版本不同，未顯示結果。");
  if(!Array.isArray(data.plan)||!data.plan.length||data.plan.length>500||!object(data.parts)||
      !/^[0-9a-f]{64}$/.test(String(data.plan_fingerprint||"")))throw Error("缺少完整的分部規劃，未顯示結果。");
  const seen=new Set(), chapterOwner=new Set();
  const plan=data.plan.map(p=>{
   if(!object(p)||!integer(p.part_num)||seen.has(p.part_num)||!integer(p.start_chap)||!integer(p.end_chap)||
      !safeArray(p.chapters)||!p.chapters.length||!safeArray(p.source_missing_chapters)||typeof p.title!=="string")
     throw Error("分部或章節編號無效，未顯示結果。");
   seen.add(p.part_num);
   for(const n of [...p.chapters,...p.source_missing_chapters]){
    if(chapterOwner.has(n))throw Error("規劃含重複章節，未顯示結果。");
    chapterOwner.add(n);
   }
   // Byte-for-byte producer interoperability: sorted keys, small integer lists,
   // Unicode title as UTF-8; SHA-256 verifies consistency, not provenance.
   return {chapters:p.chapters,end_chap:p.end_chap,part_num:p.part_num,
           source_missing_chapters:p.source_missing_chapters,start_chap:p.start_chap,title:p.title};
  });
  if(!root.crypto?.subtle)throw Error("此瀏覽器無法核對分部規劃，未顯示結果。");
  const digest=new Uint8Array(await root.crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(plan))));
  if(Array.from(digest,b=>b.toString(16).padStart(2,"0")).join("")!==data.plan_fingerprint)
   throw Error("分部規劃與檔案指紋不一致，未顯示結果。");
  return plan.map(p=>({
   number:p.part_num,start:p.start_chap,end:p.end_chap,chapters:p.chapters.length,chapterSpans:chapterSpans(p.chapters),
   missing:p.source_missing_chapters,
   stages:stageColumns.map(([key,title])=>[title,stageStatus(data.parts[String(p.part_num)],key)])
  }));
 }
 if(typeof module!=="undefined"&&module.exports){module.exports={inspectLedger};return;}
 if(!root.document)return;
 const el=id=>root.document.getElementById(id);
 let current=null,version=0,identity="";
 function status(message){el("audio-part-status").textContent=message;}
 function clear(message){
  ++version;el("audio-part-record").value="";el("audio-part-results").replaceChildren();status(message);
 }
 function syncTask(task){
  const expected=task?.task_id&&run(task.processing_run_id)?{task:task.task_id,run:run(task.processing_run_id),
    profile:typeof task.book_profile_id==="string"?task.book_profile_id:""}:null;
  const key=expected?JSON.stringify(expected):"";
  if(key===identity)return;
  identity=key;current=expected;
  clear(expected?"尚未選擇這次的本機製作紀錄。":"此作品尚未確認後製執行紀錄，暫不能核對。");
  el("audio-part-record").disabled=!expected;
 }
 function render(rows){
  const fragment=root.document.createDocumentFragment();
  for(const row of rows){
   const card=root.document.createElement("section");card.className="audio-part-card";
   const h=root.document.createElement("h4");
   h.textContent="第 "+row.number+" 部｜第 "+row.start+" → "+row.end+" 章";card.append(h);
   const note=root.document.createElement("p");note.textContent="規劃 "+row.chapters+" 章"+
     (row.missing.length?"；另有 "+row.missing.length+" 章來源缺漏（不算完成）":"");
   card.append(note);
   const included=root.document.createElement("p");included.className="audio-part-included";
   const spans=row.chapterSpans;
   included.textContent="規劃的章節："+spans.slice(0,18).join("、")+(spans.length>18?"…":"");
   card.append(included);
   if(spans.length>18){
    const detail=root.document.createElement("details"),label=root.document.createElement("summary"),full=root.document.createElement("p");
    label.textContent="查看完整 "+row.chapters+" 章清單";
    detail.append(label,full);card.append(detail);
    detail.addEventListener("toggle",()=>{if(detail.open&&!full.textContent)full.textContent=spans.join("、");});
   }
   const cells=root.document.createElement("dl");
   for(const [name,state] of row.stages){
    const dt=root.document.createElement("dt"),dd=root.document.createElement("dd");
    dt.textContent=name;dd.textContent=state;
    dd.dataset.tone=state==="紀錄完成"?"recorded":state==="紀錄失敗"||state.startsWith("缺")?"review":"neutral";
    cells.append(dt,dd);
   }
   card.append(cells);fragment.append(card);
  }
  el("audio-part-results").replaceChildren(fragment);
 }
 async function load(){
  const input=el("audio-part-record"),file=input.files?.[0],expected=current,capture=++version;
  el("audio-part-results").replaceChildren();
  if(!file||!expected)return;
  status("正在本機核對作品、執行紀錄與分部規劃…");
  const fresh=()=>capture===version&&el("progress-dialog").open;
  try{
   if(file.size>2*1024*1024||!file.name.toLowerCase().endsWith(".json"))
    throw Error("只接受 2 MB 以內的逐部紀錄 JSON，不用匯入影片或整個 ZIP。");
   let local;
   try{local=JSON.parse(await file.text());}catch{throw Error("檔案不是有效的紀錄 JSON，未顯示結果。");}
   if(!fresh())return;
   const rows=await inspectLedger(local,expected);
   if(!fresh())return;
   render(rows);status("符合所選作品與本次執行編號，共 "+rows.length+
          " 部。以下是使用者匯入的本機紀錄，未向 GitHub／YouTube 查證，不代表已驗證媒體、上線可見性或原生資訊卡。");
  }catch(error){if(fresh())status(error.message);}
  finally{if(fresh())input.value="";}
 }
 root.audioPartInspection={syncTask};
 root.document.addEventListener("DOMContentLoaded",()=>{
  el("audio-part-record").addEventListener("change",()=>void load());
  el("progress-dialog").addEventListener("close",()=>{syncTask(null);el("audio-part-inspection").open=false;});
 });
})(typeof window!=="undefined"?window:globalThis);
