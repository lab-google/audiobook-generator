"""Read-only Chromium proof for local output/part ledger, no media or provider calls."""
import argparse
import json
import tempfile
from copy import deepcopy
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlparse

from playwright.sync_api import sync_playwright

from src.publication_checkpoint import PublicationCheckpoint
from tools.verify_audio_production_guide import Quiet

ROOT=Path(__file__).resolve().parents[1]
PROFILE="fixture-profile-1"
TASK="original-test"
RUN=60102


def make_ledger(path):
    producer=PublicationCheckpoint(path)
    producer.lock_plan([
        {"part_num":1,"start_chap":1,"end_chap":2,"chapters":[1,2],"title":"僅供原創測試「鐘匠」🎬"},
        {"part_num":2,"start_chap":4,"end_chap":5,"chapters":[4,5],"source_missing_chapters":[3],
         "title":"靜謐的夜色"},
    ],run_id=60101,book_title="不得顯示的本機檔案內容",book_profile_id=PROFILE,
      execution_run_id=RUN,task_id=TASK)
    producer.complete(1,"generate_subtitle")
    producer.complete(1,"merge_video")
    producer.complete(1,"validate_video")
    producer.complete(1,"generate_metadata_cover")
    producer.complete(1,"upload_video") # No API acknowledgement; not a usable video.
    producer.complete(1,"add_playlist") # No item id or position; not a usable playlist.
    producer.complete(2,"generate_subtitle")
    producer.fail(2,"validate_video",RuntimeError("不得顯示的細節"))
    return producer.data


def queue():
    def row(key, name, **values):
        return {"task_id":key,"book_title":name,"start_chapter":1,"end_chapter":5,**values}
    return {"schema_version":3,"revision":1,"queue":[
        row(TASK,"原創驗證作品",status="needs_attention",workflow_phase="processing",book_profile_id=PROFILE,
            processing_run_id=RUN,run_id=RUN,stages={"processing":{"status":"failed","run_id":RUN}}),
        row("other","還沒後製的原創作品",status="waiting_review",workflow_phase="preflight",run_id=602,
            stages={"scrape":{"status":"completed","run_id":602}}),
    ],"completed":[]}


