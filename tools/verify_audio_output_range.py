"""Compare Audio chapter scope on existing public MAIN and isolated fixture assets.

No POST leaves Chromium, no workflow is dispatched, and no real title is read
into the report. New/edit use ordinary form controls.
"""
import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright

BASE = Path(__file__).resolve().parents[1]
BOOK = "https://czbooks.net/n/audio-original-qa"
TITLE = "原創試片・燈塔的回聲"
PUBLIC = "https://lab-google.github.io/audiobook-generator/"
CHAPTERS = ["第一章 燈亮了", "第二章 傳聲筒", "第三章 不製作", "第四章 回家"]
CATALOG = {
    "cache_schema": 1, "requested_url": BOOK, "catalog_url": BOOK,
    "total_chapters": 4, "book_title": TITLE, "catalog_identity": "original-qa",
    "chapter_titles": CHAPTERS,
    "chapter_parts": [{"d": str(i), "n": str(i), "c": t, "name": t}
                      for i,t in enumerate(CHAPTERS, 1)],
}
QUEUE = {"revision":1, "updated_at":"2026-12-18T00:00:00Z", "completed":[],
         "queue":[{"task_id":"original-qa", "book_title":TITLE, "catalog_url":BOOK,
                  "status":"paused", "start_chapter":1, "end_chapter":4, "renumber_selected":False}]}


class Http(SimpleHTTPRequestHandler):
    def log_message(self,*_): pass


def grab(el, path):
    el.screenshot(path=str(path), timeout=10_000)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--site",type=Path,default=BASE/"docs/site")
    parser.add_argument("--browser",default="/usr/bin/chromium")
    parser.add_argument("--baseline",action="store_true")
    parser.add_argument("--public",action="store_true")
    parser.add_argument("--evidence",type=Path,required=True)
    args=parser.parse_args()
    args.evidence.mkdir(parents=True,exist_ok=True)
    server=ThreadingHTTPServer(("127.0.0.1",0),partial(Http,directory=str(args.site)))
    Thread(target=server.serve_forever,daemon=True).start()
    try:
        with sync_playwright() as pw:
            browser=pw.chromium.launch(executable_path=args.browser,args=["--no-sandbox"])
            for w in (390,1366):
                old = args.baseline or args.public
                ctx=browser.new_context(viewport={"width":w,"height":920},service_workers="block")
                page=ctx.new_page()
                attempted=[]; errors=[]; cats=[]
                def intercept(rt):
                    req=rt.request
                    url=urlparse(req.url)
                    if req.method in {"GET","HEAD","OPTIONS"}:
                        if args.public or url.hostname=="127.0.0.1":return rt.continue_()
                        body={}
                        if url.hostname=="raw.githubusercontent.com" and "audiobook-queue.json" in url.path:body=QUEUE
                        if url.hostname=="raw.githubusercontent.com" and "/web-catalogs/" in url.path:
                            body=CATALOG
                            cats.append(req.url)
                        return rt.fulfill(headers={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"*"},json=body)
                    attempted.append((req.method, url.path))
                    return rt.abort()
                ctx.route("**/*",intercept)
                page.on("pageerror",lambda exc:errors.append(str(exc)))
                page.goto(PUBLIC if args.public else f"http://127.0.0.1:{server.server_port}")
                page.locator('[data-tab="create"]').click()
                page.locator("#catalog-url").fill(BOOK)
                page.locator("#source").select_option("czbooks")
                if not args.public:
                    page.locator("#parse-btn").click()
                    page.wait_for_function("()=>document.querySelector('#parse-status').textContent.includes('已讀取持久化')")
                else:
                    page.locator("#book-title").fill(TITLE)
                    page.locator("#end-chapter").fill("4")
                page.locator("#excluded").fill("3")
                page.locator("#renumber").uncheck()
                # Only intercept the valid create payload in the local proof.
                # The real submission helper never executes outside this mock.
                if not args.public:
                    page.evaluate("()=>{window.QAReceipts=[];window.addTasks=async t=>window.QAReceipts.push(t)}")
                control = page.locator('#book-form label').filter(has=page.locator("#excluded"))
                panel = page.locator("#book-output-range")
                if old:
                    assert not panel.count()
                    grab(control,args.evidence/f"{'official' if args.public else 'before'}-fields-{w}.png")
                    if not args.public:
                        page.locator("#excluded").fill("1-4")
                        page.locator("#enqueue-btn").click()
                        page.wait_for_function("()=>QAReceipts.length===1")
                        assert page.evaluate("()=>QAReceipts[0][0].excluded_chapters")==[1,2,3,4]
                    print(w,"official read-only no scope summary" if args.public else "same local baseline sends all-excluded payload to stub")
                else:
                    assert "選定章節：3 章" in panel.inner_text()
                    assert "排除 1 章" in panel.inner_text() and "保留目錄索引" in panel.inner_text()
                    assert "影片分部須等後製確認" in panel.inner_text()
                    assert panel.evaluate("el=>el.scrollWidth <= el.clientWidth")
                    grab(panel,args.evidence/f"candidate-selected-{w}.png")
                    page.locator("#excluded").fill("1-4")
                    assert "至少保留一章" in panel.inner_text()
                    page.locator("#enqueue-btn").click()
                    assert page.evaluate("()=>document.activeElement.id")=="excluded"
                    assert page.evaluate("()=>QAReceipts.length")==0
                    grab(panel,args.evidence/f"candidate-blocked-{w}.png")
                    page.locator("#excluded").fill("3")
                    page.locator("#enqueue-btn").click()
                    page.wait_for_function("()=>QAReceipts.length===1")
                    payload=page.evaluate("()=>QAReceipts[0][0]")
                    assert payload["start_chapter"]==1 and payload["end_chapter"]==4
                    assert payload["excluded_chapters"]==[3] and not payload["renumber_selected"]
                    page.locator("#excluded").fill("9007199254740993")
                    assert "範圍不合法" in panel.inner_text()
                    page.locator("#excluded").fill("")
                    assert "整本（以已讀取的目錄為準）：4 章" in panel.inner_text()
                    page.locator("#end-chapter").fill("5")
                    assert "目錄只有 4 章" in panel.inner_text()
                    page.locator("#end-chapter").fill("4")
                    page.locator("#excluded").fill("3")
                    page.locator("#book-form details").locator("summary").click()
                    page.locator("#chapter-order").fill("4,1,2")
                    assert "按自訂播放順序重新編號" in panel.inner_text()
                    page.locator("#catalog-url").fill(BOOK + "-other")
                    assert "目錄章數未確認" in panel.inner_text()
                    assert len(cats)==1
                    page.locator('[data-tab="overview"]').click()
                    page.locator("#guide-book").select_option("original-qa")
                    page.locator("#selected-task-edit").click()
                    edit=page.locator("#edit-output-range")
                    assert "目錄章數未確認" in edit.inner_text()
                    page.locator("#edit-excluded").fill("1-4")
                    page.locator('#edit-form button[type="submit"]').click()
                    assert "至少保留一章" in edit.inner_text()
                    assert page.evaluate("()=>document.activeElement.id")=="edit-excluded"
                    page.locator("#edit-excluded").fill("3")
                    assert "3 章" in edit.inner_text()
                    grab(edit,args.evidence/f"candidate-editor-{w}.png")
                    print(w,"candidate selected 1,2,4; excludes 3; full, unknown, reordered, invalid, create+edit; only one cached-catalog GET")
                assert not attempted and not errors,(attempted,errors)
                ctx.close()
            browser.close()
    finally:
        server.shutdown();server.server_close()


if __name__=="__main__":
    main()
