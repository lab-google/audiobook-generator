"""Read-only old/new browser comparison using an original producer queue fixture."""
import argparse
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright

from src.cloud_queue import empty_queue, mark_task_waiting_retry, new_task
from tools.verify_audio_production_guide import Quiet

ROOT=Path(__file__).resolve().parents[1]
EARLY="2031-01-02T00:00:00Z"
AT="2031-01-02T01:30:00Z"
AFTER="2031-01-02T02:01:00Z"
DEADLINE="2031-01-02T09:30:00+08:00"


def queue():
    q=empty_queue()
    for key,name in (("future","原創・等待安全時間"),("manual","原創・需人工修正"),("invalid","原創・時間無法確認"),
                     ("interrupted","原創・原工作已中斷"),("complete","原創・已完成")):
        t=new_task("https://example.invalid/fixture",name,1,2)
        t.update(task_id=key,workflow_phase="processing",run_id=44001,processing_run_id=44001)
        t["stages"]["processing"].update(run_id=44001,status="failed")
        q["queue"].append(t)
    q=mark_task_waiting_retry(q,"future","rateLimitExceeded",retry_at=DEADLINE)
    q=mark_task_waiting_retry(q,"invalid","otherError",retry_at="2031-02-30T00:00:00Z")
    for t in q["queue"]:
        if t["task_id"]=="manual":t.update(status="needs_attention",reason="permanentFailure",retry_at=DEADLINE)
        if t["task_id"]=="interrupted":t.update(status="interrupted",reason="run_cancelled",retry_at=DEADLINE)
        if t["task_id"]=="complete":t.update(status="completed",retry_at=DEADLINE)
    q["completed"]=[t for t in q["queue"] if t["status"]=="completed"]
    q["queue"]=[t for t in q["queue"] if t["status"]!="completed"]
    return q


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--site",type=Path,default=ROOT/"docs/site")
    p.add_argument("--browser",default="/tmp/chromium")
    p.add_argument("--baseline",action="store_true")
    p.add_argument("--evidence",type=Path)
    args=p.parse_args()
    if args.evidence:args.evidence.mkdir(parents=True,exist_ok=True)
    server=ThreadingHTTPServer(("127.0.0.1",0),partial(Quiet,directory=str(args.site)))
    Thread(target=server.serve_forever,daemon=True).start()
    try:
        with sync_playwright() as pw:
            browser=pw.chromium.launch(executable_path=args.browser,args=["--no-sandbox"])
            for width in (390,1366):
                ctx=browser.new_context(viewport={"width":width,"height":900},service_workers="block")
                page=ctx.new_page()
                writes=[];errors=[]; queue_gets=[]
                page.on("pageerror",lambda exc:errors.append(str(exc)))
                page.add_init_script(f'window.qaClock=Date.parse("{EARLY}");Date.now=()=>window.qaClock;')
                def intercept(rt):
                    req=rt.request;u=urlparse(req.url)
                    if req.method not in {"GET","HEAD","OPTIONS"}:
                        writes.append(req.method);return rt.abort()
                    if u.hostname=="127.0.0.1" and req.method=="GET":return rt.continue_()
                    if u.hostname=="raw.githubusercontent.com" and "audiobook-queue.json" in u.path:
                        queue_gets.append(req.method);out=queue()
                    else:out={}
                    return rt.fulfill(headers={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"*"},json=out)
                ctx.route("**/*",intercept)
                page.goto(f"http://127.0.0.1:{server.server_port}")
                choice=page.locator("#guide-book");choice.locator('option[value="future"]').wait_for(state="attached")
                choice.select_option("future")
                g=page.locator("#production-guide");phase=g.locator("#guide-phase");action=g.locator("#guide-next")
                selected=page.locator("#selected-task-status");row=page.locator('#queue-body tr[data-task-id="future"]')
                if args.baseline:
                    assert "需要處理" in phase.inner_text() and "可續作時間" not in g.inner_text()
                    assert row.get_by_role("button",name="重新排程").count()==1
                    if args.evidence:g.screenshot(path=str(args.evidence/f"retry-before-{width}.png"))
                    action.click()
                    assert "可續作時間" not in page.locator("#progress-detail").inner_text()
                    print(width,"before: same producer task had no safe window, only reset/inspect")
                else:
                    assert phase.inner_text()=="尚未到續作時間"
                    assert "2031/1/2 09:30:00" in g.locator("#guide-advice").inner_text()
                    assert "可續作時間（台灣）" in selected.inner_text()
                    assert not row.get_by_role("button",name="重新排程").count()
                    if args.evidence:g.screenshot(path=str(args.evidence/f"retry-waiting-{width}.png"))
                    row.get_by_role("button",name="查看續作進度").click()
                    assert "2031/1/2 09:30:00" in page.locator("#progress-detail").inner_text()
                    page.locator("#progress-close").click()
                    previous=len(queue_gets)
                    page.evaluate(f'window.qaClock=Date.parse("{AT}");')
                    page.evaluate("()=>syncOverviewQueue()")
                    page.wait_for_function("()=>document.querySelector('#guide-phase').textContent==='已到續作時間，等待調度'")
                    assert "不代表已開始" in g.locator("#guide-advice").inner_text()
                    assert len(queue_gets)>previous and not writes
                    if args.evidence:g.screenshot(path=str(args.evidence/f"retry-due-{width}.png"))
                    page.evaluate(f'window.qaClock=Date.parse("{AFTER}");')
                    page.evaluate("()=>syncOverviewQueue()")
                    assert phase.inner_text()=="已到續作時間，等待調度" and not writes
                    choice.select_option("manual")
                    assert "沒有排定這筆工作的自動續作" in selected.inner_text()
                    assert "09:30:00" not in selected.inner_text()
                    action.click()
                    assert "需要人工處理" in page.locator("#progress-detail").inner_text()
                    page.locator("#progress-close").click()
                    choice.select_option("invalid")
                    assert phase.inner_text()=="等待續作，時間未確認"
                    assert "Invalid Date" not in g.inner_text() and "無法判斷何時會續作" in g.inner_text()
                    choice.select_option("interrupted")
                    assert phase.inner_text()=="已中斷，續作時間未確認"
                    assert "09:30:00" not in selected.inner_text() and "不等於正在等自動續作" in selected.inner_text()
                    choice.select_option("complete")
                    assert phase.inner_text()=="核對成片與上傳紀錄"
                    assert "09:30:00" not in selected.inner_text()
                    print(width,"after: before/equal-window via existing poll / unknown-invalid / manual / interrupted / complete, no writes")
                assert not writes and not errors,(writes,errors)
                ctx.close()
            browser.close()
    finally:
        server.shutdown();server.server_close()

if __name__=="__main__":
    main()
