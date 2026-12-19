"""Prepare local A/B artifacts: copy clips, probe streams, extract contact sheets and blind comparisons."""
import json
import shutil
import subprocess
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent
FFMPEG = r"D:/promo-tools/bin/ffmpeg.exe"
FFPROBE = r"D:/promo-tools/bin/ffprobe.exe"
TIMES = [0.0, 0.55, 1.1, 1.65, 2.2, 2.75, 3.3, 3.85, 4.35]
BLIND_TIMES = [0.0, 0.8, 1.6, 2.4, 3.2, 4.0]


def find_video(value):
    if isinstance(value, str):
        return value if value.lower().endswith(".mp4") else None
    if isinstance(value, dict):
        for key in ("video", "file", "path", "output"):
            if key in value:
                found = find_video(value[key])
                if found:
                    return found
        for item in value.values():
            found = find_video(item)
            if found:
                return found
    if isinstance(value, list):
        for item in value:
            found = find_video(item)
            if found:
                return found
    return None


def resolve_video(job, base):
    result = job.get("result") or {}
    path = find_video(result)
    if not path:
        raise RuntimeError(f"no video path in job {job.get('id')}")
    for candidate in (Path(path), Path(base) / path, Path(base) / "FreeVideo" / path, Path(base) / "output" / path):
        if candidate.exists():
            return candidate
    raise FileNotFoundError(path)


def extract_frame(video, t, dst):
    subprocess.run([FFMPEG, "-y", "-ss", f"{t}", "-i", str(video), "-frames:v", "1", "-vf", "scale=480:-2", "-q:v", "3", str(dst)],
                   check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def label(img, text):
    draw = ImageDraw.Draw(img)
    draw.rectangle([4, 4, 4 + 12 * len(text), 26], fill=(0, 0, 0))
    draw.text((9, 8), text, fill=(255, 255, 255))


def main():
    manifest = json.loads((ROOT / "jobs.json").read_text(encoding="utf-8"))
    status = json.loads((ROOT / "job-status.json").read_text(encoding="utf-8"))
    base = Path(r"D:/ComfyUI-aki/ComfyUI-aki-v3.2/ComfyUI/output")
    clips = ROOT / "clips"
    frames = ROOT / "frames"
    blind_dir = ROOT / "blind"
    for folder in (clips, frames, blind_dir):
        folder.mkdir(exist_ok=True)
    report = {"clips": {}, "cases": {}}
    for case_key in ("case1", "case2"):
        case = manifest[case_key]
        for variant in ("A", "B"):
            job_id = case[variant]["job"]
            job = status[job_id]
            video = resolve_video(job, base)
            dst = clips / f"{case_key}-{variant}.mp4"
            shutil.copyfile(video, dst)
            probe = json.loads(subprocess.check_output([
                FFPROBE, "-v", "error", "-show_entries",
                "format=duration,size:stream=codec_type,codec_name,width,height,r_frame_rate,sample_rate,channels",
                "-of", "json", str(dst)], text=True))
            has_audio = any(s.get("codec_type") == "audio" for s in probe.get("streams", []))
            sheet = Image.new("RGB", (480 * 3, 270 * 3), (10, 12, 18))
            for i, t in enumerate(TIMES[:9]):
                fp = frames / f"{case_key}-{variant}-{t:.2f}.jpg"
                extract_frame(dst, min(t, float(probe["format"]["duration"]) - 0.05), fp)
                im = Image.open(fp).convert("RGB")
                if im.height != 270:
                    im = im.resize((480, 270))
                label(im, f"t={t:.2f}s")
                sheet.paste(im, ((i % 3) * 480, (i // 3) * 270))
            sheet_path = frames / f"{case_key}-{variant}-sheet.jpg"
            sheet.save(sheet_path, quality=88)
            report["clips"][f"{case_key}-{variant}"] = {
                "job": job_id, "status": job.get("status"), "source": str(video), "file": str(dst),
                "duration": float(probe["format"]["duration"]), "has_audio": has_audio,
                "streams": probe.get("streams", []), "sheet": str(sheet_path),
                "error": job.get("error"),
            }
            print(case_key, variant, job_id, job.get("status"), f"{float(probe['format']['duration']):.3f}s", "audio" if has_audio else "NO_AUDIO")
        order = manifest["blind_order"][case_key]
        left = clips / f"{case_key}-{order['clip1']}.mp4"
        right = clips / f"{case_key}-{order['clip2']}.mp4"
        blind = Image.new("RGB", (480 * 2, 292 * (len(BLIND_TIMES) + 1)), (10, 12, 18))
        for col, name in ((0, "clip 1"), (1, "clip 2")):
            cell = Image.new("RGB", (480, 32), (20, 24, 34))
            label(cell, name)
            blind.paste(cell, (col * 480, 0))
        for row, t in enumerate(BLIND_TIMES):
            for col, path in ((0, left), (1, right)):
                fp = blind_dir / f"{case_key}-{col}-{row}.jpg"
                dur = float(subprocess.check_output([FFPROBE, "-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", str(path)], text=True).strip())
                extract_frame(path, min(t, dur - 0.05), fp)
                im = Image.open(fp).convert("RGB")
                if im.height != 270:
                    im = im.resize((480, 270))
                label(im, f"t={t:.1f}s")
                blind.paste(im, (col * 480, 32 + row * 292))
        blind_path = blind_dir / f"{case_key}-blind.jpg"
        blind.save(blind_path, quality=90)
        report["cases"][case_key] = {"order": order, "blind_sheet": str(blind_path)}
    (ROOT / "artifacts.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print("artifacts written")


if __name__ == "__main__":
    main()
