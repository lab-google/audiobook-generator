"""Render an original short preview with the real media core, never an upload.

Only fixed original material, local FFmpeg voice, local fonts and local files.
The job wrapper also removes credentials and turns off networking; this CLI
does not initialize a queue, YouTube, HF, an OIDC client or a remote renderer.
"""
import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import wave
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont
from src.artifact_validation import validate_srt, validate_video
from src.part_builder import merge_part_videos, partition_chapters
from src.subtitle_gen import generate_chapter_srt, merge_srts
from src.video_gen import generate_chapter_video

TITLE = "The Clockmaker's Lantern"
CHAPTERS = (
    ("The bridge", ("A lantern swung above the little bridge.", "Each time it moved the clockmaker",
                    "saw the next plank.", "Halfway across she stopped",
                    "and held the light", "for the old dog behind her.")),
    ("Dawn", ("The clock struck dawn.", "They made it safely home.", "On the clocks that morning",
              "the minute hands pointed", "in different directions but",
              "the little brass lantern", "still shone above the door.")),
)

def no_network(event, _args):
    if event.startswith("socket.") or event == "urllib.Request":
        raise RuntimeError("Network operations are not allowed in the offline preview.")

def card(path, label, number):
    image = Image.new("RGB",(1280,720),("#172e44","#683e3a")[number-1])
    draw = ImageDraw.Draw(image)
    font = lambda size: ImageFont.truetype("DejaVuSans.ttf",size)
    draw.rounded_rectangle((70,105,1210,453),radius=35,fill="#f8edc8")
    draw.text((115,156),TITLE,fill="#24374c",font=font(53))
    draw.text((115,280),f"Chapter {number} / {label}",fill="#5a4b40",font=font(38))
    image.save(path,"JPEG",quality=90)

def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def render(out):
    # Fixed inputs only. Subprocesses use local filter sources or ordinary
    # local filenames; CI additionally gives the render a private network namespace.
    sys.addaudithook(no_network)
    if out.exists() and any(out.iterdir()):
        raise ValueError("Choose an empty output directory; existing work is never overwritten.")
    out.mkdir(exist_ok=True,parents=True)
    with tempfile.TemporaryDirectory() as temp:
        root=Path(temp); w=root/"Reader's workshop"
        for folder in ["Audio","Images","Video","Subtitles"]:
            (w/folder).mkdir(parents=True)
        clips=[]; srts=[]; lengths=[]
        for n,(name,lines) in enumerate(CHAPTERS,1):
            stem=f"{TITLE}_chapter_{n}"
            wav=w/"Audio"/(stem+".wav"); jpg=w/"Images"/(stem+".jpg"); srt=w/"Subtitles"/(stem+".srt")
            # Use real per-utterance WAV boundaries (the normal subtitle
            # generator's input), not a guessed timeline across a paragraph.
            chunks=[]
            with wave.open(str(wav),"wb") as full:
                full.setparams((1,2,24000,0,"NONE","not compressed"))
                for k,line in enumerate(lines,1):
                    txt=root/f"speech-{n}-{k}.txt"; txt.write_text(line,encoding="ascii")
                    clip=root/f"speech-{n}-{k}.wav"
                    subprocess.run(["ffmpeg","-nostdin","-v","error","-f","lavfi","-i",f"flite=textfile={txt.name}:voice=slt",
                                    "-ac","1","-ar","24000",str(clip)],cwd=root,check=True)
                    with wave.open(str(clip),"rb") as src:
                        if (src.getnchannels(),src.getsampwidth(),src.getframerate())!=(1,2,24000):
                            raise RuntimeError("Preview utterance format changed")
                        full.writeframes(src.readframes(src.getnframes()))
                    chunks.append(str(clip))
            generate_chapter_srt(chunks,lines,str(srt));card(jpg,name,n)
            if n==1: shutil.copyfile(jpg,out/"thumbnail.jpg")
            clip,duration=generate_chapter_video(TITLE,str(wav),str(w),str(w/"Video"),[])
            if not clip or not duration: raise RuntimeError(f"No rendered video for chapter {n}")
            validate_srt(str(srt),duration);clips.append(clip);srts.append(str(srt))
        parts=partition_chapters(clips)
        if len(parts)!=1 or [i["chap_num"] for i in parts[0]["items"]]!=[1,2]:
            raise RuntimeError("Both original chapters must be present and ordered.")
        # Keep core part registries in the disposable working directory.
        final=root/"parts"/"preview.mp4"
        if not merge_part_videos(parts[0],str(final)):raise RuntimeError("Part assembly failed")
        shutil.copyfile(final,out/"preview.mp4")
        lengths=[float(i["dur"]) for i in parts[0]["items"]]
        merge_srts(srts,lengths,str(out/"captions.srt"))
        validate_video(str(final),sum(lengths),expected_resolution=(1280,720),expected_video_codec="h264",expected_audio_codec="aac")
        validate_srt(str(out/"captions.srt"),sum(lengths))
        cues=(out/"captions.srt").read_text(encoding="utf-8").strip().split("\n\n")
        if len(cues)!=sum(len(lines) for _,lines in CHAPTERS) or any(len(c.splitlines()[2:])>2 for c in cues):
            raise RuntimeError("An original preview subtitle is missing or exceeds the two-line safe area")
        # Decode every stream, not merely the container header.
        subprocess.run(["ffmpeg","-nostdin","-v","error","-xerror","-i",str(final),"-map","0:v","-map","0:a",
                        "-fps_mode","passthrough","-threads","1","-f","null",os.devnull],check=True)
        info=json.loads(subprocess.check_output(["ffprobe","-v","error","-show_entries",
            "format=duration:stream=codec_type,codec_name,width,height","-of","json",str(final)]))
        readme=out/"publication-plan.txt"
        readme.write_text(f"{TITLE}\nOriginal offline preview. No upload or metadata change was performed.\n"
            f"00:00 Chapter 1 / {CHAPTERS[0][0]}\n00:{int(lengths[0]):02d} Chapter 2 / {CHAPTERS[1][0]}\n"
            "Native YouTube cards: after a real, authorized upload, add the complete public playlist card at 00:13 in Studio if eligible. "
            "Only later episodes also link the first public episode at 00:03. This preview is not a card receipt.\n",encoding="utf-8")
        receipt={"schema":1,"fixture":"original-clockmaker-v2","upload_attempted":False,"media":info,
                 "chapter_count":len(clips),"sha256":{p.name:digest(p) for p in sorted(out.iterdir())}}
        (out/"receipt.json").write_text(json.dumps(receipt,indent=2)+"\n",encoding="utf-8")
        print(json.dumps(receipt),flush=True)

if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out",required=True,type=Path)
    render(parser.parse_args().out.resolve())
