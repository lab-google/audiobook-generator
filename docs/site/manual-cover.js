"use strict";
(function(){
 let currentTaskId=null,draftBook=null,blob=null,uploadedKey=null,selection=0;
 let sourceBitmap=null,encoding=0,encodeTimer=0,submitting=false;
 const previews=new Map();
 window.audioManualCoverPreview=id=>previews.get(id)||null;
 function publish(id,image,status){
  if(!id)return;
  const prior=previews.get(id);
  if(prior?.url&&prior.image!==image)URL.revokeObjectURL(prior.url);
  const url=prior?.image===image?prior.url:URL.createObjectURL(image);
  previews.set(id,{image,url,status});
  window.audioShowManualCoverPreview?.(id,url,status);
 }
 window.audioReadManualCover=async function(task){
  const response=await fetch("https://raw.githubusercontent.com/lab-google/audiobook-generator/automation-state/audiobook-book-profiles.json?_="+Date.now(),{cache:"no-store"});
  if(!response.ok)return null;
  const json=await response.json();
  const book=json.books?.[task.book_profile_id]||Object.values(json.books||{}).find(b=>b.catalog_url===task.catalog_url);
  const entry=book?.manual_cover||{};
  if(entry.provider!=="github"||entry.repo!=="lab-google/audiobook-generator"||!["automation-state","main"].includes(entry.branch)||!new RegExp("^manual-covers/[A-Za-z0-9_-]+/master_cover[.]jpg$").test(entry.remote_path))return null;
  const image=await fetch("https://raw.githubusercontent.com/"+entry.repo+"/"+entry.branch+"/"+entry.remote_path+"?_="+Date.now(),{cache:"no-store"});
  if(!image.ok)throw Error("已儲存封面無法讀取（HTTP "+image.status+"）");
  const bytes=await image.arrayBuffer();
  if(entry.sha256&&crypto.subtle){const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),x=>x.toString(16).padStart(2,"0")).join("");if(hash!==entry.sha256)throw Error("封面 SHA-256 不一致");}
  return new Blob([bytes],{type:"image/jpeg"});
 };
 window.addEventListener("audio-operation-result",async e=>{
  const {id,op,data,state}=e.detail||{};if(op!=="manual_cover"||!data?.task_id)return;
  const taskId=data.task_id,prior=previews.get(taskId);if(!prior||prior.request!==id)return;
  if(state.status==="failed"){publish(taskId,prior.image,"封面已上傳，但正式儲存失敗："+(state.error||"請重試"));return;}
  if(state.status==="completed"){
   try{const task=queueTasks().find(t=>t.task_id===taskId);const saved=task&&await window.audioReadManualCover(task);if(!saved)throw Error("正式封面尚未讀到");if(previews.get(taskId)?.request!==id)return;publish(taskId,saved,"手動封面已正式儲存");}
   catch(error){if(previews.get(taskId)?.request===id)publish(taskId,prior.image,"後端已完成；正式封面讀回待確認："+error.message);}
  }
 });
 const $id=id=>document.getElementById(id);
 function openDialog(title){
  clearSelection();
  $id("manual-cover-file").value="";
  text($id("manual-cover-book"),"《"+title+"》");
  text($id("manual-cover-status"),"選擇 JPG／PNG／WEBP；先看預覽，再決定填滿畫面或保留全圖。");
  $id("manual-cover-dialog").showModal();
 }
 window.openManualCover=function(id){
  const task=queueTasks().find(t=>t.task_id===id);
  if(!task)throw Error("找不到小說");
  if(!["queued","paused","waiting_review","preparing_assets","needs_attention"].includes(task.status))
   throw Error("第二階段已開始，封面不可直接變更");
  currentTaskId=id;draftBook=null;
  openDialog(task.book_title||"待解析");
  void restoreExisting(task.catalog_url);
 };
 window.openDraftManualCover=function(){
  const catalog_url=$id("catalog-url").value.trim(),book_title=$id("book-title").value.trim();
  getSource(catalog_url);
  if(!book_title)throw Error("請先解析目錄或輸入小說名稱");
  currentTaskId=null;draftBook={catalog_url,book_title};
  openDialog(book_title);
  void restoreExisting(catalog_url);
 };
 async function restoreExisting(url){
  const targetUrl=url,generation=selection;
  try{
   const response=await fetch("https://raw.githubusercontent.com/lab-google/audiobook-generator/automation-state/audiobook-book-profiles.json?_="+Date.now(),{cache:"no-store"});
   if(!response.ok)return;
   const json=await response.json();
   const book=Object.values(json.books||{}).find(b=>b.catalog_url===targetUrl);
   const entry=book?.manual_cover||{};
   if(entry.provider!=="github"||entry.repo!=="lab-google/audiobook-generator"||
      !["automation-state","main"].includes(entry.branch)||!/^manual-covers\/[A-Za-z0-9_/-]+\/master_cover\.jpg$/.test(entry.remote_path))return;
   const ref="https://raw.githubusercontent.com/"+entry.repo+"/"+entry.branch+"/"+entry.remote_path;
   const image=await fetch(ref,{cache:"no-store"});
   if(!image.ok)return;
   const existing=await image.blob();
   if(generation!==selection||!$id("manual-cover-dialog").open||submitting)return;
   if((draftBook?.catalog_url||queueTasks().find(t=>t.task_id===currentTaskId)?.catalog_url)!==targetUrl)return;
   if(sourceBitmap||blob)return; // Never overwrite a newer local selection.
   await prepare(new File([existing],"previous-cover.jpg",{type:"image/jpeg"}));
  }catch{ /* Missing old cover does not prevent manual upload. */ }
 }
 function updateControls(){
  $id("manual-cover-layout").hidden=!sourceBitmap;
  $id("manual-cover-layout").disabled=!sourceBitmap||submitting;
  $id("manual-cover-file").disabled=submitting;
  $id("manual-cover-close").disabled=submitting;
  $id("manual-cover-download").disabled=!blob||submitting;
  $id("manual-cover-copy").disabled=!blob||submitting;
  $id("manual-cover-submit").disabled=!blob||submitting;
 }
 function invalidateOutput(){
  clearTimeout(encodeTimer); encoding++;
  blob=null; uploadedKey=null; updateControls();
 }
 function clearSelection(){
  selection++;
  if(sourceBitmap){sourceBitmap.close();sourceBitmap=null;}
  $id("manual-cover-fit").value="crop";
  $id("manual-cover-position").value="50";
  const cv=$id("manual-cover-canvas");
  cv.getContext("2d").clearRect(0,0,cv.width,cv.height);
  invalidateOutput();
 }
 function renderComposition(){
  if(!sourceBitmap||submitting)return;
  invalidateOutput();
  const version=encoding, generation=selection;
  const cv=$id("manual-cover-canvas"), ctx=cv.getContext("2d");
  const fit=$id("manual-cover-fit").value==="contain";
  const range=$id("manual-cover-position"), ratio=cv.width/cv.height;
  const horizontal=sourceBitmap.width/sourceBitmap.height>ratio;
  const movable=Math.abs(sourceBitmap.width*cv.height-sourceBitmap.height*cv.width)>0;
  const adjustable=!fit&&movable;
  $id("manual-cover-position-field").hidden=!adjustable;
  text($id("manual-cover-axis"),horizontal?"左右取景（左緣 → 右緣）":"上下取景（頂端 → 底端）");
  text($id("manual-cover-position-value"),range.value+"%");
  const p=adjustable?Number(range.value)/100:.5;
  const scale=(fit?Math.min:Math.max)(cv.width/sourceBitmap.width,cv.height/sourceBitmap.height);
  const width=sourceBitmap.width*scale,height=sourceBitmap.height*scale;
  const x=(cv.width-width)*(horizontal ? p : .5),y=(cv.height-height)*(horizontal ? .5 : p);
  ctx.fillStyle=fit?"#151e2d":"#fff";ctx.fillRect(0,0,cv.width,cv.height);
  ctx.drawImage(sourceBitmap,x,y,width,height);
  const mode=fit?"完整保留原圖":"填滿畫面";
  text($id("manual-cover-status"),"正在製作 1280×720 JPEG…");
  encodeTimer=setTimeout(()=>cv.toBlob(prepared=>{
   if(version!==encoding||generation!==selection||!$id("manual-cover-dialog").open)return;
   if(!prepared){
    text($id("manual-cover-status"),"無法產生 JPG，請重新選圖。");
    return;
   }
   blob=prepared;
   updateControls();
   text($id("manual-cover-status"),"1280×720 · "+mode+" · JPEG "+Math.round(blob.size/1024)+" KB。尚未送出；下載的是目前預覽。");
  },"image/jpeg",0.98),100);
 }
 async function prepare(file){
  if(!file||submitting||!$id("manual-cover-dialog").open)return;
  clearSelection();
  const generation=selection;
  text($id("manual-cover-status"),"正在本機讀取圖片…");
  try{
   if(!["image/jpeg","image/png","image/webp"].includes(file.type))throw Error("只接受 JPG、PNG 或 WEBP。");
   let bitmap;
   try{bitmap=await createImageBitmap(file,{imageOrientation:"from-image"});}
   catch{throw Error("無法讀取圖片，請重新選取 JPG、PNG 或 WEBP。");}
   if(generation!==selection||!$id("manual-cover-dialog").open){bitmap.close();return;}
   if(bitmap.width*bitmap.height>80_000_000){bitmap.close();throw Error("圖片超過 8,000 萬像素。");}
   sourceBitmap=bitmap;
   renderComposition();
  }catch(error){
   if(generation!==selection||!$id("manual-cover-dialog").open)return;
   text($id("manual-cover-status"),error.message);
  }
 }
 function download(){
  if(!blob)throw Error("請先選擇圖片");
  const url=URL.createObjectURL(blob),a=document.createElement("a");
  a.href=url;a.download="audiobook-"+(currentTaskId||"new-book")+"-manual-cover.jpg";
  document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),10000);
 }
 async function copyImage(){
  if(!blob)throw Error("請先選擇圖片");
  if(!navigator.clipboard?.write||typeof ClipboardItem==="undefined")
    throw Error("目前瀏覽器不支援圖片剪貼簿，請使用下載 JPEG 方式");
  const canvas=$id("manual-cover-canvas");
  const png=await new Promise((resolve,reject)=>canvas.toBlob(
    b=>b?resolve(b):reject(Error("無法複製封面圖片")),"image/png"));
  await navigator.clipboard.write([new ClipboardItem({"image/png":png})]);
  notice("封面已複製到剪貼簿");
 }
 async function submit(){
  if(submitting||!blob||(!currentTaskId&&!draftBook))throw Error("請先產生可用的手動封面");
  submitting=true; updateControls();
  try{
   text($id("manual-cover-status"),"正在安全上傳封面…");
   const cover_key=uploadedKey||await window.audioUploadCover(blob);
   uploadedKey=cover_key;
   publish(currentTaskId,blob,"圖片已上傳，正在送出正式儲存指令");
   const op=currentTaskId?"manual_cover":"manual_cover_prequeue";
   const payload=currentTaskId?{task_id:currentTaskId,cover_key}:{...draftBook,cover_key};
   const request=await window.audioIssueAction(op,payload,"儲存手動封面");
   if(!request)throw Error("封面已上傳但尚未送入後端指令");
   publish(currentTaskId,blob,"圖片已上傳，等待 GitHub 正式儲存");
   if(currentTaskId)previews.get(currentTaskId).request=request;
   $id("manual-cover-dialog").close();
   notice("封面已上傳，預覽已更新；等待正式儲存。");
  }catch(error){
   text($id("manual-cover-status"),"無法套用封面："+error.message);
   if(blob&&currentTaskId)publish(currentTaskId,blob,"封面尚未正式儲存："+error.message);
   throw error;
  }finally{submitting=false;updateControls();}
 }
 document.addEventListener("DOMContentLoaded",()=>{
  $id("manual-cover-file").addEventListener("change",e=>{
   void prepare(e.target.files?.[0]);
  });
  $id("manual-cover-fit").addEventListener("change",renderComposition);
  $id("manual-cover-position").addEventListener("input",renderComposition);
  $id("manual-cover-center").addEventListener("click",()=>{
   $id("manual-cover-position").value="50";renderComposition();
  });
  $id("manual-cover-dialog").addEventListener("cancel",event=>{if(submitting)event.preventDefault();});
  $id("manual-cover-dialog").addEventListener("close",()=>{
   if(!$id("manual-cover-dialog").open)clearSelection();
  });
  $id("manual-cover-close").addEventListener("click",()=>$id("manual-cover-dialog").close());
  const zone=$id("manual-cover-canvas");
  zone.addEventListener("dragover",event=>{event.preventDefault();event.dataTransfer.dropEffect="copy";});
  zone.addEventListener("drop",event=>{
    event.preventDefault();
    const file=event.dataTransfer?.files?.[0];
    if(!file||submitting)return;
    $id("manual-cover-file").value="";
    void prepare(file);
  });
  $id("manual-cover-download").addEventListener("click",download);
  $id("manual-cover-copy").addEventListener("click",()=>copyImage().catch(err=>notice(err.message,"error")));
  $id("manual-cover-submit").addEventListener("click",()=>submit().catch(error=>notice(error.message,"error")));
 });
})();
