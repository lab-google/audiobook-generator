"""No-network two-width test for source identity and selected-chapter preflight."""
import argparse
import json
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlparse

from playwright.sync_api import sync_playwright
from verify_audio_production_guide import Quiet

ROOT=Path(__file__).resolve().parents[1]
READY=dict(status="waiting_review",workflow_phase="preflight",scrape_run_id=103,cover_run_id=104,
           stages={"scrape":{"status":"completed","run_id":103},"cover":{"status":"completed","run_id":104}})
MATCH=dict(status="approved",scrape_run_id=103,cover_run_id=104,raw_fingerprint="a"*64)
AUDIO_PAGE="http://127.0.0.1"
KNOWN_CLEAN="等一下"
GOOD="晚風吹過窗口。窗內燈還亮著，有個孩子在等他的朋友回家。"


def book(state,name,**extra):
    return dict(task_id=state,book_title=name,catalog_url="https://czbooks.net/n/synthetic-only",
                start_chapter=1,end_chapter=71,**extra)


def queue():
    return {"schema_version":3,"revision":1,"completed":[],"queue":[
      book("stale","原創試做・舊封面",**READY,ad_review={**MATCH,"cover_run_id":95}),
      book("wrong-type","原創試做・版本不明",**READY,ad_review={**MATCH,"cover_run_id":"104"}),
      book("no-fingerprint","原創試做・未有指紋",**READY,ad_review={**MATCH,"raw_fingerprint":"absent"}),
      book("unchecked","原創試做・待審",**READY,ad_review={"status":"pending"}),
      book("ready","原創試做・同版",**READY,ad_review=MATCH),
      book("missing","原創試做・缺原稿",**{**READY,"scrape_run_id":None},ad_review=MATCH),
      book("historical","原創試做・故障重驗",**{**READY,"status":"needs_attention","workflow_phase":"processing",
        "processing_run_id":70101,"stages":{**READY["stages"],"processing":{"status":"running"}}},
        ad_review={**MATCH,"cover_run_id":95})]}


