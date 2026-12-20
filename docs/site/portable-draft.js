"use strict";
// The portable format describes the create form, never a cloud command or a Run.
(function(){
 const KIND="audio-create-local-draft", VERSION=1, MAX_BYTES=96*1024;
 const STRING_FIELDS={
  "source":24,"catalog-url":2048,"book-title":160,"start-chapter":6,"end-chapter":6,
  "excluded":7000,"publish-at":16,"title-overrides":12000,"number-overrides":12000,
  "chapter-order":20000
 };
 const FLAGS=["renumber","publish-scheduled","duplicate-number","duplicate-name","duplicate-pair"];
 const CONTROLS=[...Object.keys(STRING_FIELDS),...FLAGS];
 const FILENAME="audio-novel-draft.json";
 const asObject=value=>value!==null && typeof value==="object" && !Array.isArray(value);
 function exactKeys(value,allowed){
  return asObject(value) && Object.keys(value).length===allowed.length &&
   allowed.every(name=>Object.hasOwn(value,name));
 }
 function collect(defaults=false){
  return Object.fromEntries(CONTROLS.map(id=>{
   const field=$(id);
   if(FLAGS.includes(id))return [id,defaults?field.defaultChecked:field.checked];
   if(defaults&&id==="source")return [id,field.options[0]?.value||""];
   return [id,defaults?field.defaultValue:field.value];
  }));
 }
 function validate(file){
  if(!exactKeys(file,["kind","version","fields"])||file.kind!==KIND||
     file.version!==VERSION||!exactKeys(file.fields,CONTROLS))
   throw Error("這不是本頁匯出的新增小說草稿，無法還原。");
  const fields=file.fields;
  for(const [id,limit] of Object.entries(STRING_FIELDS)){
   const val=fields[id];
   if(typeof val!=="string"||val.length>limit||/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(val)||
    (/^(source|catalog-url|book-title|start-chapter|end-chapter|publish-at)$/.test(id)&&/[\r\n\t]/.test(val)))
    throw Error("草稿欄位不完整或過長，未更動目前的內容。");
  }
  if(FLAGS.some(id=>typeof fields[id]!=="boolean")||!SOURCES.some(source=>source.id===fields.source))
   throw Error("草稿的來源或選項格式不正確。");
  if(fields["catalog-url"])getSource(fields["catalog-url"].trim());
  for(const id of ["start-chapter","end-chapter"]){
   const val=fields[id];
   if(val&&!/^[1-9][0-9]{0,5}$/.test(val))throw Error("草稿章節索引應在 1～999999 之間。");
  }
  if(fields["publish-at"])publishValue(fields["publish-at"]);
  return fields;
 }
 function consume(fields){
  // Reset existing catalog/preview first so a saved draft never inherits
  // different live evidence, cache state, or a previous parsed chapter list.
  resetCreateForm();
  for(const id of CONTROLS){
   const field=$(id);
   if(FLAGS.includes(id))field.checked=fields[id];
   else field.value=fields[id];
  }
  $("publish-immediate").checked=!fields["publish-scheduled"];
  if(["title-overrides","number-overrides","chapter-order"].some(id=>fields[id]))
   $("chapter-order").closest("details").open=true;
  renderPublish();
  renderChapterRange();
  text($("parse-status"),"已還原表單設定，尚未取得這本書的最新目錄。需要時請自行選擇解析。");
  notice("本機草稿已還原；尚未送出。");
 }
 document.addEventListener("DOMContentLoaded",()=>{
  const panel=$("portable-draft"), choose=$("portable-draft-file"), status=$("portable-draft-status");
  if(!panel||!choose||!status)return;
  const set=(message,state)=>{text(status,message);status.dataset.state=state;};
  let generation=0;
  $("portable-draft-download").addEventListener("click",()=>{
   try{
    const payload={kind:KIND,version:VERSION,fields:collect()};
    validate(payload);
    const file=new Blob([JSON.stringify(payload,null,2)+"\n"],{type:"application/json"});
    if(file.size>MAX_BYTES)throw Error("草稿超過 96 KiB，請先縮短自訂內容。");
    const url=URL.createObjectURL(file),download=document.createElement("a");
    download.href=url;download.download=FILENAME;
    document.body.append(download);download.click();download.remove();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
    set("已請瀏覽器下載草稿。此次未送出，也沒有保存任何雲端工作。","ok");
   }catch(error){set(error.message,"error");}
  });
  choose.addEventListener("change",async()=>{
   const version=++generation,file=choose.files?.[0];
   choose.value="";
   if(!file)return;
   const snapshot=JSON.stringify(collect());
   try{
    if(file.size<2||file.size>MAX_BYTES)throw Error("草稿不得為空，大小上限 96 KiB。");
    let raw;
    try{raw=JSON.parse(await file.text());}
    catch{throw Error("無法讀取這個 JSON 草稿。");}
    if(version!==generation)return;
    const fields=validate(raw);
    if(snapshot!==JSON.stringify(collect()))throw Error("讀檔時表單已改動；未覆寫，請重新選取草稿。");
    const current=JSON.parse(snapshot);
    if(CONTROLS.every(id=>current[id]===fields[id])){
     set("草稿與目前表單相同，未更動或送出。","ok");return;
    }
    if(snapshot!==JSON.stringify(collect(true))&&!window.confirm("要用選取的本機草稿取代目前尚未送出的設定嗎？")){
     set("已取消還原，保留目前的未送出內容。","ok");return;
    }
    consume(fields);
    set("已還原本機草稿。請再核對表單；沒有送出、恢復雲端工作或上傳。","ok");
   }catch(error){
    if(version===generation)set(error.message||"還原失敗，未送出。","error");
   }
  });
 });
})();
