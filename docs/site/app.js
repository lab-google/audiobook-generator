"use strict";
const REPO="lab-google/audiobook-generator",API="https://api.github.com/repos/"+REPO,QUEUE_BRANCH="automation-state",QUEUE_PATH="audiobook-queue.json";
let exactProgressEvidence=null, progressDetailsRevision=0;
const SOURCES=[
{id:"hjwzw",name:"黃金屋",hosts:["tw.hjwzw.com","www.hjwzw.com","hjwzw.com"]},
{id:"shuba69",name:"69 書吧",hosts:["69shuba.com","www.69shuba.com"]},
{id:"czbooks",name:"小說狂人",hosts:["czbooks.net","www.czbooks.net"]},
{id:"sixk",name:"6K 小說",hosts:["6ksu.app","www.6ksu.app"]},
{id:"xszj",name:"小說之家",hosts:["xszj.tw","www.xszj.tw"]},
{id:"metanovel",name:"MetaNovel",hosts:["metanovel.org","www.metanovel.org","m.metanovel.org"]},
{id:"twkan",name:"天天看",hosts:["twkan.cc","www.twkan.cc","twkan.com","www.twkan.com"]},
{id:"moon17",name:"月亮小說網",hosts:["17moon.com","www.17moon.com"]},
{id:"book8",name:"無限小說",hosts:["8book.com","www.8book.com","v.8book.com","m.8book.com","i.8book.com"]}
];
let progressGeneration=0,progressTaskId=null,progressTimer=null,progressJobRuns="",progressBusy=false,progressLastJobsCheck=0;
let editCleanerInitial="",queue=null,queueSha=null,latestRuns=[],parsedCatalog=null,editorTaskId=null,reviewTaskId=null,chapterPickerExcluded=null,chapterPickerOrder=null,rankingNovels=[],rankingSelected=new Set(),selectedPending=new Set(),selectedCompleted=new Set(),chapterSelectedRows=new Set(),chapterPage=0,chapterPageSize=200,chapterEditingIndex=null,editorParsedCatalog=null,chapterPickerMode="create",pickerOriginalCatalog=null,pickerOriginalDuplicateState=null;
const $=id=>document.getElementById(id), text=(node,value)=>{node.textContent=value==null?"":String(value)};
function notice(message,kind="ok"){const n=$("message");text(n,message);n.className="notice"+(kind==="error"?" error":"");}
const dateLabel=v=>v?new Date(v).toLocaleString("zh-TW",{timeZone:"Asia/Taipei",hour12:false}):"—";
const escapeHTML=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
function toB64(value){const bytes=new TextEncoder().encode(value);let result="";for(let i=0;i<bytes.length;i+=8192)result+=String.fromCharCode(...bytes.slice(i,i+8192));return btoa(result);}
function fromB64(value){const raw=atob(value.replace(/\s/g,""));return new TextDecoder().decode(Uint8Array.from(raw,c=>c.charCodeAt(0)));}
function getSource(url){let parsed;try{parsed=new URL(url)}catch{throw new Error("請輸入有效的小說網址");}if(!["http:","https:"].includes(parsed.protocol)||parsed.username||parsed.password)throw new Error("僅接受 HTTP(S) 網址");const source=SOURCES.find(s=>s.hosts.includes(parsed.hostname.toLowerCase()));if(!source)throw new Error("目前不支援此網址的網站");return source;}
async function request(path,options={}){
 if(options.method&&options.method.toUpperCase()!=="GET")throw Error("GitHub 公開 API 僅供讀取；修改資料請使用本站操作介面");
 const headers={"Accept":"application/vnd.github+json","X-GitHub-Api-Version":"2022-11-28",...(options.headers||{})};
 // Repository reads are public; no browser credentials.
 const controller=new AbortController();const timeout=setTimeout(()=>controller.abort(),35000);
 let response;
 try{response=await fetch(path.startsWith("https://")?path:API+path,{...options,headers,signal:controller.signal,cache:"no-store"});}
 finally{clearTimeout(timeout);}
 if(!response.ok){const error=new Error("GitHub API HTTP "+response.status+"（請檢查 GitHub 權限與網路）");error.status=response.status;throw error;}
 if(response.status===204)return null;
 const type=response.headers.get("content-type")||"";
 return type.includes("json")?response.json():response;
}
let queueReadFlight=null, refreshFlight=null, firstQueueRetry=null, queueLoadProblem="";
function readQueue(){
 // All pollers share one read. This is the same public, credential-free
 // endpoint; one slow transfer must not start more transfers or erase state.
 if(queueReadFlight)return queueReadFlight;
 queueReadFlight=(async()=>{
  const url="https://raw.githubusercontent.com/"+REPO+"/"+QUEUE_BRANCH+"/"+QUEUE_PATH+"?_="+Date.now();
  const seen=queue, controller=new AbortController(), timer=setTimeout(()=>controller.abort(),75000);
  try{
   const response=await fetch(url,{cache:"no-store",credentials:"omit",signal:controller.signal});
   if(!response.ok)throw Error("公開佇列 HTTP "+response.status);
   const data=await response.json();
   if(!Array.isArray(data.queue)||!Array.isArray(data.completed)||!Number.isSafeInteger(data.revision))
    throw Error("公開佇列內容不完整");
   if(queue && (data.revision<queue.revision || (data.revision===queue.revision &&
      (seen!==queue || Date.parse(data.updated_at)<Date.parse(queue.updated_at)))))
    throw Error("略過比目前舊的佇列版本");
   return {data,sha:null};
  }catch(e){
   if(controller.signal.aborted)throw Error("讀取公開佇列逾時");
   throw e;
  }finally{clearTimeout(timer);}
 })().finally(()=>{queueReadFlight=null;});
 return queueReadFlight;
}
function queueConnection(label,ok=false,detail=""){
 const pill=$("connection-pill");text(pill,label);pill.className=ok?"pill ok":"pill";
 const note=$("queue-sync-note");text(note,detail);note.classList.toggle("hidden",!detail);
}
function queueTasks(){return Array.isArray(queue?.queue)?queue.queue:[];}
/* Show a submitted book immediately without pretending GitHub has already accepted it. */
window.audioShowSubmittedBooks=function(items){
 const panel=$("audio-submitted-books"),list=$("audio-submitted-list");
 if(!panel||!list)return;
 list.replaceChildren();
 const existing=[...queueTasks(),...(Array.isArray(queue?.completed)?queue.completed:[])];
 for(const item of Array.isArray(items)?items:[]){
  const alreadyListed=existing.some(task=>
   item.url&&task.catalog_url===item.url);
  if(alreadyListed)continue;
  const row=document.createElement("div");row.className="audio-submitted-item";
  const title=document.createElement("strong");
  title.textContent=item.title||item.url||"未命名小說";
  const state=document.createElement("span");
  state.className="status "+(item.status==="failed"?"error":item.status==="completed"?"done":"running");
  state.textContent=({pending:"等待後端處理",processing:"後端處理中",
   completed:"已處理，等待主清單同步",failed:"新增失敗"})[item.status]||"等待確認";
  const detail=document.createElement("small");
  detail.textContent=item.status==="failed"?(item.error||"請查看操作狀態"):"";
  row.append(title,state,detail);list.append(row);
 }
 panel.classList.toggle("hidden",!list.children.length);
};

