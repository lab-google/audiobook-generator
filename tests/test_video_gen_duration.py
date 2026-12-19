import os
import shutil
import subprocess
from pathlib import Path
import tempfile
import unittest
import wave
from unittest.mock import patch

from PIL import Image

from src.artifact_validation import ArtifactValidationError
from src.video_gen import SUBTITLE_FORCE_STYLE, generate_chapter_video


class VideoGenerationDurationTests(unittest.TestCase):
    def test_subtitle_style_changes_appearance_without_moving_position(self):
        self.assertIn("FontName=Noto Sans CJK SC", SUBTITLE_FORCE_STYLE)
        self.assertIn("Bold=1", SUBTITLE_FORCE_STYLE)
        self.assertIn("PrimaryColour=&H0000E8FF", SUBTITLE_FORCE_STYLE)
        self.assertIn("Outline=3", SUBTITLE_FORCE_STYLE)
        self.assertIn("Alignment=2,MarginV=45,MarginL=80,MarginR=80", SUBTITLE_FORCE_STYLE)

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "FFmpeg required")
    def test_subtitle_filter_keeps_display_titles_out_of_its_grammar(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory) / "Reader's workshop"
            title = "旅人's 旅途 [第一部], 再見"
            stem = f"{title}_chapter_1"
            for subdir in ("Images", "Subtitles", "Video"):
                (root / subdir).mkdir(parents=True)
            wav = root / f"{stem}.wav"
            with wave.open(str(wav), "wb") as audio:
                audio.setparams((1, 2, 24000, 0, "NONE", "not compressed"))
                audio.writeframes(bytes(48000))
            Image.new("RGB", (1280, 720), "navy").save(root / "Images" / f"{stem}.jpg")
            srt = root / "Subtitles" / f"{stem}.srt"
            cue = "1\n00:00:00,000 --> 00:00:01,000\nLantern at dawn\n"
            srt.write_text(cue, encoding="utf-8")
            with patch("src.video_gen.time.sleep"):
                output, duration = generate_chapter_video(title, str(wav), str(root), str(root / "Video"), [])
            self.assertEqual(Path(output), root / "Video" / f"{stem}.mp4")
            self.assertEqual(duration, 1.0)
            self.assertEqual(srt.read_text(encoding="utf-8"), cue)
            frame = subprocess.check_output(["ffmpeg", "-v", "error", "-i", output,
                                            "-frames:v", "1", "-threads", "1",
                                            "-pix_fmt", "rgb24", "-f", "rawvideo", "-"])
            # The chapter card is solid navy. Yellow pixels in the lower half
            # prove the original subtitle was actually burned into the MP4.
            pixels = Image.frombytes("RGB", (1280, 720), frame).crop((0, 360, 1280, 720))
            self.assertGreater(sum(r > 160 and g > 140 and b < 100 for r, g, b in pixels.getdata()), 20)

    @patch("src.video_gen.validate_video")
    @patch("src.video_gen.subprocess.run")
    def test_ffmpeg_output_is_capped_at_exact_wav_duration(self, run, _validate_video):
        with tempfile.TemporaryDirectory() as directory:
            book_title = "測試書"
            workspace = os.path.join(directory, "workspace")
            output_dir = os.path.join(workspace, "Video")
            image_dir = os.path.join(workspace, "Images")
            os.makedirs(output_dir)
            os.makedirs(image_dir)

            wav_path = os.path.join(directory, f"{book_title}_chapter_1.wav")
            with wave.open(wav_path, "wb") as audio:
                audio.setnchannels(1)
                audio.setsampwidth(2)
                audio.setframerate(24000)
                audio.writeframes(b"\0\0" * 30012)

            Image.new("RGB", (1280, 720), "navy").save(
                os.path.join(image_dir, f"{book_title}_chapter_1.jpg"), "JPEG"
            )

            def create_partial(command, **_kwargs):
                with open(command[-1], "wb") as handle:
                    handle.write(b"0" * 1001)

            run.side_effect = create_partial
            generate_chapter_video(book_title, wav_path, workspace, output_dir, [])

            command = run.call_args.args[0]
            self.assertNotIn("-shortest", command)
            duration_index = command.index("-t")
            self.assertEqual(command[duration_index + 1], "1.250500")
            self.assertEqual(duration_index, len(command) - 3)

    @patch("src.video_gen.validate_video")
    @patch("src.video_gen.subprocess.run")
    def test_invalid_cached_video_is_rebuilt(self, run, validate_video):
        with tempfile.TemporaryDirectory() as directory:
            book_title = "測試書"
            workspace = os.path.join(directory, "workspace")
            output_dir = os.path.join(workspace, "Video")
            image_dir = os.path.join(workspace, "Images")
            os.makedirs(output_dir)
            os.makedirs(image_dir)

            wav_path = os.path.join(directory, f"{book_title}_chapter_1.wav")
            with wave.open(wav_path, "wb") as audio:
                audio.setnchannels(1)
                audio.setsampwidth(2)
                audio.setframerate(24000)
                audio.writeframes(b"\0\0" * 24000)

            Image.new("RGB", (1280, 720), "navy").save(
                os.path.join(image_dir, f"{book_title}_chapter_1.jpg"), "JPEG"
            )
            output_video = os.path.join(output_dir, f"{book_title}_chapter_1.mp4")
            with open(output_video, "wb") as handle:
                handle.write(b"x" * 1001)

            validate_video.side_effect = [ArtifactValidationError("duration mismatch"), {"sha256": "a" * 64}]

            def create_partial(command, **_kwargs):
                with open(command[-1], "wb") as handle:
                    handle.write(b"n" * 1001)

            run.side_effect = create_partial
            generate_chapter_video(book_title, wav_path, workspace, output_dir, [])

            run.assert_called_once()
            with open(output_video, "rb") as handle:
                self.assertEqual(handle.read(1), b"n")


if __name__ == "__main__":
    unittest.main()
