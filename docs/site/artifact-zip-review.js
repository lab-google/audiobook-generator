"use strict";
(function(root){
 const limit=64*1024*1024;
 const runId=value=>(typeof value==="number"||typeof value==="string")&&/^[1-9]\d{0,15}$/.test(String(value))&&
  Number.isSafeInteger(Number(value))?String(value):"";
 const sha=value=>typeof value==="string"&&/^[0-9a-f]{40}$/i.test(value)?value.toLowerCase():"";
 const digest=value=>typeof value==="string"&&/^sha256:[0-9a-f]{64}$/i.test(value)?value.slice(7).toLowerCase():"";
 function kind(name){
  if(name==="final-merge"||/^merge-result-\d+$/.test(name))return "合併比對資料或字幕";
  if(/^(?:mp4|video|manifest)-worker-\d+$/.test(name))return "逐章工作機附件";
  if(name==="prepared-plan")return "分部計畫";
  return "附件";
 }
 function buildReferences(artifacts,jobData,currentRun,now=Date.now()){
  const desired=runId(currentRun);
  const fail=(reason)=>({refs:[],reason});
  if(!desired||!Array.isArray(artifacts?.artifacts)||!Array.isArray(jobData?.jobs))return fail("尚未確認後製 Run 或附件的目前資料。");
  const jobs=jobData.jobs, rows=artifacts.artifacts;
  if(jobData.total_count!==jobs.length||artifacts.total_count!==rows.length||jobs.length>100||rows.length>100)
   return fail("目前的 Job 或附件清單不完整，先不核對本機 ZIP。");
  const head=sha(jobs[0]?.head_sha);
  if(!head||!jobs.length||jobs.some(job=>!job||runId(job.run_id)!==desired||sha(job.head_sha)!==head||
      job.run_attempt!==1||job.status!=="completed"||!["success","skipped"].includes(job.conclusion))||
      !jobs.some(job=>job.conclusion==="success"))
   return fail("只有來源與初次執行的工作步驟都能確認時才核對；未完成、重跑或歸屬不明的附件不會被判成相符。");
  const counts=new Map();
  for(const item of rows){const id=runId(item?.id);if(id)counts.set(id,(counts.get(id)||0)+1);}
  const refs=[];
  for(const item of rows){
   const id=runId(item?.id),hash=digest(item?.digest),size=item?.size_in_bytes,expires=Date.parse(item?.expires_at||"");
   if(!id||counts.get(id)!==1||!hash||item.expired!==false||!Number.isFinite(expires)||expires<=now||
     runId(item.workflow_run?.id)!==desired||sha(item.workflow_run?.head_sha)!==head||
     !Number.isSafeInteger(size)||size<4||size>limit)continue;
   refs.push({id,run:desired,digest:hash,size,expires,kind:kind(typeof item.name==="string"?item.name:"")});
  }
  refs.sort((a,b)=>Number(a.id)-Number(b.id));
  return refs.length?{refs,reason:"僅可核對屬於這次已確認後製的原始附件；支援 64 MiB 以內的 ZIP，不接受另打包的匯出 ZIP。"}:
   fail("沒有符合這次 Run、檔案雜湊、有效期限及 64 MiB 限制的原始附件可核對。");
 }
 if(typeof module!=="undefined"&&module.exports){module.exports={buildReferences};return;}
 if(!root.document)return;
 const $=id=>root.document.getElementById(id);
 let owner="",run="",refs=[],snapshot="",mounted=null;
 function closeFrame(){
  mounted=null;
  const host=$("archive-proof-host");host.replaceChildren();host.hidden=true;
  const button=$("archive-proof-open");button.setAttribute("aria-expanded","false");
  button.textContent="核對這個本機 ZIP";
 }
 function clear(message){
  refs=[];snapshot="";closeFrame();
  $("archive-proof-choice").replaceChildren();
  $("archive-proof-choices").hidden=true;
  $("archive-proof-note").textContent=message;
 }
 function taskIdentity(task){
  return task?.task_id?JSON.stringify([task.task_id,task.book_profile_id||"",runId(task.processing_run_id)]):"";
 }
 function sync(task){
  const nextRun=runId(task?.processing_run_id);
  const identity=taskIdentity(task);
  if(owner===identity)return;
  owner=identity;run=nextRun;
  clear(run?"等待本次 Run 的附件清單。":"尚未確認後製 Run，不能核對本機附件。");
 }
 function update(state,result,currentRun,jobs,observedTask){
  if(!owner||owner!==taskIdentity(observedTask)||!run||run!==runId(currentRun))return;
  if(state==="loading"){
   // An in-flight read of the same selection must not empty an already opened local proof.
   if(!refs.length)$("archive-proof-note").textContent="正在讀取本次 Run 與附件清單…";
   return;
  }
  if(state!=="listed"){clear("這次 Run 的附件暫時無法確認，沒有核對本機 ZIP。");return;}
  const value=buildReferences(result,jobs,run);
  const nextSnapshot=JSON.stringify(value.refs);
  if(value.refs.length&&nextSnapshot===snapshot)return;
  clear(value.reason);
  if(!value.refs.length)return;
  snapshot=nextSnapshot;refs=value.refs;
  const select=$("archive-proof-choice");
  for(const ref of refs){
   const option=root.document.createElement("option");
   option.value=ref.id;option.textContent=ref.kind+"｜附件 #"+ref.id+"（"+(ref.size/1024/1024).toFixed(2)+" MiB）";
   select.append(option);
  }
  $("archive-proof-choices").hidden=false;
 }
 function toggle(){
  if(mounted){closeFrame();return;}
  const ref=refs.find(item=>item.id===$("archive-proof-choice").value);
  if(!ref||!owner||ref.run!==run||!$("progress-dialog").open)return;
  if(ref.expires<=Date.now()){clear("附件已過有效期限：請重新整理工作步驟取得最新狀態。");return;}
  const frame=root.document.createElement("iframe"),host=$("archive-proof-host");
  const knownOwner=owner, knownSnapshot=snapshot;
  frame.title="本機 Actions ZIP 核對（不會上傳）";
  frame.setAttribute("sandbox","allow-scripts");frame.referrerPolicy="no-referrer";
  frame.addEventListener("load",()=>{
   if(frame!==mounted||owner!==knownOwner||snapshot!==knownSnapshot||!$("progress-dialog").open)return;
   frame.contentWindow.postMessage({type:"audio-artifact-reference-v1",reference:ref},"*");
  },{once:true});
  frame.src="./artifact-zip-verifier.html?v=20261220-local-proof";
  mounted=frame;host.replaceChildren(frame);host.hidden=false;
  const button=$("archive-proof-open");button.setAttribute("aria-expanded","true");button.textContent="關閉並清除本機 ZIP";
 }
 root.audioZipReview={sync,update};
 root.document.addEventListener("DOMContentLoaded",()=>{
  $("archive-proof-choice").addEventListener("change",closeFrame);
  $("archive-proof-open").addEventListener("click",toggle);
 });
})(typeof window!=="undefined"?window:globalThis);