function active(task){return ["dispatching","preparing_assets","waiting_review","processing","running","waiting_retry","needs_attention","canceling"].includes(task.status)||Boolean(task.run_id&&!task.run_conclusion&&!["paused","interrupted","stopped","completed"].includes(task.status));}
function live(task){return ["dispatching","preparing_assets","processing","running","canceling"].includes(task.status)||Boolean(task.run_id&&!task.run_conclusion&&!["paused","interrupted","stopped","completed","waiting_review","waiting_retry","needs_attention"].includes(task.status));}
function statusName(s){return({queued:"排隊中",paused:"已暫停",preparing_assets:"TXT / 封面製作中",waiting_review:"等待審核",processing:"影片製作中",running:"執行中",dispatching:"調度中",waiting_retry:"等待重試",needs_attention:"需要處理",completed:"已完成",interrupted:"已中斷",stopped:"已停止",canceling:"取消中"})[s]||s||"未知";}
function statusClass(s){return s==="completed"?"done":["waiting_review","needs_attention"].includes(s)?"review":["stopped","interrupted"].includes(s)?"error":live({status:s})?"running":"";}
function stageBadge(task,name){
 const s=task.stages?.[name]?.status||"pending";
 const label=({completed:"✓",running:"進行中",dispatching:"啟動中",failed:"失敗",pending:"待執行",skipped:"略過"})[s]||s;
 // Manual-review tasks may preserve the last progress snapshot. This is not
 // a live running signal and must not suggest waiting instead of inspection.
 if(name==="processing"&&["running","dispatching"].includes(s)){
  if(task.status==="needs_attention")return "待查（上次顯示"+label+"）";
  if(["completed","stopped","interrupted","paused","waiting_retry"].includes(task.status))
   return "歷史紀錄（上次顯示"+label+"）";
 }
 return label;
}
function recoveryWindow(task, now=Date.now()){
 const s=task.status;
 if(s==="needs_attention")
  return {kind:"manual",label:"需要人工處理",detail:"佇列沒有排定這筆工作的自動續作。先查原因與已留下的產物，僅在確定需重做時才重新排程。"};
 if(s==="interrupted")return {kind:"unknown",label:"已中斷，續作時間未確認",
  detail:"已中斷不等於正在等自動續作。先查看取消原因與已留下的產物，再決定下一步。"};
 if(s!=="waiting_retry")return null;
 // Producer writes ISO timestamps with an explicit offset. Never guess a local
 // time from a missing/malformed offset or a date that JS silently normalizes.
 const v=typeof task.retry_at==="string"?task.retry_at:"";
 const m=/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?(Z|[+-](?:0\d|1\d|2[0-3]):[0-5]\d)$/u.exec(v);
 const timestamp=Date.parse(v);
 let valid=false;
 if(m&&Number.isFinite(timestamp)){
  const [year,month,day,hour,minute,second]=m.slice(1,7).map(Number);
  const d=new Date(Date.UTC(year,month-1,day,hour,minute,second));
  valid=d.getUTCFullYear()===year&&d.getUTCMonth()+1===month&&d.getUTCDate()===day&&
   d.getUTCHours()===hour&&d.getUTCMinutes()===minute&&d.getUTCSeconds()===second;
 }
 if(!valid)return {kind:"unknown",label:"等待續作，時間未確認",
  detail:"佇列尚未提供有效的續作時間；無法判斷何時會續作。請看最新工作紀錄，不必因為時間未顯示就重排。"};
 const stamp=dateLabel(new Date(timestamp).toISOString());
 const reached=timestamp<=now;
 return {kind:reached?"due":"waiting",label:reached?"已到續作時間，等待調度":"尚未到續作時間",
  detail:"可續作時間（台灣）："+stamp+"。"+(reached?
   "這是最早時間，不代表已開始；要等調度確認。請先查看最新進度。":
   "系統仍在等待安全時間，之後才會由調度檢查。不要直接重新排程。")};
}
function canEdit(task){return !active(task)&&["queued","paused","interrupted","stopped"].includes(task.status);}
function canEditAfterCancel(task){
 return ["running","dispatching","canceling"].includes(task.status)&&
   task.workflow_phase==="processing"&&Number.isSafeInteger(Number(task.run_id))&&Number(task.run_id)>0;
}
function canEditTask(task){return canEdit(task)||canEditAfterCancel(task);}
function makeBtn(label,action,id,disabled=false){const b=document.createElement("button");b.type="button";b.textContent=label;b.className="secondary";b.disabled=disabled;b.addEventListener("click",()=>Promise.resolve().then(()=>action(id)).catch(e=>notice(e.message,"error")));return b;}
function buildTaskRow(task,index){
 const tr=document.createElement("tr"),col=(value)=>{const td=document.createElement("td");td.textContent=value;tr.append(td);return td;};
 const first=col("");const check=document.createElement("input");check.type="checkbox";check.checked=selectedPending.has(task.task_id);
 check.setAttribute("aria-label","選取 "+(task.book_title||"小說"));
 check.addEventListener("change",()=>{if(check.checked){selectedPending.add(task.task_id);selectedCompleted.clear();}else selectedPending.delete(task.task_id);updateBatchStatus();});
 tr.dataset.taskId=task.task_id;
 first.append(check,document.createTextNode(" "+(task.position??index+1)));
 col(task.book_title||"待解析");
 col((task.start_chapter||1)+"–"+(task.end_chapter||"全部"));
 col(task.duplicate_chapter_count??"—");
 const status=col("");const badge=document.createElement("span");badge.className="status "+statusClass(task.status);badge.textContent=statusName(task.status);status.append(badge);
 const stepper=document.createElement("div");stepper.className="pipeline-stepper";
 const reviewDone=task.preflight_reviewed||task.ad_review?.status==="approved"||task.workflow_phase==="processing"||task.status==="completed";
 const reviewWait=task.status==="waiting_review";
 const steps=[
  ["1.TXT",task.stages?.scrape?.status||"pending"],
  ["2.封面",task.stages?.cover?.status||"pending"],
  ["3.審核",reviewDone?"completed":(reviewWait?"running":"pending")],
  ["4.成片",task.status==="completed"?"completed":(task.stages?.processing?.status||(task.workflow_phase==="processing"?"running":"pending"))]
 ];
 for(const [label,st] of steps){
  const chip=document.createElement("span");
  const cls=st==="completed"?"done":(st==="failed"?"err":(["running","in_progress","queued"].includes(st)?"active":"idle"));
  chip.className="step-chip "+cls;
  chip.textContent=label;
  stepper.append(chip);
 }
 status.append(stepper);
 const detail=document.createElement("small");detail.textContent="TXT "+stageBadge(task,"scrape")+" / 封面 "+stageBadge(task,"cover")+" / 影片 "+stageBadge(task,"processing");
 const coverIssue=task.stages?.cover?.status==="failed"?(task.stages.cover.failure_detail||task.stages.cover.reason||"封面任務失敗"):"";
 if(coverIssue){detail.title=coverIssue;badge.title=coverIssue;}
 status.append(detail);
 const verified=col("—");verified.dataset.guiVerify=task.task_id;
 col((task.hf_progress?.completed??0)+"/"+(task.hf_progress?.total??0));
 col((task.youtube_progress?.completed??0)+"/"+(task.youtube_progress?.total??0));
 col([["TXT",task.scrape_run_id],["封面",task.cover_run_id],["後製",task.processing_run_id||task.run_id]].filter(x=>x[1]).map(x=>x.join(" ")).join(" / ")||"—");
 const controls=col(""),div=document.createElement("div");div.className="actions";controls.append(div);
 div.append(makeBtn("進度",showProgress,task.task_id,false,false));
 div.append(makeBtn("申請匯出 ZIP",window.exportArtifacts,task.task_id));
 if(["queued","paused","waiting_review","preparing_assets","needs_attention"].includes(task.status))div.append(makeBtn("手動封面",window.openManualCover,task.task_id));
 if(live(task))div.append(makeBtn("取消本次 Run",window.cancelRunningTask,task.task_id));
 if(task.scrape_run_id&&task.stages?.scrape?.status==="completed")div.append(makeBtn("文字清理／關鍵字審核",id=>window.openReview(id,"text"),task.task_id));
 if(task.cover_run_id&&task.stages?.cover?.status==="completed")div.append(makeBtn("封面圖／Gemini／HF Prompt",id=>window.openReview(id,"cover"),task.task_id));
 if(["queued","paused","interrupted","stopped"].includes(task.status)){
  div.append(makeBtn("編輯",openEditor,task.task_id,!canEdit(task)));
  div.append(makeBtn("↑",id=>window.moveTask(id,-1),task.task_id,index===0||!canEdit(task)||!canEdit(queueTasks()[index-1])));
  div.append(makeBtn("↓",id=>window.moveTask(id,1),task.task_id,index===queueTasks().length-1||!canEdit(task)||!canEdit(queueTasks()[index+1])));
  if(task.status==="queued")div.append(makeBtn("暫停",id=>window.setTaskState(id,"paused"),task.task_id));
  else div.append(makeBtn("重新排程",window.requeueTask,task.task_id));
  if(["paused","interrupted","stopped"].includes(task.status))div.append(makeBtn("標為已完成",window.markCompleted,task.task_id));
 }
 if(canEditAfterCancel(task))div.append(makeBtn("編輯並重新排程",openEditor,task.task_id));
 if(task.status==="waiting_retry")
  div.append(makeBtn("查看續作進度",showProgress,task.task_id));
 if(task.status==="needs_attention"){
  div.append(makeBtn("檢查失敗原因",showProgress,task.task_id));
  div.append(makeBtn("重新排程",window.requeueTask,task.task_id));
 }
 if(["queued","paused","interrupted","stopped","needs_attention","waiting_review","waiting_retry"].includes(task.status)){
  const delBtn=makeBtn("刪除",window.deleteTask,task.task_id);
  delBtn.classList.add("danger-btn");
  div.append(delBtn);
 }
 tr.classList.toggle("gui-selected-row",selectedPending.has(task.task_id));
 tr.addEventListener("click",event=>{if(event.target.closest("button,input,a,select,textarea"))return;
  if(!event.ctrlKey&&!event.metaKey&&!event.shiftKey)selectedPending.clear();
  selectedCompleted.clear();if((event.ctrlKey||event.metaKey)&&selectedPending.has(task.task_id))selectedPending.delete(task.task_id);else selectedPending.add(task.task_id);updateBatchStatus();});
 tr.addEventListener("dblclick",event=>{if(event.target.closest("button,input,a,select,textarea"))return;showProgress(task.task_id);});
 return tr;
}
function selectedTask(){
 const selected=[...selectedPending,...selectedCompleted];const id=selected.length===1?selected[0]:null;
 return id?[...queueTasks(),...(queue?.completed||[])].find(t=>t.task_id===id)||null:null;
}
function renderSelectedTaskStatus(){
 window.audioProductionGuide?.syncSelection();
 const t=selectedTask(),el=$("selected-task-status");if(!el)return;
 if(!t)text(el,selectedPending.size>1?"已勾選 "+selectedPending.size+" 本；請只選一本查看完整狀態。":"請先從佇列勾選一本小說。");
 else{
  const hf=t.hf_progress||{},yt=t.youtube_progress||{},parts=t.stages||{};
  const n=x=>(Number(x)||0).toLocaleString("zh-TW");
  const lines=[
   "《"+(t.book_title||"待解析")+"》｜第 "+(t.start_chapter||1)+"～"+(t.end_chapter||"最後")+" 章",
   "狀態："+statusName(t.status)+"｜階段："+(t.workflow_phase||"queued"),
   "TXT："+(parts.scrape?.status||"pending")+"（Run "+(t.scrape_run_id||"—")+"）",
   "封面："+(parts.cover?.status||"pending")+"（Run "+(t.cover_run_id||"—")+"）",
   "後製："+(parts.processing?.status||"pending")+"（Run "+(t.processing_run_id||t.run_id||"—")+"）",
   "HF："+n(hf.completed)+"/"+n(hf.total)+"｜YouTube："+n(yt.completed)+"/"+n(yt.total),
   "人工審核："+(t.ad_review?.status||"pending")
  ];
  if(t.publish_at)lines.push("排定公開（台灣時間）："+t.publish_at);
  if(t.requeue_after_edit)lines.push("章節已更新；取消舊 Run 後將重新排程。");
  const recovery=recoveryWindow(t);
  if(recovery)lines.push(recovery.label+"："+recovery.detail);
  if(t.reason)lines.push("原因："+t.reason);
  text(el,lines.join("\n"));
 }
 // Keep GUI controls clickable; explain actual prerequisites on click instead of silent disabled buttons.
 for(const id of ["selected-task-progress","selected-task-edit","gui-cover-review","gui-text-review","gui-start-processing","gui-requeue","gui-cancel-run"])$(id).disabled=false;
}
function resetCreateForm(){
 parsedCatalog=null;chapterPickerExcluded=null;chapterPickerOrder=null;
 $("book-form").reset();$("catalog-url").value="";$("book-title").value="";
 $("start-chapter").value="1";$("end-chapter").value="10";
 for(const id of ["excluded","title-overrides","number-overrides","chapter-order"])$(id).value="";
 $("catalog-preview").replaceChildren();$("catalog-preview").classList.add("hidden");
 $("chapter-selection-tools").classList.add("hidden");
 $("source").selectedIndex=0;
 text($("book-editor-mode"),"模式：新增小說");text($("parse-status"),"尚未解析章節。");
 renderPublish();renderChapterRange();notice("已清除表單並切換為新增小說；未更動雲端任務。");
}
function updateBatchStatus(){
 text($("queue-selected-count"),"已選 "+selectedPending.size+" 本");
 const all=queueTasks();$("queue-all").checked=!!all.length&&all.every(t=>selectedPending.has(t.task_id));
 const button=$("batch-restore");button.disabled=selectedCompleted.size===0;
 for(const row of $("queue-body").querySelectorAll("tr[data-task-id]")){const on=selectedPending.has(row.dataset.taskId);row.classList.toggle("gui-selected-row",on);row.querySelector("input[type=checkbox]").checked=on;}
 for(const row of $("completed-list").querySelectorAll("[data-task-id]")){const on=selectedCompleted.has(row.dataset.taskId);row.classList.toggle("gui-selected-row",on);row.querySelector("input[type=checkbox]").checked=on;}
 renderSelectedTaskStatus();
}
function setQueueView(view){const done=view==="completed";$("gui-pending-pane").classList.toggle("hidden",done);$("gui-completed-pane").classList.toggle("hidden",!done);$("gui-queue-pending-tab").setAttribute("aria-pressed",String(!done));$("gui-queue-completed-tab").setAttribute("aria-pressed",String(done));if(done)selectedPending.clear();else selectedCompleted.clear();updateBatchStatus();}
function selectedPendingTasks(){return queueTasks().filter(t=>selectedPending.has(t.task_id));}
let guiVerification=new Map();
 function renderGuiVerification(){const at=new Date().toLocaleTimeString("zh-TW",{hour12:false});for(const task of [...queueTasks(),...(queue?.completed||[])]){const ids=[task.scrape_run_id,task.cover_run_id,task.processing_run_id||task.run_id].filter(Boolean).map(String);if(ids.length&&ids.every(id=>latestRuns.some(run=>String(run.id)===id)))guiVerification.set(task.task_id,{ids:ids.join(","),at});}
 for(const el of document.querySelectorAll("[data-gui-verify]")){const task=[...queueTasks(),...(queue?.completed||[])].find(t=>t.task_id===el.dataset.guiVerify),ids=[task?.scrape_run_id,task?.cover_run_id,task?.processing_run_id||task?.run_id].filter(Boolean).map(String).join(","),entry=guiVerification.get(el.dataset.guiVerify);el.textContent=entry&&entry.ids===ids?entry.at:"—";}}
 function renderQueue(){
 const tasks=queueTasks(),completed=Array.isArray(queue?.completed)?queue.completed:[];
 if(window.audioRefreshSubmittedBooks)window.audioRefreshSubmittedBooks();
 text($("count-queued"),tasks.filter(t=>t.status==="queued"||t.status==="paused").length);
 text($("count-active"),tasks.filter(t=>active(t)).length);text($("count-completed"),completed.length);
 text($("updated-at"),dateLabel(queue?.updated_at));
 const tbody=$("queue-body");tbody.replaceChildren();if(!tasks.length){const tr=document.createElement("tr"),td=document.createElement("td");td.colSpan=10;td.className="empty";td.textContent="目前沒有待製作小說";tr.append(td);tbody.append(tr);}
 selectedPending=new Set([...selectedPending].filter(id=>tasks.some(t=>t.task_id===id)));
 tasks.forEach((t,i)=>tbody.append(buildTaskRow(t,i)));renderGuiVerification();
 const list=$("completed-list");list.replaceChildren();
 if(!completed.length){const tr=list.insertRow(),td=tr.insertCell();td.colSpan=10;td.className="empty";td.textContent="尚無已完成作品";}
 selectedCompleted=new Set([...selectedCompleted].filter(id=>completed.some(t=>t.task_id===id)));
 completed.forEach((t,index)=>{const row=document.createElement("tr");row.className="completed-item";row.dataset.taskId=t.task_id;const col=value=>{const td=row.insertCell();td.textContent=value;return td;};
 const checkbox=document.createElement("input");checkbox.type="checkbox";checkbox.checked=selectedCompleted.has(t.task_id);
 checkbox.setAttribute("aria-label","選取已完成 "+(t.book_title||"小說"));
 checkbox.addEventListener("change",()=>{if(checkbox.checked){selectedCompleted.add(t.task_id);selectedPending.clear();}else selectedCompleted.delete(t.task_id);updateBatchStatus();});
 row.addEventListener("click",e=>{if(e.target.closest("button,input,a"))return;selectedPending.clear();if(!e.ctrlKey&&!e.metaKey)selectedCompleted.clear();if((e.ctrlKey||e.metaKey)&&selectedCompleted.has(t.task_id))selectedCompleted.delete(t.task_id);else selectedCompleted.add(t.task_id);updateBatchStatus();});row.addEventListener("dblclick",e=>{if(!e.target.closest("button,input,a"))showProgress(t.task_id);});
 const pos=col("");pos.append(checkbox,document.createTextNode(" "+(t.position??index+1)));col(t.book_title||"未知小說");col((t.start_chapter||1)+"–"+(t.end_chapter||"全部"));col(t.duplicate_chapter_count??"—");const status=col(statusName(t.status));const stamp=document.createElement("small");stamp.textContent=dateLabel(t.completed_at||t.updated_at);status.append(stamp);const verified=col("—");verified.dataset.guiVerify=t.task_id;col((t.hf_progress?.completed??0)+"/"+(t.hf_progress?.total??0));col((t.youtube_progress?.completed??0)+"/"+(t.youtube_progress?.total??0));col([["TXT",t.scrape_run_id],["封面",t.cover_run_id],["後製",t.processing_run_id||t.run_id]].filter(x=>x[1]).map(x=>x.join(" ")).join(" / ")||"—");const actions=document.createElement("div");actions.className="actions";actions.append(makeBtn("查看影片與字幕",openOutputReview,t.task_id),makeBtn("申請匯出 ZIP",window.exportArtifacts,t.task_id),makeBtn("移回佇列",window.restoreCompleted,t.task_id));col("").append(actions);list.append(row);});
 window.audioProductionGuide?.syncTasks();
 renderGuiVerification();updateBatchStatus();
}
function refresh(allowFastRetry=true){
 if(refreshFlight)return refreshFlight;
 if(firstQueueRetry!==null){clearTimeout(firstQueueRetry);firstQueueRetry=null;}
 if(!queue){queueLoadProblem="";queueConnection("正在讀取公開佇列…");window.audioProductionGuide?.syncTasks();}
 const slowFirst=!queue?setTimeout(()=>{
  if(!queue)queueConnection("仍在讀取公開佇列…",false,"作品尚未載入，不代表沒有作品。你可以先開啟新增頁。");
 },8000):null;
 refreshFlight=(async()=>{
  try{
   const res=await readQueue();queue=res.data;queueSha=res.sha;queueLoadProblem="";renderQueue();
   // The run list is optional and can be slower than the queue.
   queueConnection("雲端已同步",true);
   try{const data=await request("/actions/runs?per_page=35");latestRuns=data.workflow_runs||[];renderRuns();renderGuiVerification();}
   catch(error){latestRuns=[];renderRuns();renderGuiVerification();}
   renderRanking();return true;
  }catch(e){
   queueLoadProblem=e.message;queueConnection(queue?"顯示上次同步，請重試":"佇列未載入，將再試",false,
    e.message+"；會自動再試，也可按「立即同步」。");
   if(!queue)window.audioProductionGuide?.syncTasks();
   if(!queue && allowFastRetry!==false){
    firstQueueRetry=setTimeout(()=>{firstQueueRetry=null;
     if(!queue&&!document.hidden&&!document.querySelector("dialog[open]"))void refresh(false);
    },3000);
   }
   return false;
  }
 })().finally(()=>{clearTimeout(slowFirst);refreshFlight=null;});
 return refreshFlight;
}
let overviewPollInFlight=false;
async function syncOverviewQueue(){
 if(document.hidden||document.querySelector("dialog[open]")||overviewPollInFlight)return false;
 if(!queue)return refresh(false);
 overviewPollInFlight=true;
 try{
  const {data:latest}=await readQueue();
  if(document.hidden||document.querySelector("dialog[open]"))return false;
  if(latest.revision>Number(queue.revision||0) ||
     JSON.stringify(latest.queue)!==JSON.stringify(queue.queue) ||
     JSON.stringify(latest.completed)!==JSON.stringify(queue.completed)){
   // Queue stage reconciliation in older versions didn't always bump revision.
   queue=latest;queueSha=null;queueLoadProblem="";renderQueue();queueConnection("雲端已同步",true);
   return true;
  }
  queueLoadProblem="";queueConnection("雲端已同步",true);
  // A fixed retry timestamp can pass even while the queue revision is unchanged.
  renderSelectedTaskStatus();window.audioProductionGuide?.syncSelection();
  return false;
 }catch(error){
  queueConnection("顯示上次同步，請重試");
  // The user's manual refresh button remains available. A brief CDN outage
  // must not overwrite the live page with a misleading empty queue.
  return false;
 }finally{overviewPollInFlight=false;}
}
// The producer puts chapter inputs in worker artifacts and merged subtitles
// plus verification sidecars in merge artifacts; final MP4s are not in either.
function reviewOutputFiles(state,result,runId){
 const fallback={
  "no-run":["這筆作品沒有已確認的後製 Run，無法判定。","歷史 Run 只供參考，不能代替已確認的後製紀錄。先由進度核對，不要因為這裡無資料就重做。"],
  loading:["正在讀取後製 Run 的附件清單…","讀取完成前不判定檔案是否缺少。"],
  "pending-run":["這次後製尚未結束，附件可能未產生或仍在登錄。","先等執行結果；現在清單未見檔案，不表示檔案遺失或需要重做。"],
  unavailable:["暫時查不到附件清單。","這不表示檔案不存在。請先重試讀取或由已有存取權的人查原執行；不要直接重做。"]
 }[state];
 let mp4,srt,workers,advice;
 if(fallback){[mp4,advice]=fallback;srt=workers=mp4;}
 else{
  const raw=result.artifacts;
  const complete=Number.isSafeInteger(result.total_count)&&result.total_count>=0&&result.total_count===raw.length;
  const relevant=name=>name==="final-merge"||/^merge-result-\d+$/.test(name)?"srt":
   (/^(?:mp4|video)-worker-\d+$/.test(name)?"workers":"");
  const id=v=>(typeof v==="string"||typeof v==="number")&&
   /^[1-9]\d{0,15}$/.test(String(v))&&Number.isSafeInteger(Number(v))?String(v):"";
  const counts=new Map();
  for(const artifact of raw){const value=id(artifact?.id);if(value)counts.set(value,(counts.get(value)||0)+1);}
  const names=new Map();
  for(const artifact of raw){const name=artifact?.name;if(typeof name==="string")names.set(name,(names.get(name)||0)+1);}
  function describe(kind){
   const items=raw.filter(item=>typeof item?.name==="string"&&relevant(item.name)===kind);
   const current=items.filter(x=>x.expired===false);
   const refs=current.filter(x=>counts.get(id(x.id))===1&&names.get(x.name)===1&&runId&&id(x.workflow_run?.id)===runId&&
     typeof x.digest==="string"&&/^sha256:[0-9a-f]{64}$/i.test(x.digest));
   const expired=items.filter(x=>x.expired===true).length;
   if(!current.length&&!expired)return complete?"清單未列出可用附件，不能判定不存在。":"本頁未列出；清單可能不完整。";
   return (current.length?`列出 ${current.length} 個尚未過期的附件項目。${refs.length?`其中 ${refs.length} 個有符合此 Run 的附件 ID 與 SHA-256；檔案內容未核對。`:"僅有清單，未確認附件 ID、來源及 SHA-256。"}`:"沒有列出尚未過期的附件。")+
    (expired?` 另有 ${expired} 個已過期。`:"")+(!complete?" 清單可能不完整。":"");
  }
  mp4="此清單不能驗證整部 MP4；它與分章影音、字幕或合併檢查資料不同。";
  srt=describe("srt");workers=describe("workers");
  advice="要沿用舊成品，先用已取回的整部 MP4 和相對應的 SRT 試播、核對章節。申請匯出 ZIP 只能收集仍保留的原始附件，不會補齊影片或重做。";
 }
 for(const [key,value] of [["post-file-mp4",mp4],["post-file-srt",srt],["post-file-worker",workers],["post-file-review-next",advice]]){
  const node=$(key);if(node&&node.textContent!==value)text(node,value);
 }
}
function showPostArtifacts(state,result=null,runId="",jobs=null,task=null){
 const evidence=window.audioRunEvidence;
 const matching=exactProgressEvidence?.key===evidence?.key(task)?exactProgressEvidence?.result:null;
 state=evidence?.attachmentState(state,matching)||state;
 reviewOutputFiles(state,result,runId);
 window.audioZipReview?.update(state==="pending-run"?"loading":state,result,runId,jobs,task);
 const summary=$("post-evidence-summary"),next=$("post-evidence-next"),open=$("post-evidence-open");
 if(!summary||!next||!open)return;
 let status="",guidance="";
 open.hidden=state==="no-run";
 if(state==="no-run"){
  status="尚未確認這次後製執行。";
  guidance="原稿或封面附件不能作為影片續作的依據。先確認後製執行紀錄。";
 }else if(state==="loading"){
  status="正在核對這個後製 Run 的附件清單…";
  guidance="讀取完成前，先不要把查不到附件當作要重做。";
 }else if(state==="pending-run"){
  status=matching.kind==="queued"?"後製還在等執行，現在不判定附件缺少。":"後製確認執行中，附件可能還會新增。";
  guidance="清單尚未見到影片或字幕，不是檔案遺失。先等這次執行結果，不必重送。";
 }else if(state==="unavailable"){
  status="這次後製的附件清單暫時無法核對。";
  guidance="這不是附件不存在，也不能判定需重做。可用上方重新整理再查一次。";
 }else{
  const rows=result.artifacts.filter(item=>item&&item.expired===false);
  const names=rows.map(item=>String(item.name||""));
  const workers=new Set(names.map(n=>/^(?:manifest|mp4|video)-worker-([0-9]+)$/.exec(n)?.[1]).filter(n=>n!==undefined));
  const end=names.includes("final-merge");
  const complete=Number.isSafeInteger(result.total_count)&&result.total_count>=0&&result.total_count===result.artifacts.length;
  status=complete&&rows.length===0&&evidence?.terminal.has(matching?.kind)?
   "後製已結束，這次已讀取的清單沒有未過期項目。":
   workers.size?"已列出 "+workers.size+" 組工作機的附件；不代表章節或影片已驗證。"
   :(complete?"這個後製 Run 的可用清單未列出工作機附件。":"目前這一頁未列出工作機附件；清單可能不完整。");
  guidance=end?"已列出合併紀錄附件，內容尚未核對，也不代表已上傳。"
   :(complete?"清單未列出可用的合併紀錄附件；先核對執行結果，不能據此判定成品不存在或需重做全部。"
   :"目前這一頁未列出可用的合併紀錄附件；不能當作附件不存在或需要重做。");
 }
 if(summary.textContent!==status)text(summary,status);
 if(next.textContent!==guidance)text(next,guidance);
}

