"""Offline Chromium proof for the first production guide. All nonlocal requests intercepted."""
import argparse
import json
import os
import threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
CAUSE = "第 71 章清理後只剩 3 個字，請先檢查原稿。"
def fixture():
    def book(key, name, status, **extra):
        return dict(task_id=key, book_title=name, status=status, start_chapter=1, end_chapter=2,
                    catalog_url="https://czbooks.net/n/guide-original", **extra)
    good = {"cover":{"status":"completed","run_id":104}, "scrape":{"status":"completed","run_id":103}}
    return {"schema_version":3, "revision":1, "queue":[
        book("blocked","鐘匠的燈籠","needs_attention",stages={"processing":{"status":"failed","failure_detail":CAUSE}}),
        book("draft","小鎮的早晨","paused"),
        book("missing","尚未備妥","waiting_review",workflow_phase="preflight",stages={"scrape":{"status":"completed"}}),
        book("ready","已審核原創範例","waiting_review",workflow_phase="preflight",stages=good,scrape_run_id=103,cover_run_id=104,ad_review={"status":"approved","scrape_run_id":103,"cover_run_id":104,"raw_fingerprint":"a"*64}),
        book("review","尚待審稿","waiting_review",workflow_phase="preflight",stages=good,scrape_run_id=103,cover_run_id=104,ad_review={"status":"pending"})],
        "completed":[book("closed","已結束範例","completed",youtube_progress={"completed":0,"total":1})]}

class Quiet(SimpleHTTPRequestHandler):
    def log_message(self,*args): pass

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--browser", default=os.getenv("CHROME_BIN"))
    p.add_argument("--site", type=Path, default=ROOT/"docs/site")
    p.add_argument("--evidence", type=Path)
    p.add_argument("--baseline",action="store_true",help="Run the failure-discovery journey against a checkout predating the guide.")
    args=p.parse_args()
    server=ThreadingHTTPServer(("127.0.0.1",0),partial(Quiet,directory=str(args.site)))
    th=threading.Thread(target=server.serve_forever,daemon=True);th.start()
    if args.evidence:args.evidence.mkdir(parents=True,exist_ok=True)
    try:
        with sync_playwright() as pw:
            browser=pw.chromium.launch(executable_path=args.browser,args=["--no-sandbox"])
            for width in (390,1366):
                context=browser.new_context(viewport={"width":width,"height":850},service_workers="block")
                page=context.new_page()
                errors, writes=[], []
                page.on("pageerror",lambda e:errors.append(str(e)))
                def intercept(route):
                    r=route.request; u=urlparse(r.url)
                    if u.hostname=="127.0.0.1" and r.method=="GET":return route.continue_()
                    if r.method=="OPTIONS": response={}
                    elif r.method=="GET" and u.hostname=="raw.githubusercontent.com" and "audiobook-queue.json" in u.path: response=fixture()
                    elif r.method=="POST":
                        writes.append((u.path,r.post_data_json))
                        return route.fulfill(status=503,headers={"access-control-allow-origin":"*"},json={"error":"離線回覆：未派工"})
                    else:response={"workflow_runs":[],"jobs":[],"operations":[],"items":[]}
                    route.fulfill(headers={"access-control-allow-origin":"*","access-control-allow-methods":"GET,POST,OPTIONS","access-control-allow-headers":"*"},json=response)
                context.route("**/*",intercept)
                page.goto(f"http://127.0.0.1:{server.server_port}")
                page.locator('#queue-body tr[data-task-id="blocked"]').wait_for()
                base=args.baseline
                if base:
                    page.locator('#queue-body tr[data-task-id="blocked"] input').check()
                    assert CAUSE not in page.locator("#overview").inner_text()
                    page.locator("#selected-task-status").scroll_into_view_if_needed()
                    page.locator("#selected-task-progress").click()
                    page.locator("#progress-dialog[open]").wait_for()
                    print(width,"baseline: select book → read selected overview (no stage failure reason) → open progress")
                    page.locator("#progress-close").click()
                else:
                    guide=page.locator("#production-guide")
                    page.locator("#guide-next").click()
                    assert page.locator("#catalog-url").evaluate("e=>e===document.activeElement")
                    page.locator('[data-tab="overview"]').click()
                    choose=page.locator("#guide-book")
                    choose.select_option("blocked")
                    assert page.locator("#guide-advice").inner_text()==CAUSE
                    assert page.locator('#queue-body tr[data-task-id="blocked"] input').is_checked()
                    assert page.locator("#guide-phase").inner_text()=="後製需要處理"
                    assert guide.bounding_box()["width"]<=width
                    if args.evidence:
                        guide.screenshot(path=str(args.evidence/f"audio-guide-{width}.png"))
                    page.locator("#guide-next").click()
                    page.locator("#progress-dialog[open]").wait_for()
                    page.locator("#progress-close").click()
                    choose.select_option("draft")
                    assert page.locator("#guide-next").inner_text()=="查看章節設定"
                    page.locator("#guide-next").click()
                    page.locator("#edit-dialog[open]").wait_for()
                    assert page.locator("#edit-name").input_value()=="小鎮的早晨"
                    page.locator("#edit-cancel").click()
                    choose.select_option("review")
                    assert page.locator("#guide-next").inner_text()=="開啟文字審核"
                    page.locator("#guide-next").click()
                    page.locator('#review-dialog[open][data-mode="text"]').wait_for()
                    assert "尚待審稿" in page.locator("#review-title").inner_text()
                    page.locator("#review-cancel").click()
                    choose.select_option("missing")
                    assert page.locator("#guide-phase").inner_text()=="素材尚未備妥"
                    choose.select_option("closed")
                    assert "0/1" in page.locator("#guide-advice").inner_text()
                    assert "不代表" in page.locator("#guide-advice").inner_text()
                    page.locator("#production-guide summary").click()
                    assert "00:03" in guide.inner_text() and "00:13" in guide.inner_text()
                    page.locator("#production-guide summary").click()
                    choose.select_option("ready")
                    page.locator('#queue-body tr[data-task-id="draft"] input').check()
                    assert page.locator("#guide-phase").inner_text()=="已選多本作品"
                    page.locator("#guide-next").click()
                    assert choose.evaluate("e=>e===document.activeElement")
                    choose.select_option("ready")
                    page.once("dialog",lambda d:d.dismiss())
                    page.locator("#guide-next").click()
                    assert not writes, writes
                    page.once("dialog",lambda d:d.accept())
                    with page.expect_response(lambda r:r.request.method=="POST" and r.status==503):
                        page.locator("#guide-next").click()
                    page.locator("#message").get_by_text("無法送出",exact=False).wait_for()
                    assert len(writes)==1 and writes[0][1]=={"op":"review","data":{"task_id":"ready","start_only":True}},writes
                    print(width,"candidate: no selection → new URL field; failed detail inline; progress opens; paused/review/incomplete/completed and multi routes; cancel 0 POST; confirm exact 1 mocked POST → visible failure, no false success.")
                assert not errors,errors
                context.close()
            browser.close()
    finally:
        server.shutdown();server.server_close()
if __name__=="__main__": main()
