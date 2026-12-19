"""Two offline browsers exercise the real first-sync/overview controls. No external writes."""
import argparse
import asyncio
import os
import threading
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from time import monotonic
from urllib.parse import urlparse

from playwright.async_api import async_playwright

class Quiet(SimpleHTTPRequestHandler):
    def log_message(self,*args):pass

def sample(revision=9, empty=False):
    return {"revision":revision, "updated_at":"2026-12-19T00:00:00Z","completed":[],
            "queue":[] if empty else [{"task_id":"original","book_title":"原創樣片","status":"needs_attention","reason":"測試稿待審"}]}

async def run_case(browser,base,width,scenario,evidence):
    c=await browser.new_context(viewport={"width":width,"height":850},service_workers="block")
    page=await c.new_page(); page.set_default_timeout(18000)
    attempts=[]; writes=[]; errors=[]; release=asyncio.Event(); start=monotonic()
    page.on("pageerror",lambda e:errors.append(str(e)))
    async def route(r):
        req=r.request;u=urlparse(req.url)
        if req.method not in ("GET","OPTIONS"):
            writes.append(req.method);await r.abort();return
        if u.hostname=="127.0.0.1":
            await r.continue_();return
        if "audiobook-queue.json" in u.path:
            attempts.append(monotonic()-start);i=len(attempts)
            if scenario in ("retry","old") and i==1:
                await r.fulfill(status=503,body="",headers={"access-control-allow-origin":"*"});return
            if scenario=="slow" and i==1:await asyncio.sleep(11.2)
            response=sample(8 if scenario=="retry" and i>2 else 9,empty=scenario=="empty")
        elif u.hostname=="api.github.com" and "/actions/runs" in u.path:
            if scenario=="slow":await release.wait()
            response={"workflow_runs":[],"jobs":[]}
        else:response={"requests":[],"operations":[]}
        await r.fulfill(json=response,headers={"access-control-allow-origin":"*"})
    await c.route("**/*",route)
    try:
        await page.goto(base,wait_until="domcontentloaded")
        guide=page.locator("#guide-book")
        if scenario=="old":
            await page.wait_for_function("document.querySelector('#message').textContent.includes('同步失敗')")
            await page.evaluate("syncOverviewQueue()")  # same handler as the 45s poll
            await asyncio.sleep(3.4)
            assert len(attempts)==1 and await guide.locator("option").count()==1
        elif scenario=="empty":
            await page.wait_for_function("document.querySelector('#connection-pill').textContent==='雲端已同步'")
            assert await guide.is_disabled() and "目前沒有作品" in await guide.inner_text()
        elif scenario=="slow":
            await page.wait_for_function("document.querySelector('#connection-pill').textContent.includes('正在讀取')")
            await page.evaluate("()=>{void syncOverviewQueue();void refresh();void readQueue();}")
            await page.wait_for_function("document.querySelector('#connection-pill').textContent.includes('仍在讀取')")
            assert await guide.is_disabled() and "正在讀取作品" in await guide.inner_text()
            await page.wait_for_function("document.querySelector('#guide-book option[value=original]')")
            assert len(attempts)==1 and await page.locator("#connection-pill").inner_text()=="雲端已同步"
            assert not await page.locator("#queue-sync-note").is_visible()
            if evidence:await page.locator("#production-guide").screenshot(path=str(evidence/f"audio-queue-loaded-{width}.png"))
            release.set()
        else:
            await page.wait_for_function("document.querySelector('#connection-pill').textContent.includes('未載入')")
            assert await guide.is_disabled() and "讀取失敗" in await guide.inner_text()
            assert "503" in await page.locator("#queue-sync-note").inner_text()
            if evidence:await page.locator("#queue-sync-note").screenshot(path=str(evidence/f"audio-queue-retry-{width}.png"))
            await page.wait_for_function("document.querySelector('#guide-book option[value=original]')")
            assert len(attempts)==2,attempts
            assert await page.locator("#connection-pill").inner_text()=="雲端已同步"
            assert not await page.locator("#queue-sync-note").is_visible()
            await guide.select_option("original")
            await page.locator("#refresh-btn").click()
            await page.wait_for_function("document.querySelector('#queue-sync-note').textContent.includes('比目前舊')")
            assert await page.evaluate("queue.revision")==9 and await guide.input_value()=="original"
        assert not errors and not writes,(errors,writes)
        print(width,scenario,"GET attempts",len(attempts),"elapsed",round(monotonic()-start,1),"writes",len(writes),flush=True)
    finally:
        release.set();await c.close()

async def main(args):
    srv=ThreadingHTTPServer(("127.0.0.1",0),partial(Quiet,directory=str(args.site)))
    threading.Thread(target=srv.serve_forever,daemon=True).start()
    try:
        if args.evidence:args.evidence.mkdir(exist_ok=True,parents=True)
        async with async_playwright() as pw:
            browser=await pw.chromium.launch(executable_path=args.browser,args=["--no-sandbox"])
            scenarios=["old"] if args.baseline else ["slow","retry","empty"]
            await asyncio.gather(*(run_case(browser,f"http://127.0.0.1:{srv.server_port}",w,s,args.evidence)
                                   for w in (390,1366) for s in scenarios))
            await browser.close()
    finally:
        srv.shutdown();srv.server_close()
if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--browser",default=os.getenv("CHROME_BIN"))
    p.add_argument("--site",type=Path,default=Path(__file__).resolve().parents[1]/"docs/site")
    p.add_argument("--evidence",type=Path);p.add_argument("--baseline",action="store_true")
    asyncio.run(main(p.parse_args()))