async function lookupExactProgressRun(task,exactRun,stillOpen){
 const service=window.audioRunEvidence,key=service?.key(task);
 if(!service||!key||!exactRun)return null;
 let result;
 try{
  const item=await request("/actions/runs/"+encodeURIComponent(exactRun));
  result=service.evaluate(task,item);
 }catch{
  result=service.empty("unavailable",exactRun);
 }
 if(!stillOpen())return null;
 exactProgressEvidence={key,result};
 renderProgressSummary(task);
 return result;
}

async function renderRunJobDetails(task,refreshArtifacts=true){
 const generation=progressGeneration, detailsRevision=++progressDetailsRevision;
 progressLastJobsCheck=Date.now();
 const container=$("progress-jobs");container.replaceChildren();
 const artifactsBox=$("progress-artifacts");
 const service=window.audioRunEvidence;
 const exactRun=service?.id(task.processing_run_id)||"";
 const prior=exactProgressEvidence?.key===service?.key(task)?exactProgressEvidence?.result:null;
 const active=()=>generation===progressGeneration&&detailsRevision===progressDetailsRevision&&
  $("progress-dialog").open&&progressTaskId===task.task_id&&progressJobRuns===progressRunIds(task);
 if(refreshArtifacts){artifactsBox.replaceChildren();showPostArtifacts(exactRun?"loading":"no-run",null,exactRun,null,task);}
 const lookup=lookupExactProgressRun(task,exactRun,active);
 const updateExactArtifacts=async runId=>{
  if(String(runId)!==exactRun)return refreshArtifacts;
  const answer=await lookup;
  if(!active())return false;
  const nextTerminal=service?.terminal.has(answer?.kind);
  // A background status refresh that just observed terminal status must see
  // the final artifact list once. The usual five-minute poll consumes no
  // extra attachment fetch for each sibling run.
  if(!refreshArtifacts&&nextTerminal&&(!service.terminal.has(prior?.kind)||prior?.attempt!==answer.attempt)){
   artifactsBox.replaceChildren();return true;
  }
  return refreshArtifacts;
 };
 const ids=[...new Set([task.scrape_run_id,task.cover_run_id,task.processing_run_id,task.run_id].filter(Boolean))];
 if(!ids.length){text(container,"目前尚無已啟動的 GitHub Actions");return;}
 for(const runId of ids){
  if(!active())return;
  const section=document.createElement("section");section.className="progress-job-section";
  const heading=document.createElement("a");heading.href="https://github.com/"+REPO+"/actions/runs/"+encodeURIComponent(runId);
  heading.target="_blank";heading.rel="noopener noreferrer";heading.textContent="Run #"+runId+" — 查看站內執行狀態";section.append(heading);
  const logLink=document.createElement("a");logLink.className="secondary";
  logLink.textContent="查看 GitHub 原始 Worker 日誌";
  logLink.href="https://github.com/"+REPO+"/actions/runs/"+encodeURIComponent(runId);
  logLink.target="_blank";logLink.rel="noopener noreferrer";section.append(logLink);
  const display=document.createElement("div");display.className="progress-job-list";display.textContent="讀取 Job 與 Step…";section.append(display);container.append(section);
  try{
   const data=await request("/actions/runs/"+encodeURIComponent(runId)+"/jobs?per_page=100");
   if(!active())return;
   const jobs=Array.isArray(data.jobs)?data.jobs:[];
   if(!jobs.length){
    display.textContent="目前尚無 Job 記錄";
    if(String(runId)===exactRun){
     const due=await updateExactArtifacts(runId);
     if(!active())return;
     if(due||exactProgressEvidence?.result?.kind==="queued"||exactProgressEvidence?.result?.kind==="running")
      showPostArtifacts("unavailable",null,exactRun,null,task);
    }
    continue;
   }
   const lines=[];
   for(const job of jobs){
    lines.push("◆ "+(job.name||"工作")+"　"+(job.conclusion||job.status||"未知"));
    for(const step of job.steps||[])lines.push("   "+(step.conclusion==="success"?"✓":step.conclusion==="failure"?"✕":"·")+" "+step.name+"　"+(step.conclusion||step.status||""));
   }
   display.textContent=lines.join("\n");
   if(!await updateExactArtifacts(runId))continue;
   if(!active())return;
   try{
    const res=await request("/actions/runs/"+encodeURIComponent(runId)+"/artifacts?per_page=100");
    if(!active())return;
    if(String(runId)===exactRun)showPostArtifacts(Array.isArray(res.artifacts)?"listed":"unavailable",res,exactRun,data,task);
    for(const item of (res.artifacts||[]).filter(x=>!x.expired)){
     const link=document.createElement("a");link.className="secondary";
     link.textContent="GitHub Artifact｜"+(item.name||"Artifact")+" · "+(item.size_in_bytes/1024/1024).toFixed(1)+" MB";
     link.href="https://github.com/"+REPO+"/actions/runs/"+encodeURIComponent(runId);
     link.target="_blank";link.rel="noopener noreferrer";artifactsBox.append(link);
    }
   }catch(error){
    if(!active())return;
    if(String(runId)===exactRun)showPostArtifacts("unavailable",null,exactRun,null,task);
    const p=document.createElement("p");p.textContent="目前無法取得 Artifact 清單，請按上方重新整理工作步驟。";artifactsBox.append(p);
   }
  }catch(e){
   if(!active())return;
   if(String(runId)===exactRun){
    await lookup;
    if(!active())return;
    showPostArtifacts("unavailable",null,exactRun,null,task);
   }
   display.textContent="Job 詳細資料目前無法公開讀取："+e.message;
  }
 }
}

