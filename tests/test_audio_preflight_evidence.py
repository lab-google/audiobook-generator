"""Real producers, read-only stubbed GitHub: queue approval still reaches the form."""
from datetime import datetime,timedelta,timezone
from io import BytesIO
import json
from pathlib import Path
import subprocess
import sys
from unittest.mock import Mock
from zipfile import ZipFile

from src.cloud_queue import add_tasks,confirm_preflight_review,empty_queue,new_task,update_task
from src.queue_dispatcher import Dispatcher
from tools.audio_review_evidence import validate_review_evidence

ROOT=Path(__file__).resolve().parents[1]


def test_producer_receipt_round_trip_against_frontend(tmp_path,monkeypatch):
    title="Original test"
    task=new_task("https://czbooks.net/n/original-fixture", title,1,1)
    task_id=task["task_id"]
    q=add_tasks(empty_queue(),[task])
    dispatcher=Dispatcher("fixture/repo","inert-fixture")
    dispatcher.dispatch_discovery_delays=(0,)
    dispatcher.store=Mock()
    dispatcher.store.load.return_value=(q,"old-local-fixture")
    dispatcher.profile_store=Mock()
    dispatcher.profile_store.load.return_value=({"books":{}},None)
    dispatcher.request=Mock(return_value={})
    def discovered(id):
        return {"id":id,"name":"工作｜"+task_id,"status":"in_progress",
                "created_at":(datetime.now(timezone.utc)+timedelta(seconds=2)).isoformat()}
    # Deliberately use strings at the provider adapter boundary: the producer
    # must persist numeric IDs, not place differing types on the two receipts.
    dispatcher.runs=Mock(side_effect=[[],[discovered("103")]])
    dispatcher.cover_runs=Mock(side_effect=[[],[discovered("104")]])
    dispatcher.dispatch_next(q)
    produced=dispatcher.store.save.call_args_list[-1].args[0]["queue"][0]
    assert type(produced["scrape_run_id"]) is int and produced["scrape_run_id"]==103
    assert type(produced["cover_run_id"]) is int and produced["cover_run_id"]==104
    assert produced["stages"]["scrape"]["run_id"]==103 and produced["stages"]["cover"]["run_id"]==104
    assert dispatcher.request.call_count==2 # Only stubbed, no network possible.

    raw_dir=tmp_path/"raw"; raw_dir.mkdir()
    (raw_dir/(title+"_chapter_1_raw.txt")).write_text("Opening\nThe lantern swung over the walkway and lit every stone.",encoding="utf-8")
    file=tmp_path/"ad-candidates-full-book.json"
    subprocess.run([sys.executable,str(ROOT/"src/ad_review_report.py"),"--raw-dir",str(raw_dir),
                    "--output",str(file),"--task-id",task_id,"--worker-id","-1"],check=True)
    receipt=json.loads(file.read_text(encoding="utf-8"))
    assert len(receipt["raw_fingerprint"])==64 and receipt["chapters"]==[1]
    stream=BytesIO()
    with ZipFile(stream,"w") as zip_file:
        zip_file.writestr(file.name,file.read_bytes())
    response=Mock()
    response.__enter__=Mock(return_value=response);response.__exit__=Mock(return_value=False)
    response.iter_content.return_value=[stream.getvalue()]
    monkeypatch.setattr("tools.audio_review_evidence.requests.get",Mock(return_value=response))
    api=Mock(return_value={"artifacts":[{"name":"scrape-review-"+task_id,"archive_download_url":"fixture-only://archive"}]})
    for stage in ("scrape","cover"):
        produced["stages"][stage]["status"]="completed"
    ready=update_task({"queue":[produced],"completed":[]},task_id,status="waiting_review",workflow_phase="preflight")
    current=ready["queue"][0]
    review=validate_review_evidence({"evidence":{"task_id":task_id,"raw_fingerprint":receipt["raw_fingerprint"]}},
                                    current,"fixture-only","fixture/repo",api)
    reviewed=confirm_preflight_review(ready,task_id,103,104,{"status":"approved",**review})
    wire=json.dumps(reviewed["queue"][0])
    assert json.loads(wire)["ad_review"]["raw_fingerprint"]==receipt["raw_fingerprint"]
    program="""const fs=require('fs'); const js=fs.readFileSync(process.argv[1],'utf8');
    const piece=js.slice(js.indexOf('function productionPreflight('),js.indexOf('function postProductionReceipt('));
    const task=JSON.parse(process.argv[2]);
    const ready=eval(piece+';productionPreflight(task)').state;
    task.cover_run_id=105;task.stages.cover.run_id=105;
    console.log(JSON.stringify([ready,eval(piece+';productionPreflight(task)').state]));"""
    assert json.loads(subprocess.check_output(["node","-e",program,str(ROOT/"docs/site/app.js"),wire]))==["ready","stale"]
