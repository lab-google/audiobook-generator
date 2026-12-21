"""Browser E2E against the LIVE deployed Pages site and unmocked queue.

Read-only. Never dispatch a job, write the queue, or store copyrighted chapter text.
Works with any live queue state (including empty pending queue after deleting tasks).
"""
import json
import os
import shutil
import time
from pathlib import Path

import requests
from playwright.sync_api import sync_playwright

SITE = "https://lab-google.github.io/audiobook-generator/"
QUEUE = ("https://raw.githubusercontent.com/lab-google/audiobook-generator/"
         "automation-state/audiobook-queue.json")
OUTPUT = Path("ui-test-screenshots")


def inspect_queue():
    response = requests.get(
        QUEUE, params={"check": str(time.time_ns())}, timeout=25,
        headers={"Cache-Control": "no-cache"})
    response.raise_for_status()
    queue = response.json()
    pending = list(queue.get("queue") or [])
    completed = list(queue.get("completed") or [])
    return queue.get("revision"), pending, completed


def inspect_site(browser, pending, completed):
    page = browser.new_page(viewport={"width": 1440, "height": 900}, locale="zh-TW")
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    try:
        response = page.goto(SITE + "?real_queue_e2e=" + str(time.time_ns()),
                             wait_until="domcontentloaded", timeout=60000)
        assert response and response.status == 200, "Live site did not return HTTP 200"
        page.wait_for_function("""() => {
          const pill = document.querySelector('#connection-pill')?.textContent || '';
          return pill.includes('雲端已同步') || document.querySelectorAll('#queue-body tr').length > 0;
        }""", timeout=60000)
        assert not errors, ("Browser JavaScript errors on initial load", errors)

        OUTPUT.mkdir(parents=True, exist_ok=True)
        page.screenshot(path=str(OUTPUT / "audio-live-queue.png"), full_page=True)

        summary = {
            "page": page.url,
            "pending_count": len(pending),
            "completed_count": len(completed),
            "javascript_errors": errors,
        }

        if pending:
            sample = pending[0]
            task_id = sample["task_id"]
            selector = f'#queue-body tr[data-task-id="{task_id}"]'
            page.locator(selector).wait_for(timeout=30000)
            row = page.locator(selector)
            status = row.locator(".status").first.inner_text()
            detail = row.locator("small").first.inner_text()
            expected = page.evaluate("""id => {
              const task=(queue.queue||[]).concat(queue.completed||[]).find(t=>t.task_id===id);
              if(!task)return null;
              return {status:statusName(task.status),
                      scrape:stageBadge(task,'scrape'),
                      cover:stageBadge(task,'cover')};
            }""", task_id)
            assert expected, "Sample pending book is missing from browser queue"
            assert status == expected["status"], ("UI displayed stale task status", status, expected)
            assert "TXT " + expected["scrape"] in detail, (detail, expected)
            assert "封面 " + expected["cover"] in detail, (detail, expected)
            summary["sample_task_id"] = task_id
            summary["sample_status"] = status
        else:
            empty_text = page.locator("#queue-body").inner_text()
            assert "目前沒有待製作小說" in empty_text, f"Expected empty pending state, got: {empty_text}"

        if completed:
            page.locator("#gui-queue-completed-tab").click()
            page.locator("#completed-list tr[data-task-id]").first.wait_for(timeout=15000)
            rendered_completed = page.locator("#completed-list tr[data-task-id]").count()
            assert rendered_completed == len(completed), (
                f"Completed count mismatch: UI={rendered_completed}, queue={len(completed)}"
            )
            summary["completed_rendered"] = rendered_completed

        assert not errors, ("Browser JavaScript errors", errors)
        print("LIVE_QUEUE_UI_PASS " + json.dumps(summary, ensure_ascii=False), flush=True)
        return summary
    finally:
        try:
            OUTPUT.mkdir(parents=True, exist_ok=True)
            page.screenshot(path=str(OUTPUT / "audio-live-final-state.png"), full_page=True)
        except Exception:
            pass
        page.close()


def main():
    revision, pending, completed = inspect_queue()
    binary = next((b for name in ("google-chrome", "chromium", "chromium-browser")
                   if (b := shutil.which(name))), None)
    assert binary, "No Chrome/Chromium executable found on GitHub runner"
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(
            headless=True, executable_path=binary, args=["--no-sandbox"])
        try:
            inspect_site(browser, pending, completed)
        finally:
            browser.close()
    line = (
        f"Live Pages browser E2E: PASS; queue revision {revision}; "
        f"pending={len(pending)}; completed={len(completed)}."
    )
    print(line, flush=True)
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        with open(summary, "a", encoding="utf-8") as out:
            out.write("\n### 真實 AUDIO 網站使用驗收（未使用模擬佇列）\n\n")
            out.write(f"- **結果：PASS**; queue revision {revision}\n")
            out.write(f"- 待製作：{len(pending)} 本；已完成：{len(completed)} 本；0 筆 JS 錯誤\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