function productionPreflight(task) {
 const positive=v=>Number.isSafeInteger(Number(v))&&Number(v)>0;
 const current=(stage,id)=>task.stages?.[stage]?.status==="completed"&&positive(id)&&
  (!task.stages[stage].run_id||Number(task.stages[stage].run_id)===Number(id));
 const missing=[];
 if(!current("scrape",task.scrape_run_id))missing.push("章節原稿");
 if(!current("cover",task.cover_run_id))missing.push("封面");
 if(missing.length)return {state:"materials",detail:"尚未確認 "+missing.join("、")+" 的目前版本。先查看製作進度。"};
 const review=task.ad_review||{};
 if(review.status!=="approved")return {state:"unchecked",detail:"原稿與封面已有製作紀錄；先核對本次朗讀文字與清理規則。"};
 const changed=[];
 if(review.scrape_run_id!==task.scrape_run_id)changed.push("章節原稿");
 if(review.cover_run_id!==task.cover_run_id)changed.push("封面");
 if(!/^[0-9a-f]{64}$/.test(String(review.raw_fingerprint||"")))changed.push("原稿指紋");
 if(changed.length)return {state:"stale",detail:"目前 "+changed.join("、")+" 與已核准的審核版本不符。請重新核對，勿直接送出後製。"};
 return {state:"ready",detail:"本次原稿、封面與已有審核紀錄一致，可送出後製請求；不代表全章、影片或 YouTube 已驗證。"};
}
function postProductionReceipt(t){
 const evidence=window.audioRunEvidence;
 const current=exactProgressEvidence?.key===evidence?.key(t)?exactProgressEvidence?.result:null;
 return evidence?.receipt(t,current)||"後製狀態未確認。";
}
let localFilmIdentity="";
function closeLocalFilm(){
 const host=$("local-film-host"),button=$("local-film-toggle");
 if(!host||!button)return;
 host.replaceChildren();host.hidden=true;
 button.setAttribute("aria-expanded","false");button.textContent="試播本機 MP4 與 SRT";
}
function toggleLocalFilm(){
 const host=$("local-film-host"),button=$("local-film-toggle");
 if(!host||!button||!localFilmIdentity||!$("progress-dialog").open)return;
 if(!host.hidden){closeLocalFilm();return;}
 const frame=document.createElement("iframe");
 frame.title="本機成片試播（不會上傳）";
 frame.setAttribute("sandbox","allow-scripts");
 frame.referrerPolicy="no-referrer";
 frame.src="./local-film-review.html?v=20261220-review-notes";
 host.replaceChildren(frame);host.hidden=false;
 button.setAttribute("aria-expanded","true");button.textContent="關閉並清除本機試播";
}
function renderProgressSummary(t){
 const identity=JSON.stringify([t.task_id,t.processing_run_id||null,t.book_profile_id||null]);
 if(localFilmIdentity!==identity){closeLocalFilm();localFilmIdentity=identity;}
 window.audioPartInspection?.syncTask(t);
 window.audioZipReview?.sync(t);
 const recovery=recoveryWindow(t);
 const detail=[
  "書名："+(t.book_title||"待解析"),
  "狀態："+statusName(t.status),
  "章節："+(t.start_chapter||1)+"–"+(t.end_chapter||"全部"),
  "最後更新："+dateLabel(t.updated_at),
  "TXT："+stageBadge(t,"scrape")+"｜封面："+stageBadge(t,"cover")+"｜影片："+stageBadge(t,"processing")+"｜上傳："+stageBadge(t,"publication"),
  "HF進度："+(t.hf_progress?.completed||0)+"/"+(t.hf_progress?.total||0),
  "YouTube進度："+(t.youtube_progress?.completed||0)+"/"+(t.youtube_progress?.total||0),
  postProductionReceipt(t),
  ...(recovery?[recovery.label+"："+recovery.detail]:[]),
  "工作 ID："+t.task_id,
  "異常或原因："+(t.reason||"無"),
  ...(t.stages?.cover?.status==="failed"?["封面失敗明細："+(t.stages.cover.failure_detail||t.stages.cover.reason||"請查看封面 Run 日誌")]:[])
 ].join("\n");
 text($("progress-detail"),detail);
}
function progressRunIds(t){
 return [t.scrape_run_id,t.cover_run_id,t.processing_run_id,t.run_id].filter(Boolean).join(",");
}
function scheduleProgressPoll(generation){
 if(progressTimer!==null){clearTimeout(progressTimer);progressTimer=null;}
 if(generation!==progressGeneration||!$("progress-dialog").open)return;
 progressTimer=setTimeout(()=>{
  progressTimer=null;
  if(document.hidden){scheduleProgressPoll(generation);return;}
  void pollProgressNow();
 },15000);
}
async function pollProgressNow(forceJobs=false){
 const id=progressTaskId,generation=progressGeneration;
 if(!id||!$("progress-dialog").open||progressBusy)return;
 progressBusy=true;
 if(progressTimer!==null){clearTimeout(progressTimer);progressTimer=null;}
 text($("progress-auto-status"),"正在同步雲端佇列…");
 try{
  // Public read-only raw JSON avoids burning GitHub unauthenticated REST quota
  // every 15 seconds. Secrets and mutation operations stay in GitHub Actions.
  const {data:latest}=await readQueue();
  if(generation!==progressGeneration||!$("progress-dialog").open)return;
  queue=latest;renderQueue();
  const task=[...latest.queue,...latest.completed].find(t=>t.task_id===id);
  if(!task){
   localFilmIdentity="";closeLocalFilm();window.audioZipReview?.sync(null);
   text($("progress-auto-status"),"這項任務已不在佇列，請確認是否已刪除。");
   return;
  }
  renderProgressSummary(task);
  const runIds=progressRunIds(task);
  const exact=exactProgressEvidence?.key===window.audioRunEvidence?.key(task)?exactProgressEvidence?.result:null;
  const running=["preparing_assets","running","processing","dispatching","waiting_review","canceling"].includes(task.status)||
   exact?.kind==="running"||exact?.kind==="queued";
  if(forceJobs||runIds!==progressJobRuns||(running&&Date.now()-progressLastJobsCheck>=300000)){
   const refreshArtifacts=forceJobs||runIds!==progressJobRuns;
   progressJobRuns=runIds;
   await renderRunJobDetails(task,refreshArtifacts);
  }
  if(generation!==progressGeneration||!$("progress-dialog").open)return;
  text($("progress-auto-status"),"最近同步："+new Date().toLocaleTimeString("zh-TW",{
   timeZone:"Asia/Taipei",hour12:false})+"；每 15 秒同步佇列，執行中每 5 分鐘更新 Actions 步驟");
 }catch(error){
  if(generation===progressGeneration&&$("progress-dialog").open)
   text($("progress-auto-status"),"同步失敗："+error.message+"；會自動重試，亦可按鈕重新整理");
 }finally{
  progressBusy=false;
  scheduleProgressPoll(generation);
 }
}
function openOutputReview(id){return showProgress(id,"outputs");}
window.audioOpenOutputReview=openOutputReview;
async function showProgress(id,view){
 const t=[...queueTasks(),...(queue?.completed||[])].find(x=>x.task_id===id);
 if(!t)throw Error("找不到任務");
 progressGeneration++;progressTaskId=id;progressJobRuns=progressRunIds(t);exactProgressEvidence=null;
 if(progressTimer!==null){clearTimeout(progressTimer);progressTimer=null;}
 renderProgressSummary(t);
 text($("progress-auto-status"),"工作步驟載入中；佇列將每 15 秒自動同步");
 $("progress-dialog").showModal();
 if(view==="outputs")$("post-file-review-title")?.focus();
 const generation=progressGeneration;
 try{await renderRunJobDetails(t);}
 finally{scheduleProgressPoll(generation);}
}
function readOverrides(value,start,end,isNumber=false){
 const out={};for(const line of value.split(/\r?\n/)){if(!line.trim())continue;const pos=line.indexOf("|");if(pos<0)throw Error("進階章節設定必須使用「索引 | 內容」格式："+line);
 const index=Number(line.slice(0,pos).trim()),name=line.slice(pos+1).trim();
 if(!Number.isSafeInteger(index)||index<start||index>end)throw Error("章節索引不在範圍內："+line);
 if(!name||name.length>300)throw Error("自訂章節內容不可空白或超過300字");
 if(isNumber&&!/^[1-9]\d*(?:\.\d+)?$/.test(name))throw Error("自訂章號必須為正數或正小數："+name);
 out[String(index)]=name;
 }return out;
}
function readOrder(value,start,end,excluded){
 if(!value.trim())return [];
 const nums=value.split(/[,，;；\s]+/).filter(Boolean).map(Number),deny=new Set(excluded);
 if(nums.some(n=>!Number.isSafeInteger(n)||n<start||n>end||deny.has(n)))throw Error("播放順序包含不合法或已排除的章節");
 const expected=end-start+1-deny.size;
 if(nums.length!==expected||new Set(nums).size!==expected)throw Error("播放順序必須完整列出 "+expected+" 個未排除章節，且不得重複");
 return nums;
}
function formatOverrides(overrides){return Object.entries(overrides||{}).map(([k,v])=>k+" | "+v).join("\n");}
function formatPublish(v){
 if(!v)return "";
 const raw=String(v).trim();
 if(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(raw))return raw;
 const date=new Date(raw);
 if(!Number.isFinite(date.getTime()))return "";
 const parts=Object.fromEntries(new Intl.DateTimeFormat("en-US",{
  timeZone:"Asia/Taipei",year:"numeric",month:"2-digit",day:"2-digit",
  hour:"2-digit",minute:"2-digit",hour12:false,hourCycle:"h23"
 }).formatToParts(date).filter(p=>p.type!=="literal").map(p=>[p.type,p.value]));
 return parts.year+"-"+parts.month+"-"+parts.day+"T"+parts.hour+":"+parts.minute;
}
function publishValue(v){
 if(!v)return null;
 if(!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d$/.test(v))
  throw Error("排定公開日期／時間格式錯誤");
 const iso=v+":00+08:00";
 if(formatPublish(iso)!==v)throw Error("排定公開日期無效");
 return iso;
}
function naturalChapterOrder(task){
 const order=task.chapter_order||[];
 if(!order.length)return true;
 const start=Number(task.start_chapter||1),end=Number(task.end_chapter||0);
 const skipped=new Set((task.excluded_chapters||[]).map(Number));
 if(order.length!==end-start+1-skipped.size)return false;
 let expected=start;
 for(const value of order){
  while(skipped.has(expected)&&expected<=end)expected++;
  if(value!==expected)return false;
  expected++;
 }
 return true;
}
function openEditor(id){
 const task=queueTasks().find(x=>x.task_id===id);
 if(!task||!canEditTask(task))throw Error("此任務目前無法編輯（執行中的任務需有可取消的影片 Run）");
 editorTaskId=id;editorParsedCatalog=null;
 text($("edit-catalog-status"),"尚未載入完整目錄；可先編輯文字欄位，或載入完整目錄視覺化選章。");
 text($("edit-book-url"),task.catalog_url);$("edit-name").value=task.book_title||"";$("edit-start").value=task.start_chapter||1;$("edit-end").value=task.end_chapter||10;
 $("edit-excluded").value=(task.excluded_chapters||[]).join(",");$("edit-renumber").checked=!!task.renumber_selected;$("edit-publish").value=formatPublish(task.publish_at);
 $("edit-titles").value=formatOverrides(task.chapter_title_overrides);$("edit-numbers").value=formatOverrides(task.chapter_normalized_number_overrides);
 const detection=task.duplicate_detection||task.profile_snapshot?.duplicate_detection||{};
 $("edit-duplicate-number").checked=detection.use_normalized_number!==false;
 $("edit-duplicate-name").checked=detection.use_chapter_name!==false;
 $("edit-duplicate-pair").checked=!!detection.use_number_and_name;
 $("edit-order").value=naturalChapterOrder(task)?"":(task.chapter_order||[]).join(",");
 editCleanerInitial=(task.ad_review?.remove_patterns||task.profile_snapshot?.cleaner_remove_patterns||[]).join("\n");
 $("edit-cleaner").value=editCleanerInitial;
 renderChapterRange(true);$("edit-dialog").showModal();
 void loadCurrentBookCleaner(task).catch(e=>{
  text($("edit-cleaner-status"),"無法讀取最新書籍設定；保留佇列內的原設定。"+e.message);
 });
}
async function loadCurrentBookCleaner(task){
 const selected=task.task_id,previous=$("edit-cleaner").value;
 text($("edit-cleaner-status"),"正在比對目前雲端儲存的清理設定…");
 const file=await request("/contents/audiobook-book-profiles.json?ref="+QUEUE_BRANCH);
 const data=JSON.parse(fromB64(file.content));
 const profile=Object.values(data.books||{}).find(p=>p.catalog_url===task.catalog_url);
 if(editorTaskId!==selected||!$("edit-dialog").open||$("edit-cleaner").value!==previous)return;
 editCleanerInitial=(Array.isArray(profile?.cleaner_remove_patterns)?profile.cleaner_remove_patterns:
  (task.ad_review?.remove_patterns||task.profile_snapshot?.cleaner_remove_patterns||[])).join("\n");
 $("edit-cleaner").value=editCleanerInitial;
 text($("edit-cleaner-status"),profile?
  "已載入此書最新雲端清理設定；修改後隨任務儲存。":
  "尚未找到獨立 Profile；保留此任務原有清理設定，避免清空已儲存字詞。");
}
// The original GUI loads the current per-book Profile before showing candidates.
window.audioReadBookCleaner=async function(task){
 const file=await request("/contents/audiobook-book-profiles.json?ref="+QUEUE_BRANCH);
 const data=JSON.parse(fromB64(file.content));
 const profile=Object.values(data.books||{}).find(p=>p.catalog_url===task.catalog_url);
 return Array.isArray(profile?.cleaner_remove_patterns)?
  profile.cleaner_remove_patterns:
  (task.ad_review?.remove_patterns||task.profile_snapshot?.cleaner_remove_patterns||[]);
};
function openReview(id){const task=[...queueTasks(),...(queue?.completed||[])].find(t=>t.task_id===id);if(!task)throw Error("找不到小說任務");
 reviewTaskId=id;$("review-patterns").value=(task.ad_review?.remove_patterns||task.profile_snapshot?.cleaner_remove_patterns||[]).join("\n");
 $("review-dialog").showModal();
}

