"""Read-only Chromium coverage: exact project stage, worker receipt, export receipt."""
import argparse
from functools import partial
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urlparse

from playwright.sync_api import sync_playwright

from verify_audio_production_guide import Quiet

ROOT = Path(__file__).resolve().parents[1]
EXPORT = ".github/workflows/audio-export-artifacts.yml"


def operations():
    def row(i, op, status, result=None):
        return dict(id=i, request_id=f"receipt-{i}", op=op, status=status, result=result,
                    created_at="2026-12-19T03:20:00Z")
    return [row(40, "review", "pending"), row(41, "review", "processing"),
            row(42, "review", "completed", "Accepted the review"),
            row(43, "export_artifacts", "completed", "Export requested for 1 source Run"),
            row(44, "export_artifacts", "completed", "Export requested for 2 source Runs"),
            row(45, "export_artifacts", "completed", "Export requested for 3 source Runs")]


def action_data():
    def run(id, receipt, status, conclusion=None, path=EXPORT):
        return dict(id=id, path=path, head_branch="main", event="workflow_dispatch",
                    display_title=f"【AUDIO 成品匯出】issue-{1000000000 + receipt}",
                    status=status, conclusion=conclusion)
    return [run(801, 44, "completed", "success"), run(802, 45, "in_progress"),
            run(999, 43, "completed", "success", path=".github/workflows/some-other.yml"),
            run(998, 99, "completed", "success"),
            dict(id=201, status="in_progress", path=".github/workflows/audiobook.yml",
                 event="workflow_dispatch", head_branch="main"),
            dict(id=101, status="completed", conclusion="success", path=".github/workflows/scrape-rerun.yml",
                 event="workflow_dispatch", head_branch="main")]


def queue_data():
    return {"schema_version": 3, "revision": 1, "completed": [], "queue": [
        {"task_id": "preflight", "book_title": "原創檢查甲", "status": "waiting_review", "workflow_phase": "preflight",
         "scrape_run_id": 101, "run_id": 101, "start_chapter": 1, "end_chapter": 2},
        {"task_id": "stale", "book_title": "原創檢查丙", "status": "processing", "workflow_phase": "processing",
         "scrape_run_id": 101, "run_id": 101, "start_chapter": 1, "end_chapter": 2},
        {"task_id": "rendering", "book_title": "原創檢查乙", "status": "processing", "workflow_phase": "processing",
         "processing_run_id": 201, "run_id": 201, "start_chapter": 1, "end_chapter": 2},
    ]}


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--site", type=Path, default=ROOT / "docs/site")
    p.add_argument("--browser", default="/usr/bin/chromium")
    p.add_argument("--evidence", type=Path)
    p.add_argument("--baseline", action="store_true")
    args = p.parse_args()
    if args.evidence:
        args.evidence.mkdir(parents=True, exist_ok=True)
    server = ThreadingHTTPServer(("127.0.0.1", 0), partial(Quiet, directory=str(args.site)))
    Thread(target=server.serve_forever, daemon=True).start()
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=args.browser, args=["--no-sandbox"])
            for width in (390, 1366):
                context = browser.new_context(viewport={"width": width, "height": 880}, service_workers="block")
                writes, errors = [], []

                def intercept(route):
                    req = route.request
                    url = urlparse(req.url)
                    if req.method not in {"GET", "OPTIONS"}:
                        writes.append((req.method, url.path))
                        return route.abort()
                    if url.hostname == "127.0.0.1" and req.method == "GET":
                        return route.continue_()
                    if url.hostname == "raw.githubusercontent.com" and "audiobook-queue.json" in url.path:
                        response = queue_data()
                    elif url.path.endswith("/actions/runs"):
                        response = {"workflow_runs": action_data()}
                    elif url.path.endswith("/status"):
                        response = {"requests": operations()}
                    else:
                        response = {"jobs": [], "artifacts": []}
                    route.fulfill(headers={"access-control-allow-origin": "*"}, json=response)

                context.route("**/*", intercept)
                page = context.new_page()
                page.on("pageerror", lambda exc: errors.append(str(exc)))
                page.goto(f"http://127.0.0.1:{server.server_port}")
                page.locator("#runs-body").get_by_text("查看 Run #801").wait_for(state="attached")
                page.locator("#audio-operations-show").click()
                panel = page.locator("#audio-operation-panel")
                panel.locator(".audio-operation-item").nth(5).wait_for()
                rows = [r.inner_text() for r in panel.locator(".audio-operation-item").all()]
                assert len(rows) == 6
                if args.baseline:
                    assert all("已打包為 GitHub Artifact" in rows[i] for i in (3, 4, 5)), rows
                    if args.evidence:
                        export=panel.locator(".audio-operation-item").nth(3)
                        export.scroll_into_view_if_needed()
                        export.screenshot(path=str(args.evidence/f"receipts-export-before-{width}.png"))
                else:
                    assert "指令已收件，等待排程" in rows[0] and "不是影片已開始製作" in rows[0]
                    assert "工作機正在處理指令" in rows[1] and "以作品的後製 Run 為準" in rows[1]
                    assert "指令處理完成" in rows[2] and "不代表影片已完成、上傳或已有資訊卡" in rows[2]
                    assert "尚未確認該次執行及 ZIP" in rows[3] and "#999" not in rows[3] and "#998" not in rows[3]
                    assert "Run #801" in rows[4] and "是否仍可下載" in rows[4]
                    assert "Run #802" in rows[5] and "仍可下載" not in rows[5] and "ZIP 尚未確認" in rows[5]
                    assert all("已打包為" not in row for row in rows)
                    assert panel.locator("a[href]").count()==0, "The receipt must not add a repo link"
                    if args.evidence:
                        for label,pos in (("pending",0),("export-after",3),("export-matched",4)):
                            item=panel.locator(".audio-operation-item").nth(pos)
                            item.scroll_into_view_if_needed()
                            item.screenshot(path=str(args.evidence/f"receipts-{label}-{width}.png"))
                panel.locator("#audio-operation-hide").click()
                page.locator("#guide-book").select_option("preflight")
                page.locator("#selected-task-progress").click()
                summary = page.locator("#progress-detail")
                if args.baseline:
                    assert "執行 Run：101" in summary.inner_text()
                else:
                    assert "後製 Run：尚未確認" in summary.inner_text()
                    assert "後製 Run #101" not in summary.inner_text()
                page.locator("#progress-close").click()
                page.locator("#guide-book").select_option("stale")
                page.locator("#selected-task-progress").click()
                if args.baseline:
                    assert "執行 Run：101" in summary.inner_text()
                else:
                    assert "後製 Run：尚未確認" in summary.inner_text()
                    assert "後製 Run #101" not in summary.inner_text()
                page.locator("#progress-close").click()
                page.locator("#guide-book").select_option("rendering")
                page.locator("#selected-task-progress").click()
                if not args.baseline:
                    assert "後製 Run #201：GitHub 回報執行中" in summary.inner_text()
                    if args.evidence:
                        summary.screenshot(path=str(args.evidence/f"receipts-run-after-{width}.png"))
                assert not errors and not writes, (errors, writes)
                print(f"{width}: {'before: false archive readiness and generic prior-stage Run' if args.baseline else 'after: queued / worker / command complete / matched export and real stage separated; no writes'}")
                context.close()
            browser.close()
    finally:
        server.shutdown()
        server.server_close()


if __name__ == "__main__":
    main()
