"""Use the existing Part inspector with two original same-title, same-range receipts."""
import argparse
import json
import tempfile
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlparse

from playwright.sync_api import sync_playwright

from src.publication_checkpoint import PublicationCheckpoint
from tools.verify_audio_production_guide import Quiet

ROOT = Path(__file__).resolve().parents[1]
TASK = "original-part-membership"
PROFILE = "fixture-profile"
RUN = 61002


def ledger(root, edition, chapters, run=RUN):
    receipt = PublicationCheckpoint(str(root / edition / "state.json"))
    receipt.lock_plan([{"part_num": 1, "start_chap": 1, "end_chap": 4, "chapters": chapters,
                        "title": "原創・潮聲故事"}],
                      "61000", "原創・潮聲故事", PROFILE, str(run), TASK)
    receipt.complete(1, "generate_subtitle")
    return Path(receipt.path)


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--site",type=Path,default=ROOT/"docs/site")
    p.add_argument("--browser",default="/tmp/chromium")
    p.add_argument("--baseline",action="store_true")
    p.add_argument("--receipts",type=Path,help="Optional directory with already-rendered A/B original receipts")
    p.add_argument("--evidence",type=Path)
    args=p.parse_args()
    if args.evidence:args.evidence.mkdir(parents=True,exist_ok=True)
    server=ThreadingHTTPServer(("127.0.0.1",0),partial(Quiet,directory=str(args.site)))
    Thread(target=server.serve_forever,daemon=True).start()
    try:
        with tempfile.TemporaryDirectory() as temp,sync_playwright() as pw:
            if args.receipts:
                a=args.receipts/"A"/"part_execution.json"
                b=args.receipts/"B"/"part_execution.json"
                data=json.loads(b.read_text())
                task,profile,run=data["task_id"],data["book_profile_id"],int(data["execution_run_id"])
                # Give the old plan a new immutable source fixture, not a fake
                # matching run: separately compare appearance by switching the
                # queue's selected synthetic execution in-browser.
                stale=json.loads(a.read_text())
            else:
                a=ledger(Path(temp),"A",[1,2,4],61001)
                b=ledger(Path(temp),"B",[1,3,4])
                task,profile,run=TASK,PROFILE,RUN
                stale=json.loads(a.read_text())
            runs={"a":int(stale["execution_run_id"]),"b":run}
            browser=pw.chromium.launch(executable_path=args.browser,args=["--no-sandbox"])
            for w in (390,1366):
                ctx=browser.new_context(viewport={"width":w,"height":900},service_workers="block")
                page=ctx.new_page(); writes=[]; errors=[]
                page.on("pageerror",lambda err:errors.append(str(err)))
                execution={"name":"a","revision":1}
                def route(r):
                    req=r.request;url=urlparse(req.url)
                    if req.method not in {"GET","HEAD","OPTIONS"}:
                        writes.append(req.method);return r.abort()
                    if url.hostname=="127.0.0.1":return r.continue_()
                    body={"workflow_runs":[]}
                    if url.hostname=="raw.githubusercontent.com" and "audiobook-queue.json" in url.path:
                        run_id=runs[execution["name"]]
                        body={"revision":execution["revision"],"queue":[{
                            "task_id":task,"book_title":"原創・潮聲故事","book_profile_id":profile,
                            "start_chapter":1,"end_chapter":4,"status":"needs_attention",
                            "workflow_phase":"processing","processing_run_id":run_id,
                            "run_id":run_id,"stages":{"processing":{"status":"failed","run_id":run_id}},
                        }],"completed":[]}
                    return r.fulfill(json=body,headers={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"*"})
                ctx.route("**/*",route)
                page.goto(f"http://127.0.0.1:{server.server_port}")
                choice=page.locator("#guide-book")
                choice.locator(f'option[value="{task}"]').wait_for(state="attached")
                choice.select_option(task)
                def open_receipt(record,should_reject=False):
                    page.locator("#selected-task-progress").click()
                    section=page.locator("#audio-part-inspection")
                    section.locator("summary").click()
                    section.locator("#audio-part-record").set_input_files(str(record))
                    if should_reject:
                        section.get_by_text("檔案不是這項作品目前的後製紀錄",exact=False).wait_for()
                        assert not section.locator(".audio-part-card").count()
                    else:
                        section.get_by_text("以下是使用者匯入的本機紀錄",exact=False).wait_for()
                    return section
                first=open_receipt(a)
                assert "第 1 → 4 章" in first.inner_text() and "規劃 3 章" in first.inner_text()
                if not args.baseline:
                    assert first.locator(".audio-part-included").inner_text()=="規劃的章節：1–2、4"
                else:
                    assert not first.locator(".audio-part-included").count()
                if args.evidence:
                    first.locator(".audio-part-card").screenshot(path=str(args.evidence/f"{'before' if args.baseline else 'after'}-a-{w}.png"))
                page.locator("#progress-close").click()
                execution.update(name="b",revision=2)
                page.locator("#refresh-btn").click()
                page.wait_for_function("(n)=>document.querySelector('#selected-task-status').textContent.includes('Run '+n)",arg=str(runs["b"]))
                open_receipt(a,True)
                page.locator("#progress-close").click()
                second=open_receipt(b)
                assert "第 1 → 4 章" in second.inner_text() and "規劃 3 章" in second.inner_text()
                if not args.baseline:
                    assert second.locator(".audio-part-included").inner_text()=="規劃的章節：1、3–4"
                else:
                    assert not second.locator(".audio-part-included").count()
                if args.evidence:
                    second.locator(".audio-part-card").screenshot(path=str(args.evidence/f"{'before' if args.baseline else 'after'}-b-{w}.png"))
                assert not writes and not errors,(writes,errors)
                print(w,"old receipts show same scope" if args.baseline else "A 1–2,4 vs B 1,3–4 visible;", "first-run receipt rejected under second run; no external writes")
                ctx.close()
            browser.close()
    finally:
        server.shutdown();server.server_close()

if __name__=="__main__":
    main()