def load_report(page,sampled=False):
    body={"artifact_role":"ad_review_candidates","task_id":"historical","raw_fingerprint":"d"*64,
          "chapter_texts":{"70":"第七十章 薄暮\n"+GOOD,"71":"第七十一章 橋邊\n"+KNOWN_CLEAN}}
    if sampled=="marked":
        body.update(preview_sampled=True,preview_kind="github_artifact_index")
        body["chapter_texts"]["71"]+="\n[後續全文保留於 GitHub Artifact]"
    elif sampled=="silent-truncation":
        body["chapter_texts"]["71"]="第七十一章 橋邊\n"+GOOD+"\n原始報告可能另有未載入段落"
    page.locator("#review-report-file").set_input_files(
      {"name":"original-preview.json","mimeType":"application/json","buffer":json.dumps(body).encode()})
    page.locator('#review-chapter option[value="71"]').wait_for(state="attached")
    page.locator("#review-chapter").select_option("71")


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--site",type=Path,default=ROOT/"docs/site")
    parser.add_argument("--browser",default="/tmp/chromium")
    parser.add_argument("--baseline",action="store_true")
    parser.add_argument("--evidence",type=Path)
    args=parser.parse_args()
    if args.evidence:args.evidence.mkdir(parents=True,exist_ok=True)
    server=ThreadingHTTPServer(("127.0.0.1",0),partial(Quiet,directory=str(args.site)))
    Thread(target=server.serve_forever,daemon=True).start()
    try:
        with sync_playwright() as pw:
            browser=pw.chromium.launch(executable_path=args.browser,args=["--no-sandbox"])
            for width in (390,1366):
                context=browser.new_context(viewport={"width":width,"height":900},service_workers="block")
                errors,writes=[],[]
                page=context.new_page()
                page.on("pageerror",lambda e:errors.append(str(e)))
                def route(r):
                    req=r.request;u=urlparse(req.url)
                    if u.hostname=="127.0.0.1" and req.method=="GET":return r.continue_()
                    if req.method=="POST":
                        writes.append((u.path,req.post_data_json))
                        return r.fulfill(status=503,json={"error":"本機隔離攔截，未送出"},headers={"Access-Control-Allow-Origin":"*"})
                    payload=queue() if u.hostname=="raw.githubusercontent.com" and "audiobook-queue.json" in u.path else {}
                    return r.fulfill(json=payload,headers={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Methods":"GET,OPTIONS,POST","Access-Control-Allow-Headers":"*"})
                context.route("**/*",route)
                page.goto(f"{AUDIO_PAGE}:{server.server_port}")
                choose=page.locator("#guide-book");choose.locator("option[value=stale]").wait_for(state="attached")
                guide=page.locator("#production-guide");mode=page.locator("#guide-phase")
                next_step=page.locator("#guide-next")
                choose.select_option("stale")
                if args.baseline:
                    assert mode.inner_text()=="素材和文字已審核"
                    if args.evidence:guide.screenshot(path=str(args.evidence/f"audio1210-before-stale-{width}.png"))
                    page.locator("#gui-start-processing").click()
                    page.get_by_text("本機隔離攔截，未送出",exact=False).wait_for()
                    assert len(writes)==1 and writes[0][1]["data"]["task_id"]=="stale",writes
                    choose.select_option("historical")
                    assert page.locator("#guide-check-text").count()==0
                    page.locator("#gui-text-review").click();page.locator("#gui-text-raw-tab").click()
                    load_report(page)
                    assert "Clean 3" in page.locator("#review-text-stats").inner_text()
                    assert page.locator("#review-clean-preflight").count()==0
                else:
                    assert mode.inner_text()=="審核版本需要更新"
                    assert "封面" in page.locator("#guide-advice").inner_text()
                    if args.evidence:guide.screenshot(path=str(args.evidence/f"audio1210-after-stale-{width}.png"))
                    page.locator("#gui-start-processing").click()
                    page.locator('#review-dialog[open]').wait_for()
                    assert not writes,writes
                    page.locator("#review-cancel").click()
                    choose.select_option("wrong-type")
                    assert mode.inner_text()=="審核版本需要更新"
                    choose.select_option("no-fingerprint")
                    assert mode.inner_text()=="審核版本需要更新"
                    assert "原稿指紋" in page.locator("#guide-advice").inner_text()
                    choose.select_option("unchecked")
                    assert mode.inner_text()=="朗讀文字尚未審核"
                    choose.select_option("missing")
                    assert mode.inner_text()=="素材尚未備妥"
                    assert "章節原稿" in page.locator("#guide-advice").inner_text()
                    choose.select_option("ready")
                    assert mode.inner_text()=="素材和文字已審核"
                    assert "不代表全章" in page.locator("#guide-advice").inner_text()
                    page.once("dialog",lambda d:d.dismiss());next_step.click()
                    assert not writes,writes
                    choose.select_option("historical")
                    if args.evidence:guide.screenshot(path=str(args.evidence/f"audio1210-recovery-{width}.png"))
                    page.locator("#guide-check-text").click()
                    page.locator('#review-dialog[open]').wait_for()
                    assert page.locator("#gui-text-raw-tab").get_attribute("aria-pressed")=="true"
                    status=page.locator("#review-clean-preflight")
                    assert status.is_visible()
                    assert "尚無本章原稿" in status.inner_text()
                    load_report(page,sampled="marked")
                    assert "未檢查完整章節" in status.inner_text()
                    if args.evidence:status.screenshot(path=str(args.evidence/f"audio1210-sampled-{width}.png"))
                    load_report(page)
                    assert "只剩 3 個非空白字元" in status.inner_text()
                    assert "20" in status.inner_text() and "刪除規則" in status.inner_text()
                    assert "未確認本章全文" in status.inner_text() and "若這是全文" in status.inner_text()
                    if args.evidence:status.screenshot(path=str(args.evidence/f"audio1210-short-{width}.png"))
                    page.locator("#review-chapter").select_option("70")
                    assert "未確認本章全文" in status.inner_text() and "不代表已通過製作檢查" in status.inner_text()
                    load_report(page,sampled="silent-truncation")
                    assert "未確認本章全文" in status.inner_text() and "不代表已通過製作檢查" in status.inner_text()
                    assert "符合" not in status.inner_text()
                    assert not writes,writes
                assert not errors,errors
                print(width,"baseline acted on stale review; only a count shown" if args.baseline else
                      "candidate blocks stale/unknown, preserves valid submit confirmation, guides failure to chapter and labels sample vs actual preview; zero POST")
                context.close()
            browser.close()
    finally:
        server.shutdown()
        server.server_close()


if __name__=="__main__":
    main()
