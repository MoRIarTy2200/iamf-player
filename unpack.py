"""Turns media/iamf.mp4 (video + IAMF audio) into the files the player reads, using FFmpeg.

windows/Unpack.cs does the same for the Windows program: keep the two in step.
"""
import hashlib, os, re, shutil, subprocess, sys

SOURCE, VIDEO, MOBILE, AMBI, HEAD = "iamf.mp4", "video.mp4", "video-mobile.mp4", "ambisonic.wav", "headlocked.wav"
STAMP = "iamf-unpacked.txt"      # which source the files came from, and their sizes


class Problem(Exception): pass


def parse(flat):
    """From "ffprobe -show_streams -show_stream_groups -of flat" to (ambisonic streams, gain dB, stereo stream or None, gain dB)."""
    g = {}
    for line in flat.splitlines():
        m = re.match(r"stream_groups\.stream_group\.(\d+)\.(.+?)=(.*)$", line.strip())
        if m: g.setdefault(int(m[1]), {})[m[2]] = m[3].strip('"')

    def db(v):
        a, _, b = (v or "0").partition("/"); return float(a) / float(b or 1)

    comp, elements, mixes = "components.component.0.", {}, []
    for n in sorted(g):
        d = g[n]
        if d.get("type") == "IAMF Audio Element": elements[int(d["id"], 16)] = d
        elif d.get("type") == "IAMF Mix Presentation":
            mix = {}
            for k, v in d.items():
                m = re.match(re.escape(comp) + r"(subcomponents\.subcomponent\.\d+\.)(pieces\.piece\.\d+\.)stream_id$", k)
                if m: mix[int(v)] = db(d.get(comp + m[1] + "default_mix_gain")) + db(d.get(comp + m[1] + m[2] + "default_mix_gain"))
            mixes.append(mix)
    # FFmpeg mixes up packets when an IAMF substream has the same ID as another track: an audio channel would
    # silently end up inside the video.
    ids = re.findall(r"^streams\.stream\.\d+\.id=(.*)$", flat, re.M)
    if elements and len(ids) != len(set(ids)):
        raise Problem("an audio substream has the same ID as another track, and FFmpeg cannot separate them. Export the file with different substream IDs.")
    if not elements: raise Problem("no IAMF audio found. Is it the output of an IAMF muxer? An old FFmpeg may also not recognise it.")
    scene = lambda e: elements[e].get(comp + "audio_element_type") == "1"
    mix = next((m for m in mixes if any(e in elements and scene(e) for e in m)), mixes[0] if mixes else {e: 0.0 for e in elements})
    ambi = stereo = None
    for e in sorted(mix):
        if e not in elements: continue
        d = elements[e]
        layout = d.get(comp + "subcomponents.subcomponent.0.channel_layout", "?")
        streams = [int(d[f"streams.stream.{i}.index"]) for i in range(int(d["nb_streams"]))]
        if scene(e):
            order = re.match(r"ambisonic ([123])$", layout)
            if not order or d.get(comp + "subcomponents.subcomponent.0.ambisonics_mode") != "0" or len(streams) != (int(order[1]) + 1) ** 2:
                raise Problem(f"unsupported ambisonic element ({layout}). It must be 1st to 3rd order, in mono mode.")
            if ambi: raise Problem("the mix has more than one ambisonic element.")
            ambi = (streams, mix[e])
        elif d.get(comp + "nb_layers") == "1" and layout in ("stereo", "binaural") and len(streams) == 1:
            if stereo: raise Problem("the mix has more than one stereo element.")
            stereo = (streams[0], mix[e])
        else: raise Problem(f"unsupported audio element ({layout}). Only ambisonics plus an optional stereo element can be played.")
    if not ambi: raise Problem("the mix has no ambisonic element.")
    return ambi + (stereo or (None, 0.0))


def audio_filter(ambi, ambi_db, head, head_db):
    vol = lambda db: f",volume={db:.4f}dB" if db else ""
    f = "".join(f"[0:{i}]" for i in ambi) + f"amerge=inputs={len(ambi)}{vol(ambi_db)}[ambi]"
    return f if head is None else f + f";[0:{head}]anull{vol(head_db)}[head]"


def fingerprint(path):
    size = os.path.getsize(path); h = hashlib.sha256(str(size).encode())
    with open(path, "rb") as f:
        h.update(f.read(1 << 20)); f.seek(max(0, size - (1 << 20))); h.update(f.read(1 << 20))
    return h.hexdigest()


def read_stamp(media):
    """Returns (source fingerprint, names of the files that we made and nobody has replaced)."""
    try:
        with open(os.path.join(media, STAMP)) as f: rows = [l.split() for l in f if len(l.split()) == 2]
    except OSError: return None, set(), set()
    size = lambda n: os.path.getsize(os.path.join(media, n)) if os.path.exists(os.path.join(media, n)) else -1
    source = next((v for k, v in rows if k == "source"), None)
    made = {k for k, v in rows if k in (VIDEO, MOBILE, AMBI, HEAD)}
    return source, made, {k for k, v in rows if k in made and str(size(k)) == v}