// Keep the readable pre-submit summary and the actual payload on the same selection.
function chapterRangeFields(edit=false){
 return edit?["edit-start","edit-end","edit-excluded","edit-order","edit-renumber"]:
  ["start-chapter","end-chapter","excluded","chapter-order","renumber"];
}
function chapterRangeInput(edit=false){
 const [startEl,endEl,excludedEl,orderEl,renumberEl]=chapterRangeFields(edit).map($);
 const start=startEl.valueAsNumber,end=endEl.valueAsNumber;
 const fail=(el,message)=>{const error=Error(message);error.field=el;throw error;};
 if(!Number.isSafeInteger(start)||start<1||start>999999)fail(startEl,"起始位置請填 1～999999 的整數。");
 if(!Number.isSafeInteger(end)||end<start||end>999999)fail(endEl,"結束位置不得早於起始位置，也不得超過 999999。");
 const catalog=edit?editorParsedCatalog:parsedCatalog?.catalog_url===$("catalog-url").value.trim()?parsedCatalog:null;
 const total=catalog?.total_chapters;
 if(total&&end>total)fail(start>total?startEl:endEl,"已讀取的目錄只有 "+total+" 章，請縮小章節範圍。");
 let excluded,order;
 try{excluded=excludedNumbers(excludedEl.value,start,end);}catch(error){fail(excludedEl,error.message);}
 const count=end-start+1-excluded.length;
 if(!count)fail(excludedEl,"目前已排除範圍內所有章節。請至少保留一章。");
 try{order=readOrder(orderEl.value,start,end,excluded);}catch(error){fail(orderEl,error.message);}
 return {start,end,total,excluded,count,order,renumber:renumberEl.checked};
}
// Source positions and output numbers are not interchangeable. The running
// merge inventory still checks a continuous output range, not the draft's exclude set.
function chapterNumberPlan(range){
 const {start,end,excluded,order,renumber,count}=range;
 const omitted=new Set(excluded),source=[];
 let first=start,last=end;
 while(omitted.has(first))first++;
 while(omitted.has(last))last--;
 if(order.length)source.push(...order.slice(0,8));
 else for(let n=first;n<=last&&source.length<8;n++)if(!omitted.has(n))source.push(n);
 const compact=renumber||order.length>0;
 const missing=compact?[]:excluded.filter(n=>n>first&&n<last);
 const shown=list=>list.join("、")+(count>list.length?"…（共 "+count+" 章）":"");
 const output=compact?source.map((_,i)=>i+1):source;
 return {
  comparison:"目錄選取順序："+shown(source)+"｜預計影片章號："+shown(output),
  issue:missing.length?"保留原編號會在影片中途跳過"+(missing.length===1?"第 "+missing[0]+" 章":"章號 "+missing.slice(0,6).join("、")+(missing.length>6?" 等 "+missing.length+" 章":""))+"。現有後製會把跳號當成缺章而停止。可重新編號，或改選連續章節。":""
 };
}
function renderChapterRange(edit=false){
 if(!edit)window.audioInvalidateDispatchPreview?.();
 const box=$(edit?"edit-output-range":"book-output-range");
 const fields=chapterRangeFields(edit).map($),repair=$(edit?"edit-range-repair":"book-range-repair");
 const comparison=box.querySelector(".chapter-number-plan");
 repair.hidden=true;text(comparison,"");
 for(const field of fields)field.removeAttribute("aria-invalid");
 function set(state,title,detail){
  box.dataset.state=state;
  text(box.querySelector("strong"),title);text(box.querySelector("span"),detail);
 }
 try{
  const range=chapterRangeInput(edit),{start,end,total,excluded,count,order,renumber}=range;
  const plan=chapterNumberPlan(range);
  text(comparison,plan.comparison);
  if(plan.issue){
   repair.hidden=false;
   set("blocked","草稿選了 "+count+" 章，尚不能製片",plan.issue);
   return;
  }
  const label=!total?"自訂範圍（目錄章數未確認）":start===1&&end===total&&!excluded.length?
   "整本（以已讀取的目錄為準）":"選定章節";
  const numbering=order.length?"按自訂播放順序重新編號":renumber?"從 1 重新編號":"保留目錄索引";
  set("draft",label+"："+count+" 章",
   "目錄第 "+start+"～"+end+" 筆｜範圍內排除 "+excluded.length+" 章｜"+numbering+"。"+
   (total?"":" 實際可取得的章節待雲端核對。")+" 這是選章結果，影片分部須等後製確認。");
 }catch(error){
  if(error.field)error.field.setAttribute("aria-invalid","true");
  set("invalid","章節範圍需要調整",error.message);
 }
}
function requireChapterRange(edit=false){
 try{
  const range=chapterRangeInput(edit),plan=chapterNumberPlan(range);
  if(plan.issue){
   const error=Error(plan.issue);error.field=$(edit?"edit-renumber":"renumber");throw error;
  }
  return range;
 }
 catch(error){
  renderChapterRange(edit);
  if(error.field?.id===(edit?"edit-order":"chapter-order"))error.field.closest("details")?.setAttribute("open","");
  error.field?.focus();
  throw error;
 }
}
function excludedNumbers(value,start,end){
 const all=new Set();
 for(const segment of value.split(/[,，;；\s]+/).filter(Boolean)){
  const m=segment.match(/^(\d+)(?:-(\d+))?$/);
  if(!m)throw Error("排除章節格式錯誤："+segment);
  const a=Number(m[1]),b=Number(m[2]||m[1]);
  if(!Number.isSafeInteger(a)||!Number.isSafeInteger(b)||a<1||b<a||b-a>10000)
   throw Error("排除章節範圍不合法："+segment);
  for(let i=Math.max(a,start),last=Math.min(b,end);i<=last;i++)all.add(i);
 }
 return [...all].sort((a,b)=>a-b);
}
function buildTask({url,title,start,end,excluded=[],renumber=false,publishAt=null,identity="",titles={},numbers={},order=[]}){
 const now=new Date().toISOString();getSource(url);if(!title.trim())throw Error("請輸入書名");
 if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<1||end<start||end>999999)throw Error("章節起訖無效");
 const stage=()=>({status:"pending",run_id:null,run_attempt:0,reason:null,completed_at:null});
 const id="book-"+now.slice(0,10).replaceAll("-","")+"-"+crypto.randomUUID().replaceAll("-","").slice(0,8);
 return{task_id:id,position:0,book_title:title.trim(),catalog_url:url.trim(),catalog_identity:identity,start_chapter:start,end_chapter:end,excluded_chapters:excluded,renumber_selected:renumber,publish_at:publishAt,duplicate_chapter_count:null,chapter_title_overrides:titles,chapter_normalized_number_overrides:numbers,chapter_order:order,status:"queued",workflow_phase:"queued",stages:{scrape:stage(),cover:stage(),processing:stage(),publication:stage()},scrape_run_id:null,cover_run_id:null,processing_run_id:null,scrape_snapshot_id:"",ad_review:{status:"pending"},run_id:null,run_attempt:0,execution_generation:1,retry_requested_at:null,run_history:[],retry_at:null,reason:null,hf_progress:{completed:0,total:0},youtube_progress:{completed:0,total:0},created_at:now,updated_at:now};
}
function filteredRanking(){
 const term=$("rank-search").value.trim().toLocaleLowerCase(),category=$("rank-category").value;
 const items=rankingNovels.filter(n=>(!category||n.category===category)&&
  (!term||[n.title,n.author,n.latest_chapter].some(v=>String(v||"").toLocaleLowerCase().includes(term))));
 const key=$("rank-sort")?.value||"rank";
 return items.slice().sort((a,b)=>key==="rank"?(Number(a.rank)||999999)-(Number(b.rank)||999999):
  String(a[key]||"").localeCompare(String(b[key]||""),"zh-Hant",{numeric:true}));
}
function renderRanking(){
 const data=filteredRanking(),body=$("rank-body");body.replaceChildren();
 text($("rank-count"),"顯示 "+data.length+" 本／總計 "+rankingNovels.length+" 本；已選 "+rankingSelected.size+" 本");
 $("rank-copy").disabled=rankingSelected.size===0;
 if(!data.length){const tr=document.createElement("tr"),td=document.createElement("td");td.colSpan=6;td.className="empty";td.textContent=rankingNovels.length?"沒有符合條件的小說":"尚無可用排行資料";tr.append(td);body.append(tr);return;}
 for(const novel of data.slice(0,500)){
  const tr=document.createElement("tr"),url=novel.catalog_url;
  const pick=document.createElement("td"),check=document.createElement("input");check.type="checkbox";check.checked=rankingSelected.has(url);
  check.setAttribute("aria-label","選取 "+novel.title);
  check.addEventListener("change",()=>{if(check.checked)rankingSelected.add(url);else rankingSelected.delete(url);renderRanking();});
  pick.append(check);tr.append(pick);
  for(const value of [novel.rank,novel.title,novel.author,novel.category,novel.latest_chapter]){
   const td=document.createElement("td");td.textContent=value||"—";tr.append(td);
  }body.append(tr);
 }
}
async function loadRanking(){
 try{
  const res=await fetch("./full-novels.json",{cache:"no-store"});
  if(!res.ok)throw Error("HTTP "+res.status);
  const data=await res.json();
  if(!Array.isArray(data.novels))throw Error("排行資料格式不合法");
  rankingNovels=data.novels.filter(n=>n.catalog_url&&n.title&&/^https:\/\/69shuba\.com\/book\/\d+\/$/.test(n.catalog_url));
  const select=$("rank-category");select.replaceChildren();
  const opt=document.createElement("option");opt.value="";opt.textContent="全部分類";select.append(opt);
  for(const category of [...new Set(rankingNovels.map(n=>n.category).filter(Boolean))].sort()){
   const item=document.createElement("option");item.value=category;item.textContent=category;select.append(item);
  }
  renderRanking();
 }catch(e){rankingNovels=[];renderRanking();text($("rank-count"),"目前無法讀取完本排行："+e.message);}
}
function chosenRanking(){return rankingNovels.filter(n=>rankingSelected.has(n.catalog_url));}
async function copyRankingUrls(){
 const lines=chosenRanking().map(n=>n.catalog_url);
 if(!lines.length)throw Error("請先選取小說");
 await navigator.clipboard.writeText(lines.join("\n"));
 notice("已複製 "+lines.length+" 個小說網址");
}

