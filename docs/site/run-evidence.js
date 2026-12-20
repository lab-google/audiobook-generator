"use strict";
(function(root){
 const id=value=>(typeof value==="number"||typeof value==="string")&&
  /^[1-9]\d{0,15}$/.test(String(value))&&Number.isSafeInteger(Number(value))?String(value):"";
 const key=task=>id(task?.processing_run_id)&&typeof task?.task_id==="string"?
  JSON.stringify([task.task_id,id(task.processing_run_id)]):"";
 const empty=(kind,runId="")=>({kind,runId,attempt:null});
 const active=new Set(["queued","running"]);
 const terminal=new Set(["failed","success","cancelled","other-completed"]);
 function evaluate(task,response){
  const expected=id(task?.processing_run_id),owner=task?.task_id;
  if(!expected||!owner)return empty("unbound");
  const name=response?.display_title;
  // Text-scrape shares the same workflow with production. The producer adds
  // a phase prefix and the final queue task ID to the run name; require both.
  if(id(response?.id)!==expected||response?.event!=="workflow_dispatch"||
     response.path!==".github/workflows/audiobook.yml"||
     typeof name!=="string"||!/^【後製(?:上傳|續傳)】/.test(name)||name.split("｜").at(-1)!==owner)
   return empty("unverified",expected);
  const attempt=Number.isSafeInteger(response.run_attempt)&&response.run_attempt>0?response.run_attempt:null;
  const answer=kind=>({kind,runId:expected,attempt});
  // The user previously used master. This genuinely successful historical
  // Run is useful evidence about the past, not a current production result.
  if(response.head_branch!=="main"){
   return response.head_branch==="master"&&response.status==="completed"&&response.conclusion==="success"?
    answer("historical-success"):empty("unverified",expected);
  }
  if(response.status==="in_progress")return answer("running");
  if(["queued","waiting","requested","pending"].includes(response.status))return answer("queued");
  if(response.status!=="completed"||!response.conclusion)return answer("unverified");
  if(response.conclusion==="success")return answer("success");
  if(["cancelled","canceled"].includes(response.conclusion))return answer("cancelled");
  if(["failure","timed_out","action_required","startup_failure","stale"].includes(response.conclusion))return answer("failed");
  return answer("other-completed");
 }
 function receipt(task,matched){
  const expected=id(task?.processing_run_id);
  if(!expected)return "後製 Run：尚未確認；原稿或封面的 Run 不代表影片已開始。";
  if(!matched||matched.runId!==expected)
   return "後製 Run #"+expected+"：先讀取這筆後製的執行狀態，不用最近紀錄猜測。";
  const labels={
   queued:"GitHub 確認等待執行",running:"GitHub 確認正在執行",
   failed:"GitHub 確認已結束，未成功",success:"GitHub 確認成功結束（不代表影片或上傳已驗證）",
   "historical-success":"GitHub 確認舊 master 分支成功（不是目前 MAIN 的後製證據）",
   cancelled:"GitHub 確認已取消", "other-completed":"GitHub 確認已結束，未確認成品",
   unavailable:"暫時無法直接讀取；不能判定仍在執行或已完成",
   unverified:"紀錄來源、階段或結論未確認；不引用為後製結果"
  };
  return "後製 Run #"+expected+"："+(labels[matched.kind]||"正在讀取這筆執行資料")+
   (matched.attempt?"，第 "+matched.attempt+" 次執行":"")+"。";
 }
 function attachmentState(state,matched){
  if(state==="no-run")return state;
  return active.has(matched?.kind)?"pending-run":state;
 }
 const api={id,key,evaluate,receipt,attachmentState,terminal,empty};
 if(typeof module!=="undefined"&&module.exports)module.exports=api;
 else root.audioRunEvidence=api;
})(globalThis);
