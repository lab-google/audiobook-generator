// A guided route through the same queue, review, progress and command handlers.
// No second queue and no optimistic success: external jobs still need receipts.
(() => {
  const el = id => document.getElementById(id);
  const done = () => Array.isArray(queue?.completed) ? queue.completed : [];
  function next(t, count) {
    if (count > 1) return ["已選多本作品", "下方批次操作仍可使用；在上方選一本，可看它自己的下一步。", "選擇一本作品", "choose"];
    if (!t) return ["從一本書開始", "有來源網址就能先預覽目錄，還不會啟動製作。", "新增一本小說", "new"];
    if (t.status === "completed") {
      const yt = t.youtube_progress || {};
      const receipt = Number(yt.total)>0 ? `YouTube 佇列紀錄：${Number(yt.completed)||0}/${yt.total}。` : "沒有 YouTube 上傳計數。";
      return ["核對成片與上傳紀錄", receipt+"先查看影片與字幕可核對到哪一步；佇列完成不代表檔案已取回、影片已公開或已加入資訊卡。", "查看影片與字幕", "outputs"];
    }
    const recovery=recoveryWindow(t);
    if(recovery&&recovery.kind!=="manual"){
      return [recovery.label,recovery.detail,"查看續作進度","progress"];
    }
    const failed = Object.entries(t.stages || {}).find(([,s]) => s?.status === "failed");
    if (failed || ["failed","needs_attention","stopped"].includes(t.status)) {
      const name = {cover:"封面",scrape:"原稿",processing:"後製"}[failed?.[0]];
      const reason = failed?.[1]?.failure_detail || failed?.[1]?.reason || t.reason;
      return [name ? name+"需要處理" : "這本書需要處理", String(reason || "目前沒有詳細錯誤；請開啟進度核對最後一個 Run。"), "檢查原因與進度", "progress"];
    }
    if (t.status === "waiting_review" && t.workflow_phase === "preflight") {
      const check=productionPreflight(t);
      if(check.state==="materials")return ["素材尚未備妥",check.detail,"查看製作進度","progress"];
      if(check.state==="stale")return ["審核版本需要更新",check.detail,"重新核對文字審核","review"];
      if(check.state==="unchecked")return ["朗讀文字尚未審核",check.detail,"開啟文字審核","review"];
      return ["素材和文字已審核",check.detail,"確認啟動後製","start"];
    }
    if (t.status === "paused") return ["這本書已暫停", "檢查章節與設定；此步不會恢復排程。", "查看章節設定", "edit"];
    return [statusName(t.status), "查看素材、後製和上傳各階段目前的紀錄。", "查看製作進度", "progress"];
  }
  function syncTasks() {
    const select=el("guide-book"); if (!select) return;
    const count=queueTasks().length+done().length;
    const placeholder=!queue?(queueLoadProblem?"讀取失敗，尚未取得作品":"正在讀取作品…"):(count?"選擇一本作品":"目前沒有作品");
    const options=[new Option(placeholder,"")];
    select.disabled=!queue || !count;
    for(const t of [...queueTasks(), ...done()]) options.push(new Option(`${t.book_title || "待解析"} · ${statusName(t.status)}`,t.task_id));
    select.replaceChildren(...options);
  }
  function state(){return next(selectedTask(), selectedPending.size+selectedCompleted.size);}
  function syncSelection(){
    if(!el("guide-book")) return;
    el("guide-book").value=selectedTask()?.task_id || "";
    const [phase,advice,label]=state();
    el("guide-phase").textContent=phase; el("guide-advice").textContent=advice; el("guide-next").textContent=label;
    const t=selectedTask(), failed=t&&["needs_attention","failed","stopped","interrupted","waiting_retry"].includes(t.status);
    const diagnose=failed&&t.workflow_phase==="processing"&&t.stages?.scrape?.status==="completed"&&
     Number.isSafeInteger(Number(t.scrape_run_id))&&Number(t.scrape_run_id)>0;
    el("guide-check-text").hidden=!diagnose;
    if(diagnose)el("guide-advice").textContent=advice.replace(/[。！？]+$/u,"")+"。如果執行紀錄指出清理後文字不足，先比對原稿與清理預覽；不要不改文字就重跑。";
  }
  window.audioProductionGuide={syncTasks,syncSelection};
  document.addEventListener("DOMContentLoaded",()=>{
    syncTasks();syncSelection();
    el("guide-book").addEventListener("change",()=>{
      const id=el("guide-book").value;
      const completed=done().some(t=>t.task_id===id);
      selectedPending.clear();selectedCompleted.clear();
      if(id)(completed?selectedCompleted:selectedPending).add(id);
      setQueueView(completed?"completed":"pending");
    });
    el("guide-check-text").addEventListener("click",()=>{
      const t=selectedTask();
      if(!t||el("guide-check-text").hidden)return;
      window.openReview(t.task_id,"text");
      el("gui-text-raw-tab").click();
    });
    el("guide-next").addEventListener("click",()=>{
      const target=state()[3], task=selectedTask();
      if(target==="new"){switchTab("create");el("catalog-url").focus();return;}
      if(target==="choose"){el("guide-book").focus();return;}
      if(target==="outputs"&&task){window.audioOpenOutputReview(task.task_id);return;}
      if(target==="start" && !window.confirm(`開始《${task.book_title || "這本書"}》的第二階段後製？雲端會依此作品既有設定製作影片及處理上傳。`))return;
      el({progress:"selected-task-progress",review:"gui-text-review",start:"gui-start-processing",edit:"selected-task-edit"}[target]).click();
    });
  });
})();
