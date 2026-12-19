"""Length-only frontend check must not drift from the backend's clean-text gate."""
import json
import subprocess
from pathlib import Path

import pytest

from src.artifact_validation import ArtifactValidationError, validate_text

ROOT=Path(__file__).resolve().parents[1]

@pytest.mark.parametrize("text",[
    "", "   \n\n\u202f\u001c", "等一下", "請假\n家中有事休息", "請假\n少於六字",
    "作者的話\n已完稿謝謝你", "abcdefghijklmnopqrst", "a\u0085"+19*"字", "😀"*20,
    "🌟\u3000"+18*"章",
])
def test_selected_chapter_preview_matches_existing_length_rule(tmp_path,text):
    path=tmp_path/"candidate_clean.txt"
    path.write_text(text,encoding="utf-8")
    try:
        validated=validate_text(path,clean=True)
    except ArtifactValidationError as err:
        standard="empty" if "no TTS segments" in str(err) else "too-short"
    else:
        standard="length-ok" if validated["characters"]>=20 else "short-note"
    source="""const input=JSON.parse(process.argv[1]);const m=require(process.argv[2]);console.log(JSON.stringify(m.checkCleanLength(input)));"""
    raw=subprocess.check_output(["node","-e",source,json.dumps(text),str(ROOT/"docs/site/cleaner-parity.js")])
    preview=json.loads(raw)
    assert preview=={"characters":len("".join(text.split())), "result":standard}