function renderRuns(){const body=$("runs-body");body.replaceChildren();if(!latestRuns.length){const tr=document.createElement("tr");tr.innerHTML='<td colspan="4" class="empty">目前沒有 Actions 紀錄</td>';body.append(tr);return;}
 latestRuns.forEach(run=>{const tr=document.createElement("tr");let td=document.createElement("td");td.textContent=run.display_title||run.name;tr.append(td);td=document.createElement("td");td.textContent=dateLabel(run.created_at);tr.append(td);td=document.createElement("td");const badge=document.createElement("span");badge.className="status "+(run.conclusion==="success"?"done":run.conclusion==="failure"?"error":"running");badge.textContent=run.conclusion||run.status;td.append(badge);tr.append(td);td=document.createElement("td");const link=document.createElement("a");link.href=run.html_url;link.target="_blank";link.rel="noopener noreferrer";link.textContent="查看 Run #"+run.id;td.append(link);tr.append(td);body.append(tr);});
}
function pickerField(name){
 if(chapterPickerMode!=="edit")return $(name);
 const names={"start-chapter":"edit-start","end-chapter":"edit-end",
  "excluded":"edit-excluded","chapter-order":"edit-order",
  "title-overrides":"edit-titles","number-overrides":"edit-numbers",
  "renumber":"edit-renumber"};
 return $(names[name]||name);
}
function closeChapterPicker(){
 $("chapter-dialog").close();
 chapterPickerExcluded=null;chapterPickerOrder=null;chapterSelectedRows.clear();
 if(chapterPickerMode==="edit"){
  parsedCatalog=pickerOriginalCatalog;
  if(pickerOriginalDuplicateState){
   for(const [id,checked] of Object.entries(pickerOriginalDuplicateState))$(id).checked=checked;
  }
 }
 chapterPickerMode="create";
 pickerOriginalCatalog=null;pickerOriginalDuplicateState=null;
}
function setEditorCatalog(data,requestedUrl){
 const task=queueTasks().find(t=>t.task_id===editorTaskId);
 if(!task||!$("edit-dialog").open||task.catalog_url!==requestedUrl||data.requested_url!==requestedUrl)
  throw Error("目錄結果與目前編輯的小說不相符");
 if(!Number.isSafeInteger(data.total_chapters)||data.total_chapters<1||
    data.chapter_titles?.length!==data.total_chapters||data.chapter_parts?.length!==data.total_chapters)
  throw Error("目錄章節不完整，無法視覺化編輯");
 editorParsedCatalog=structuredClone(data);
 renderChapterRange(true);
 if(Number($("edit-end").value)>data.total_chapters)
  throw Error("已選章節超過最新目錄章數，請先確認章數變化");
 text($("edit-catalog-status"),"已載入完整目錄，共 "+data.total_chapters+" 章，可選章、編輯章名與重排。");
 return editorParsedCatalog;
}
function openEditorChapterPicker(){
 if(!editorParsedCatalog)throw Error("請先載入這本小說的完整目錄");
 if(chapterPickerMode!=="create"||$("chapter-dialog").open)throw Error("目前有其他選章視窗尚未關閉");
 chapterPickerMode="edit";
 pickerOriginalCatalog=parsedCatalog;
 pickerOriginalDuplicateState=Object.fromEntries(
  ["duplicate-number","duplicate-name","duplicate-pair"].map((id)=>[id,$(id).checked]));
 for(const key of ["number","name","pair"])
  $("duplicate-"+key).checked=$("edit-duplicate-"+key).checked;
 parsedCatalog=editorParsedCatalog;
 try{openChapterPicker("edit");}
 catch(e){closeChapterPicker();throw e;}
}
function currentChapterOverrides(){
 if(!parsedCatalog)return {};
 const end=parsedCatalog.total_chapters;
 return readOverrides(pickerField("number-overrides").value||"",1,end,true);
}
function analyzePickerDuplicates(){
 const parts=parsedCatalog?.chapter_parts||[];
 const overrides=currentChapterOverrides(),seenNumbers=new Map(),seenNames=new Map(),seenPairs=new Map(),matches=new Map();
 const useNumber=$("duplicate-number").checked,useName=$("duplicate-name").checked,usePair=$("duplicate-pair").checked;
 for(let i=0;i<parts.length;i++){
  const index=i+1,part=parts[i],num=overrides[String(index)]||String(part.n||""),name=String(part.c||"");
  const reason=[],parents=new Set(),pair=num+"\u0000"+name;
  if(useNumber&&num&&seenNumbers.has(num)){reason.push("章號相同");parents.add(seenNumbers.get(num));}
  if(useName&&name&&seenNames.has(name)){reason.push("章名相同");parents.add(seenNames.get(name));}
  if(usePair&&num&&name&&seenPairs.has(pair)){reason.push("章號＋章名相同");parents.add(seenPairs.get(pair));}
  if(parents.size)matches.set(index,{reason,parents:[...parents].sort((a,b)=>a-b)});
  if(useNumber&&num&&!seenNumbers.has(num))seenNumbers.set(num,index);
  if(useName&&name&&!seenNames.has(name))seenNames.set(name,index);
  if(usePair&&num&&name&&!seenPairs.has(pair))seenPairs.set(pair,index);
 }
 return matches;
}
function normalizedOrderValue(index){
 const p=parsedCatalog?.chapter_parts?.[index-1]||{},override=currentChapterOverrides()[String(index)];
 const value=String(override||p.n||"").trim();
 const numeric=/^\d+(?:\.\d+)?$/.test(value)?Number(value):null;
 return numeric!==null&&Number.isFinite(numeric)?numeric:null;
}
function sortPickerOrder(mode){
 if(!chapterPickerOrder)throw Error("尚未開啟章節視窗");
 if(mode==="original")chapterPickerOrder.sort((a,b)=>a-b);
 else{
  const keys=new Map(chapterPickerOrder.map(i=>[i,normalizedOrderValue(i)]));
  chapterPickerOrder.sort((a,b)=>{
   const x=keys.get(a),y=keys.get(b);
   if(x===null&&y===null)return 0;
   if(x===null)return 1;if(y===null)return -1;
   return x-y;
  });
 }
 renderChapterPicker();
}
function movePickerChapter(index,delta){
 if(!chapterPickerOrder)return;
 const at=chapterPickerOrder.indexOf(index),to=at+delta;
 if(at<0||to<0||to>=chapterPickerOrder.length)return;
 [chapterPickerOrder[at],chapterPickerOrder[to]]=[chapterPickerOrder[to],chapterPickerOrder[at]];
 renderChapterPicker();
}
function excludePickerDuplicates(){
 if(!chapterPickerExcluded)throw Error("尚未開啟章節視窗");
 const dup=analyzePickerDuplicates(),start=Number(pickerField("start-chapter").value),end=Number(pickerField("end-chapter").value);
 let count=0;
 for(const index of dup.keys())if(index>=start&&index<=end&&!chapterPickerExcluded.has(index)){chapterPickerExcluded.add(index);count++;}
 renderChapterPicker();notice("已排除 "+count+" 個重複章節；尚未寫入雲端");
}