def tool(name):
    if not shutil.which(name):
        raise Problem("FFmpeg is needed to unpack iamf.mp4. Install it, then start the player again:\n"
                      "    Mac:     brew install ffmpeg\n    Windows: winget install Gyan.FFmpeg\n    Linux:   use your package manager")
    return name


def ffmpeg(media, args):
    if subprocess.run([tool("ffmpeg"), "-v", "error", "-stats", "-nostdin", "-y"] + args, cwd=media).returncode:
        raise Problem("FFmpeg failed: see the message above.")


def unpack(media):
    path = lambda n: os.path.join(media, n)
    if not os.path.exists(path(SOURCE)): return
    source, made, ours = read_stamp(media)
    theirs = [n for n in (VIDEO, AMBI, HEAD) if os.path.exists(path(n)) and n not in ours]
    if theirs:
        print(f"\n  media/{SOURCE} was not unpacked, because {', '.join(theirs)} would be overwritten.\n"
              "  The player uses those files. To use the IAMF file instead, move them out of the media folder.")
        return
    mark = fingerprint(path(SOURCE))
    if mark == source and made - {MOBILE} <= ours: return
    print(f"\n  Unpacking media/{SOURCE} (only the first time)...", flush=True)
    r = subprocess.run([tool("ffprobe"), "-v", "error", "-show_streams", "-show_stream_groups", "-of", "flat", SOURCE], cwd=media, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if r.returncode: raise Problem("FFmpeg cannot read the file: " + r.stderr.strip())
    ambi, ambi_db, head, head_db = parse(r.stdout)
    if shutil.disk_usage(media).free < os.path.getsize(path(SOURCE)) * 1.1: raise Problem("not enough free disk space.")
    parts = {VIDEO: "part-" + VIDEO, AMBI: "part-" + AMBI}
    if head is not None: parts[HEAD] = "part-" + HEAD
    wav = ["-c:a", "pcm_s24le", "-rf64", "auto"]
    try:
        ffmpeg(media, ["-i", SOURCE, "-filter_complex", audio_filter(ambi, ambi_db, head, head_db),
                       "-map", "0:v:0", "-c:v", "copy", "-movflags", "+faststart", "-write_tmcd", "0", parts[VIDEO],
                       "-map", "[ambi]"] + wav + [parts[AMBI]] + (["-map", "[head]"] + wav + [parts[HEAD]] if head is not None else []))
        for n in ours: os.remove(path(n))
        with open(path(STAMP), "w") as f:
            f.write(f"source {mark}\n" + "".join(f"{n} {os.path.getsize(path(p))}\n" for n, p in parts.items()))
        for n, p in parts.items(): os.replace(path(p), path(n))
    finally:
        for p in parts.values():
            if os.path.exists(path(p)): os.remove(path(p))
    print(f"  Done: {len(ambi)} ambisonic channels" + (" + head-locked stereo." if head is not None else "."))


def make_mobile(media):
    path = lambda n: os.path.join(media, n)
    if os.path.exists(path(MOBILE)) or not os.path.exists(path(VIDEO)): return
    print(f"\n  Making media/{MOBILE} (this can take several minutes)...", flush=True)
    part = "part-" + MOBILE
    size = r"=w=min(4096\,iw):h=min(2048\,ih)"
    ways = [([], "scale" + size + ",format=yuv420p", ["libx264", "-preset", "fast", "-crf", "19"])]
    if sys.platform == "darwin":        # all on the GPU: much faster
        ways.insert(0, (["-hwaccel", "videotoolbox", "-hwaccel_output_format", "videotoolbox_vld"], "scale_vt" + size, ["h264_videotoolbox", "-profile:v", "high", "-b:v", "40M"]))
    try:
        for i, (decode, scale, encode) in enumerate(ways):
            try:
                ffmpeg(media, decode + ["-i", VIDEO, "-map", "0:v:0", "-an", "-vf", scale, "-c:v"] + encode +
                       ["-maxrate", "50M", "-bufsize", "60M", "-g", "25", "-write_tmcd", "0", "-movflags", "+faststart", part]); break
            except Problem:
                if i == len(ways) - 1 or not shutil.which("ffmpeg"): raise
        if VIDEO in read_stamp(media)[2]:
            with open(path(STAMP), "a") as f: f.write(f"{MOBILE} {os.path.getsize(path(part))}\n")
        os.replace(path(part), path(MOBILE))
    finally:
        if os.path.exists(path(part)): os.remove(path(part))


def prepare(media, mobile):
    try:
        unpack(media)
        if mobile: make_mobile(media)
    except Problem as e: print(f"\n  Problem with the media folder: {e}")