def upload(page,data,name="part_execution.json"):
    page.locator("#audio-part-record").set_input_files(
        {"name":name,"mimeType":"application/json","buffer":json.dumps(data,ensure_ascii=False).encode("utf-8")})


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--site",type=Path,default=ROOT/"docs/site")
    parser.add_argument("--browser",default="/tmp/chromium")
    parser.add_argument("--baseline",action="store_true")
    parser.add_argument("--evidence",type=Path)
    args=parser.parse_args()
    if args.evidence:
        args.evidence.mkdir(parents=True,exist_ok=True)
    server=ThreadingHTTPServer(("127.0.0.1",0),partial(Quiet,directory=str(args.site)))
    Thread(target=server.serve_forever,daemon=True).start()
    try:
        with tempfile.TemporaryDirectory() as temp,sync_playwright() as pw:
            data=make_ledger(Path(temp)/"state.json")
            data["parts"]["1"]["access_token"]="intentionally-fake-private-token"
            data["parts"]["1"]["steps"]["validate_video"]["output_url"]="https://example.invalid/intentionally-private-output"
            if not args.baseline:
                frontend=(args.site/"part-inspection.js").read_text(encoding="utf-8")
                for forbidden in ("fetch(", "request(", "sendBeacon", "XMLHttpRequest", "innerHTML", "localStorage", "sessionStorage"):
                    assert forbidden not in frontend, forbidden
            browser=pw.chromium.launch(executable_path=args.browser,args=["--no-sandbox"])
            for w in (390,1366):
                context=browser.new_context(viewport={"width":w,"height":900},service_workers="block")
                page=context.new_page()
                errors,mutations=[],[]
                page.on("pageerror",lambda exc:errors.append(str(exc)))
                def intercept(route):
                    req=route.request;u=urlparse(req.url)
                    if req.method not in {"GET","OPTIONS","HEAD"}:
                        mutations.append(req.method);return route.abort()
                    if u.hostname=="127.0.0.1" and req.method=="GET":return route.continue_()
                    if u.hostname=="raw.githubusercontent.com" and "audiobook-queue.json" in u.path:value=queue()
                    elif "/jobs" in u.path:value={"jobs":[{"name":"隔離工作","status":"completed","conclusion":"failure","steps":[]}]}
                    elif "/artifacts" in u.path:value={"artifacts":[{"name":"manifest-worker-1","size_in_bytes":16384,"expired":False}]}
                    else:value={"workflow_runs":[]}
                    return route.fulfill(json=value,headers={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"*"})
                context.route("**/*",intercept)
                page.goto(f"http://127.0.0.1:{server.server_port}")
                choice=page.locator("#guide-book")
                choice.locator('option[value="original-test"]').wait_for(state="attached")
                choice.select_option(TASK)
                page.locator("#selected-task-progress").click()
                dialog=page.locator("#progress-dialog[open]")
                dialog.wait_for()
                dialog.locator("#progress-artifacts a").first.wait_for()
                if args.baseline:
                    assert dialog.get_by_text("GitHub 成品／審核 Artifact 下載",exact=True).is_visible()
                    assert dialog.locator('#audio-part-inspection').count()==0
                    if args.evidence:
                        dialog.get_by_text("GitHub 成品／審核 Artifact 下載",exact=True).screenshot(
                            path=str(args.evidence/f"part-before-{w}.png"))
                    print(w,"old page lists worker attachment under mixed output heading, no part-specific evidence")
                else:
                    section=dialog.locator("#audio-part-inspection"); section.locator("summary").click()
                    item=section.locator("#audio-part-status")
                    assert "尚未選擇這次" in item.inner_text()
                    upload(page,data)
                    section.get_by_text("共 2 部",exact=False).wait_for()
                    rows=section.locator(".audio-part-card")
                    assert rows.count()==2
                    assert "字幕檔" in rows.nth(0).inner_text() and "紀錄完成" in rows.nth(0).inner_text()
                    assert "缺影片回執" in rows.nth(0).inner_text() and "缺播放清單回執" in rows.nth(0).inner_text()
                    assert "來源缺漏（不算完成）" in rows.nth(1).inner_text() and "紀錄失敗" in rows.nth(1).inner_text()
                    for forbidden in ("不得顯示","intentionally-fake-private-token","https://example.invalid"):
                        assert forbidden not in section.inner_text()
                    assert "使用者匯入的本機紀錄" in item.inner_text() and "未向 GitHub／YouTube 查證" in item.inner_text()
                    assert "資訊卡" in item.inner_text()
                    bounds=rows.first.bounding_box();assert bounds and 0<=bounds["x"]<bounds["x"]+bounds["width"]<=w,bounds
                    if args.evidence:
                        for i in (0,1): rows.nth(i).screenshot(path=str(args.evidence/f"part-after-{i+1}-{w}.png"))
                        item.screenshot(path=str(args.evidence/f"part-disclaimer-{w}.png"))
                    upload(page,{**data,"execution_run_id":60100})
                    section.get_by_text("不是這項作品目前的後製紀錄",exact=False).wait_for()
                    assert rows.count()==0
                    if args.evidence:
                        item.screenshot(path=str(args.evidence/f"part-rejected-{w}.png"))
                    upload(page,data,name="not-a-record.mp4")
                    section.get_by_text("只接受 2 MB 以內",exact=False).wait_for()
                    assert rows.count()==0
                    upload(page,data)
                    section.get_by_text("共 2 部",exact=False).wait_for()
                    page.locator("#audio-part-record").set_input_files(
                      {"name":"too-large.json","mimeType":"application/json","buffer":b"x"*(2*1024*1024+1)})
                    section.get_by_text("只接受 2 MB 以內",exact=False).wait_for()
                    assert rows.count()==0 and not page.locator("#audio-part-record").input_value()
                    upload(page,{**data,"task_id":"other"})
                    section.get_by_text("不是這項作品目前的後製紀錄",exact=False).wait_for()
                    assert rows.count()==0
                    upload(page,{**data,"book_profile_id":"foreign"})
                    section.get_by_text("作品設定與目前版本不同",exact=False).wait_for()
                    changed=deepcopy(data);changed["plan"][0]["title"]="Different plan"
                    upload(page,changed)
                    section.get_by_text("規劃與檔案指紋不一致",exact=False).wait_for()
                    assert rows.count()==0
                    upload(page,data)
                    section.get_by_text("共 2 部",exact=False).wait_for()
                    page.locator("#progress-close").click()
                    choice.select_option("other")
                    page.locator("#selected-task-progress").click()
                    section.locator("summary").click()
                    assert section.locator("#audio-part-record").is_disabled()
                    assert section.locator(".audio-part-card").count()==0
                    print(w,"real producer plan inspected at two parts; missing ack visible, wrong run/book/plan cleared; no writes")
                assert not mutations and not errors,(mutations,errors)
                context.close()
            browser.close()
    finally:
        server.shutdown();server.server_close()


if __name__=="__main__":
    main()