function pickerDuplicateGroups(duplicates){
 const groups=new Set(duplicates.keys());
 for(const info of duplicates.values())for(const parent of info.parents)groups.add(parent);
 return groups;
}
function chapterEffectiveNumber(index){
 const parts=parsedCatalog?.chapter_parts?.[index-1]||{};
 return currentChapterOverrides()[String(index)]||String(parts.n||"");
}
function chapterDirectMatches(index){
 const parts=parsedCatalog?.chapter_parts||[],selected=parts[index-1]||{};
 const num=chapterEffectiveNumber(index),name=String(selected.c||"");
 const useNum=$("duplicate-number").checked,useName=$("duplicate-name").checked,usePair=$("duplicate-pair").checked;
 return parts.flatMap((p,other)=>{
  const otherIndex=other+1;if(otherIndex===index)return [];
  const number=chapterEffectiveNumber(otherIndex),comparison=String(p.c||"");
  const reasons=[];
  if(useNum&&num&&num===number)reasons.push("網站章節數正規化");
  if(useName&&name&&name===comparison)reasons.push("章節名稱（去除空白）");
  if(usePair&&num&&name&&num===number&&name===comparison)reasons.push("章號與章名同時符合");
  return reasons.length?[{index:otherIndex,reasons}]:[];
 });
}
function showChapterDuplicates(index){
 const parts=parsedCatalog.chapter_parts[index-1],matches=chapterDirectMatches(index);
 text($("chapter-duplicates-title"),"重複章節明細｜UUID "+index);
 text($("chapter-duplicates-status"),"當前章節："+parsedCatalog.chapter_titles[index-1]+"；直接符合 "+matches.length+" 筆（不串聯）");
 const box=$("chapter-duplicates-list");box.replaceChildren();
 for(const match of matches){
  const p=parsedCatalog.chapter_parts[match.index-1],row=document.createElement("p");
  row.textContent="UUID "+match.index+"｜正規化 "+chapterEffectiveNumber(match.index)+"｜原章號 "+(p.d||"—")+"｜"+p.name+"｜"+match.reasons.join("、");
  box.append(row);
 }
 if(!matches.length)text(box,"沒有直接符合的章節");
 $("chapter-duplicates-dialog").showModal();
}
function openChapterEdit(index){
 chapterEditingIndex=index;
 const parts=parsedCatalog.chapter_parts[index-1];
 text($("chapter-edit-uuid"),"網站 UUID "+index+"｜原始顯示章號："+(parts.d||"無")+"｜網頁目錄來源不可改");
 $("chapter-edit-name").value=parts.name||parsedCatalog.chapter_titles[index-1]||"";
 $("chapter-edit-number").value=currentChapterOverrides()[String(index)]||"";
 $("chapter-edit-dialog").showModal();
}
function saveChapterEdit(){
 const index=chapterEditingIndex;if(!index)throw Error("未選取章節");
 const name=$("chapter-edit-name").value.trim(),n=$("chapter-edit-number").value.trim();
 if(!name)throw Error("章節名稱不可空白");
 if(n&&!/^[1-9]\d*(?:\.\d+)?$/.test(n))throw Error("正規化章號必須為大於 0 的整數或小數");
 const parts=parsedCatalog.chapter_parts[index-1],full=[parts.d,name].filter(Boolean).join(" ");
 const titles=readOverrides(pickerField("title-overrides").value||"",1,parsedCatalog.total_chapters);
 const numbers=currentChapterOverrides();titles[String(index)]=full;
 if(n)numbers[String(index)]=n;else delete numbers[String(index)];
 pickerField("title-overrides").value=formatOverrides(titles);
 pickerField("number-overrides").value=formatOverrides(numbers);
 parsedCatalog.chapter_titles[index-1]=full;
 parts.name=name;parts.c=name.replace(/\s+/g,""); // same rule as normalize_chapter_name_for_comparison
 $("chapter-edit-dialog").close();chapterEditingIndex=null;renderChapterPicker();
}
function moveSelectedChapters(delta){
 const selected=chapterSelectedRows;if(!selected.size)throw Error("請先用多選欄勾選要移動的章節");
 if(delta<0){for(let i=1;i<chapterPickerOrder.length;i++)
  if(selected.has(chapterPickerOrder[i])&&!selected.has(chapterPickerOrder[i-1]))
   [chapterPickerOrder[i-1],chapterPickerOrder[i]]=[chapterPickerOrder[i],chapterPickerOrder[i-1]];
 }else{for(let i=chapterPickerOrder.length-2;i>=0;i--)
  if(selected.has(chapterPickerOrder[i])&&!selected.has(chapterPickerOrder[i+1]))
   [chapterPickerOrder[i+1],chapterPickerOrder[i]]=[chapterPickerOrder[i],chapterPickerOrder[i+1]];
 }
 pickerField("renumber").checked=true;renderChapterPicker();
}
function pickerMatchingIndices(){
 if(!parsedCatalog||!Array.isArray(parsedCatalog.chapter_titles))return [];
 const start=Number(pickerField("start-chapter").value),end=Number(pickerField("end-chapter").value),q=$("chapter-search").value.trim().toLowerCase();
 if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<1||end<start||end>parsedCatalog.total_chapters)throw Error("請先設定有效的章節範圍");
 const duplicateOnly=$("duplicate-only").checked,duplicate=duplicateOnly?analyzePickerDuplicates():null;
 return (chapterPickerOrder||[]).filter(i=>{
  if(!$("chapter-show-all").checked&&(i<start||i>end))return false;
  if(duplicateOnly&&!pickerDuplicateGroups(duplicate).has(i))return false;
  const title=String(parsedCatalog.chapter_titles[i-1]||"");
  const p=parsedCatalog.chapter_parts?.[i-1]||{};
  return !q||[title,i,p.d,p.n,p.name,chapterEffectiveNumber(i)].some(x=>String(x??"").toLowerCase().includes(q));
 });
}
function pickerStatus(matched){
 const start=Number(pickerField("start-chapter").value),end=Number(pickerField("end-chapter").value);
 const selected=(chapterPickerOrder||[]).filter(i=>i>=start&&i<=end&&!chapterPickerExcluded.has(i)).length;
 const duplicates=analyzePickerDuplicates().size;
 text($("chapter-picker-status"),"本次選定 "+selected+" / "+(end-start+1)+" 章；重複章節 "+duplicates+" 筆；符合搜尋 "+matched+" 章；多選移動 "+chapterSelectedRows.size+" 章");
}
function renderChapterPicker(){
 const matched=pickerMatchingIndices(),container=$("chapter-list"),duplicate=analyzePickerDuplicates();
 container.replaceChildren();
 const totalPages=Math.max(1,Math.ceil(matched.length/chapterPageSize));chapterPage=Math.min(chapterPage,totalPages-1);
 text($("chapter-page-label"),"第 "+(chapterPage+1)+" / "+totalPages+" 頁 · 共 "+matched.length+" 筆");
 $("chapter-prev").disabled=chapterPage<=0;$("chapter-next").disabled=chapterPage>=totalPages-1;
 for(const index of matched.slice(chapterPage*chapterPageSize,(chapterPage+1)*chapterPageSize)){
  const label=document.createElement("label");label.className="chapter-item";
  label.draggable=true;
  label.dataset.uuid=String(index);
  label.addEventListener("dragstart",event=>{
   if(!chapterSelectedRows.has(index)){chapterSelectedRows.clear();chapterSelectedRows.add(index);}
   event.dataTransfer.setData("text/plain",String(index));event.dataTransfer.effectAllowed="move";
  });
  label.addEventListener("dragover",event=>{event.preventDefault();event.dataTransfer.dropEffect="move";});
  label.addEventListener("drop",event=>{
   event.preventDefault();
   const moving=chapterPickerOrder.filter(uuid=>chapterSelectedRows.has(uuid));
   if(!moving.length||moving.includes(index))return;
   const remaining=chapterPickerOrder.filter(uuid=>!chapterSelectedRows.has(uuid));
   const targetAt=remaining.indexOf(index);
   if(targetAt<0)return;
   chapterPickerOrder=remaining.slice(0,targetAt).concat(moving,remaining.slice(targetAt));
   pickerField("renumber").checked=true;
   renderChapterPicker();
  });
  const multi=document.createElement("input");multi.type="checkbox";multi.checked=chapterSelectedRows.has(index);
 multi.setAttribute("aria-label","多選 UUID "+index);
 multi.addEventListener("change",()=>{if(multi.checked)chapterSelectedRows.add(index);else chapterSelectedRows.delete(index);pickerStatus(matched.length);});
 const check=document.createElement("input");check.type="checkbox";check.checked=!chapterPickerExcluded.has(index);
 check.disabled=index<Number(pickerField("start-chapter").value)||index>Number(pickerField("end-chapter").value);
 check.setAttribute("aria-label","製作 UUID "+index);
  const span=document.createElement("span");
 const parts=parsedCatalog.chapter_parts?.[index-1]||{},sourceNum=parts.d||"—";
 const orderNumber=chapterPickerOrder.filter(x=>x>=Number(pickerField("start-chapter").value)&&x<=Number(pickerField("end-chapter").value)&&!chapterPickerExcluded.has(x)).indexOf(index)+1;
 span.textContent="UUID "+index+"｜編號 "+(orderNumber||"—")+"｜正規化 "+(chapterEffectiveNumber(index)||"—")+"｜原章號 "+sourceNum+"｜"+(parts.name||parsedCatalog.chapter_titles[index-1]||"");
  const match=duplicate.get(index);
  if(match){const small=document.createElement("small");small.className="duplicate-reason";
    small.textContent="重複："+match.reason.join("、")+"；前一筆 UUID "+match.parents.join("、");span.append(small);}
  const move=document.createElement("span");move.className="chapter-reorder";
  for(const [delta,word] of [[-1,"↑"],[1,"↓"]]){
   const b=document.createElement("button");b.type="button";b.className="secondary";b.textContent=word;
   b.setAttribute("aria-label","第"+index+"章"+(delta<0?"上移":"下移"));
   b.addEventListener("click",()=>movePickerChapter(index,delta));move.append(b);
  }
  check.addEventListener("change",()=>{
   if(check.checked)chapterPickerExcluded.delete(index);else chapterPickerExcluded.add(index);
   pickerStatus(matched.length);
  });
  const edit=document.createElement("button");edit.type="button";edit.className="secondary";edit.textContent="編輯";edit.addEventListener("click",()=>openChapterEdit(index));move.append(edit);
  const details=document.createElement("button");details.type="button";details.className="secondary";details.textContent="重複明細";details.disabled=!chapterDirectMatches(index).length;details.addEventListener("click",()=>showChapterDuplicates(index));move.append(details);
  label.append(multi,check,span,move);container.append(label);
 }
 pickerStatus(matched.length);
}
function openChapterPicker(mode="create"){
 if(mode!==chapterPickerMode)throw Error("選章器的編輯模式不一致");
 if(!parsedCatalog||!Array.isArray(parsedCatalog.chapter_titles)||parsedCatalog.chapter_titles.length!==parsedCatalog.total_chapters)
  throw Error("完整目錄尚未載入，請重新解析目錄");
 const start=Number(pickerField("start-chapter").value),end=Number(pickerField("end-chapter").value);
 chapterPickerExcluded=new Set(excludedNumbers(pickerField("excluded").value,start,end));
 const orderText=pickerField("chapter-order").value.trim();
 const wholeBook=Array.from({length:parsedCatalog.total_chapters},(_,i)=>i+1);
 const selectedOrder=orderText?readOrder(orderText,start,end,[...chapterPickerExcluded]):[];
 chapterPickerOrder=selectedOrder.concat(wholeBook.filter(i=>!selectedOrder.includes(i)));
 chapterSelectedRows.clear();chapterPage=0;
 $("chapter-show-all").checked=true;$("chapter-search").value="";renderChapterPicker();$("chapter-dialog").showModal();
}
function pickerBulk(mode){
 if(!chapterPickerExcluded)throw Error("尚未開啟選章視窗");
 const start=Number(pickerField("start-chapter").value),end=Number(pickerField("end-chapter").value);
 for(const i of pickerMatchingIndices()){
  if(i<start||i>end)continue;
  if(mode==="none")chapterPickerExcluded.add(i);
  else if(mode==="all")chapterPickerExcluded.delete(i);
  else if(chapterPickerExcluded.has(i))chapterPickerExcluded.delete(i);
  else chapterPickerExcluded.add(i);
 }
 renderChapterPicker();
}
function saveChapterPicker(){
 if(!chapterPickerExcluded)throw Error("尚未開啟選章視窗");
 pickerField("excluded").value=[...chapterPickerExcluded].sort((a,b)=>a-b).join(",");
 const start=Number(pickerField("start-chapter").value),end=Number(pickerField("end-chapter").value);
 const result=chapterPickerOrder.filter(i=>i>=start&&i<=end&&!chapterPickerExcluded.has(i));
 const expected=Array.from({length:end-start+1},(_,i)=>i+start).filter(i=>!chapterPickerExcluded.has(i));
 pickerField("chapter-order").value=result.every((n,i)=>n===expected[i])?"":result.join(",");
 pickerField("renumber").checked=true;
 if(chapterPickerMode==="edit"){
  for(const key of ["number","name","pair"])
   $("edit-duplicate-"+key).checked=$("duplicate-"+key).checked;
 }
 const message=chapterPickerMode==="edit"?
  "章節選擇已套用至目前小說編輯表單；按「儲存任務」才會提交 GitHub。":
  "章節選擇已套用到排除清單；加入佇列前仍可調整";
 const edited=chapterPickerMode==="edit";
 closeChapterPicker();
 renderChapterRange(edited);
 notice(message);
}
function taipeiPreset(days,hours){
 const parts=Object.fromEntries(new Intl.DateTimeFormat("en-US",{timeZone:"Asia/Taipei",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date()).filter(x=>x.type!=="literal").map(x=>[x.type,Number(x.value)]));
 const iso=new Date(Date.UTC(parts.year,parts.month-1,parts.day+Number(days))).toISOString().slice(0,10);
 return iso+"T"+hours;
}
function renderPublish(){
 window.audioInvalidateDispatchPreview?.();
 const scheduled=$("publish-scheduled").checked;$("publish-schedule").classList.toggle("hidden",!scheduled);
 const when=$("publish-at").value;
 if(!scheduled){text($("publish-preview"),"立即公開：上傳成功後公開");return;}
 if(!when){text($("publish-preview"),"尚未選擇公開時間");return;}
 const date=new Date(when+":00+08:00"),past=Number.isNaN(date.getTime())||date.getTime()<=Date.now();
 text($("publish-preview"),past?"排定時間已過：上傳成功後依策略 A 立即公開":"預定台灣時間 "+when.replace("T"," ")+" 公開（所有 Parts 同步）");
}
function setPublishPreset(day,hours){
 $("publish-scheduled").checked=true;$("publish-at").value=taipeiPreset(day,hours);renderPublish();
}

function switchTab(which){
 document.querySelectorAll(".tab").forEach(e=>e.classList.toggle("active",e.id===which));
 document.querySelectorAll(".nav").forEach(e=>e.classList.toggle("active",e.dataset.tab===which));
 const headings={overview:["製作總覽","同步 GitHub 雲端佇列與製作進度"],create:["新增小說","支援九個來源，透過雲端解析章節與排程"],runs:["製作紀錄","GitHub Actions 即時執行狀態"]};
 text($("page-title"),headings[which][0]);text($("page-subtitle"),headings[which][1]);
}
function bind(id,event,fn){const el=$(id);if(el)el.addEventListener(event,e=>Promise.resolve().then(()=>fn(e)).catch(err=>notice(err.message,"error")));}
document.addEventListener("DOMContentLoaded",()=>{
 const select=$("source");SOURCES.forEach(s=>{const opt=document.createElement("option");opt.value=s.id;opt.textContent=s.name;select.append(opt);});
 document.querySelectorAll(".nav").forEach(b=>b.addEventListener("click",()=>switchTab(b.dataset.tab)));
 // No PAT or login in the browser. Mutations use the site command service.
 window.audioZipReview?.bindSample(request);
 bind("refresh-btn","click",refresh);bind("dispatch-btn","click",window.triggerDispatcher);bind("book-form","submit",window.submitBook);
 bind("batch-btn","click",window.batchAdd);bind("parse-btn","click",window.parseCatalog);bind("refresh-catalog-btn","click",()=>window.parseCatalog(true));
 bind("edit-form","submit",window.saveEditor);bind("review-form","submit",window.saveReview);
 bind("open-chapter-picker","click",()=>openChapterPicker("create"));
 bind("edit-load-catalog","click",window.loadEditCatalog);
 bind("chapter-search","input",()=>{chapterPage=0;renderChapterPicker();});
 bind("chapter-show-all","change",()=>{chapterPage=0;renderChapterPicker();});
 bind("chapter-prev","click",()=>{chapterPage--;renderChapterPicker();});
 bind("chapter-next","click",()=>{chapterPage++;renderChapterPicker();});
 bind("chapter-list","keydown",event=>{
  if((event.ctrlKey||event.metaKey)&&event.key==="ArrowUp"){
   event.preventDefault();moveSelectedChapters(-1);
  }else if((event.ctrlKey||event.metaKey)&&event.key==="ArrowDown"){
   event.preventDefault();moveSelectedChapters(1);
  }else if(event.key===" "&&event.target.closest(".chapter-item")){
   event.preventDefault();
   const row=event.target.closest(".chapter-item"),uuid=Number(row.dataset.uuid);
   if(chapterSelectedRows.has(uuid))chapterSelectedRows.delete(uuid);
   else chapterSelectedRows.add(uuid);
   renderChapterPicker();
  }
 });
 bind("chapter-move-up","click",()=>moveSelectedChapters(-1));
 bind("chapter-move-down","click",()=>moveSelectedChapters(1));
 bind("chapter-edit-cancel","click",()=>{$("chapter-edit-dialog").close();chapterEditingIndex=null;});
 bind("chapter-edit-save","click",saveChapterEdit);
 bind("chapter-duplicates-close","click",()=>$("chapter-duplicates-dialog").close());
 for(const id of ["duplicate-number","duplicate-name","duplicate-pair","duplicate-only"])bind(id,"change",()=>{
  if(!["duplicate-number","duplicate-name","duplicate-pair"].some(x=>$(x).checked)){
   $(id).checked=true;throw Error("至少需要一個重複判斷條件");
  }chapterPage=0;renderChapterPicker();
 });
 bind("chapter-all","click",()=>pickerBulk("all"));bind("chapter-none","click",()=>pickerBulk("none"));bind("chapter-invert","click",()=>pickerBulk("invert"));
 bind("chapter-picker-save","click",saveChapterPicker);
 bind("chapter-picker-cancel","click",closeChapterPicker);
 bind("chapter-exclude-duplicates","click",excludePickerDuplicates);
 bind("chapter-sort-number","click",()=>sortPickerOrder("number"));bind("chapter-sort-original","click",()=>sortPickerOrder("original"));
 for(const id of ["duplicate-number","duplicate-name","duplicate-pair","duplicate-only"])bind(id,"change",renderChapterPicker);
 bind("post-evidence-open","click",()=>{
  const details=$("audio-part-inspection");if(!details)return;details.open=true;details.querySelector("summary")?.focus();
 });
 bind("local-film-toggle","click",toggleLocalFilm);
 bind("progress-close","click",()=>$("progress-dialog").close());
 bind("progress-refresh-now","click",()=>pollProgressNow(true));
 $("progress-dialog").addEventListener("close",()=>{
  progressGeneration++;progressTaskId=null;localFilmIdentity="";closeLocalFilm();window.audioZipReview?.sync(null);
  if(progressTimer!==null){clearTimeout(progressTimer);progressTimer=null;}
 });bind("edit-cancel","click",()=>{$("edit-dialog").close();editorTaskId=null;});bind("review-cancel","click",()=>{$("review-dialog").close();reviewTaskId=null;});
 bind("publish-immediate","change",renderPublish);bind("publish-scheduled","change",renderPublish);
 bind("publish-at","change",renderPublish);
 document.querySelectorAll("[data-publish-day]").forEach(b=>b.addEventListener("click",()=>setPublishPreset(Number(b.dataset.publishDay),b.dataset.publishHour)));
 renderPublish();
 // Desktop GUI periodically synchronizes the queue without a manual click.
 // Use the public state JSON instead of unauthenticated REST API calls every 45s.
 setInterval(()=>{void syncOverviewQueue();},45000);
 document.addEventListener("visibilitychange",()=>{
  if(!document.hidden)void syncOverviewQueue();
 });
 bind("gui-queue-pending-tab","click",()=>setQueueView("pending"));bind("gui-queue-completed-tab","click",()=>setQueueView("completed"));
 bind("queue-all","change",()=>{const on=$("queue-all").checked;setQueueView("pending");selectedPending=new Set(on?queueTasks().map(t=>t.task_id):[]);renderQueue();});
 bind("rank-search","input",renderRanking);bind("rank-category","change",renderRanking);
 bind("rank-select-all","click",()=>{for(const n of filteredRanking())rankingSelected.add(n.catalog_url);renderRanking();});
 bind("rank-select-none","click",()=>{rankingSelected.clear();renderRanking();});
 bind("rank-select-invert","click",()=>{for(const n of filteredRanking()){
  if(rankingSelected.has(n.catalog_url))rankingSelected.delete(n.catalog_url);
  else rankingSelected.add(n.catalog_url);
 }renderRanking();});
 bind("rank-sort","change",renderRanking);
 bind("queue-invert","click",()=>{for(const t of queueTasks()){
  if(selectedPending.has(t.task_id))selectedPending.delete(t.task_id);
  else selectedPending.add(t.task_id);
 }renderQueue();});
 bind("queue-clear","click",()=>{selectedPending.clear();renderQueue();});
 const requireOne=()=>{let t=selectedTask();if(!t&&selectedPending.size===0&&selectedCompleted.size===0&&queueTasks().length===1&&!$("gui-pending-pane").classList.contains("hidden")){t=queueTasks()[0];selectedPending.add(t.task_id);updateBatchStatus();}if(!t)throw Error("請先選取一本小說");return t;};
 bind("selected-task-progress","click",()=>showProgress(requireOne().task_id));
 bind("gui-cover-review","click",()=>window.openReview(requireOne().task_id,"cover"));
 bind("gui-text-review","click",()=>window.openReview(requireOne().task_id,"text"));
 bind("gui-start-processing","click",async()=>{const t=requireOne();if(t.status!=="waiting_review"||t.workflow_phase!=="preflight")throw Error("目前任務狀態無法開始第二階段後製");const check=productionPreflight(t);if(check.state==="materials")throw Error(check.detail);if(check.state!=="ready"){window.openReview(t.task_id,"text");return;}return window.audioIssueAction("review",{task_id:t.task_id,start_only:true},"開始第二階段後製");});
 bind("gui-requeue","click",()=>{const t=requireOne();if(live(t))throw Error("請先取消正在執行的 Run");if(t.status==="completed")throw Error("請先將已完成作品移回佇列");return window.requeueTask(t.task_id);});
 bind("gui-cancel-run","click",()=>window.cancelRunningTask(requireOne().task_id));
 bind("gui-batch-add","click",()=>{switchTab("create");$("batch-urls").scrollIntoView({block:"center"});$("batch-urls").focus();});
 bind("selected-task-edit","click",()=>{const t=requireOne();if(!canEditTask(t))throw Error("此任務目前無法編輯，請先取消 Run 或重新排程");return openEditor(t.task_id);});
 bind("book-form-reset","click",resetCreateForm);
 bind("rank-copy","click",copyRankingUrls);
 loadRanking();
 for(const edit of [false,true])for(const id of chapterRangeFields(edit))bind(id,"input",()=>renderChapterRange(edit));
 for(const edit of [false,true])bind(edit?"edit-range-repair":"book-range-repair","click",()=>{
  const option=$(edit?"edit-renumber":"renumber");option.checked=true;renderChapterRange(edit);option.focus();
 });
 bind("catalog-url","input",()=>{parsedCatalog=null;$("catalog-preview").classList.add("hidden");$("chapter-selection-tools").classList.add("hidden");renderChapterRange();});
 renderChapterRange();
 refresh();
});
