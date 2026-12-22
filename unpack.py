"""Turns media/iamf.mp4 (video + IAMF audio) into the files the player reads, using FFmpeg.

windows/Unpack.cs does the same for the Windows program: keep the two in step.
"""
import hashlib, os, re, shutil, subprocess, sys

SOURCE, VIDEO, MOBILE, AMBI, HEAD = "iamf.mp4", "video.mp4", "video-mobile.mp4", "ambisonic.wav", "headlocked.wav"
AUDIO, AUDIO_STAMP = "audio-mobile.bin", "audio-mobile.txt"   # compressed audio for phones, and which WAV files it came from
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


def read_date(media):
    """Modification time of the unpacked iamf.mp4. None if an older version of the player wrote the file."""
    with open(os.path.join(media, STAMP)) as f: return next((l.split()[1] for l in f if l.startswith("date ")), None)


def tool(name):
    if not shutil.which(name):
        raise Problem("FFmpeg is needed to unpack iamf.mp4. Install it, then start the player again:\n"
                      "    Mac:     brew install ffmpeg\n    Windows: winget install Gyan.FFmpeg\n    Linux:   use your package manager")
    return name


def ffmpeg(media, args, background=False):
    # In the background: low priority and no progress line, so that playback is not disturbed.
    cmd = (["nice", "-n", "10"] if background and os.name == "posix" else []) + [tool("ffmpeg"), "-v", "error"] + ([] if background else ["-stats"])
    if subprocess.run(cmd + ["-nostdin", "-y"] + args, cwd=media).returncode: raise Problem("FFmpeg failed: see the message above.")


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
    # The fingerprint only covers the two ends of the file: a new mix can have the same size and the same ends, but not the same date.
    date = str(int(os.path.getmtime(path(SOURCE))))
    if mark == source and made - {MOBILE} <= ours and read_date(media) in (None, date): return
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
            f.write(f"source {mark}\ndate {date}\n" + "".join(f"{n} {os.path.getsize(path(p))}\n" for n, p in parts.items()))
        for n, p in parts.items(): os.replace(path(p), path(n))
    finally:
        for p in parts.values():
            if os.path.exists(path(p)): os.remove(path(p))
    print(f"  Done: {len(ambi)} ambisonic channels" + (" + head-locked stereo." if head is not None else "."))


def probe(media, name, stream, entry):
    r = subprocess.run([tool("ffprobe"), "-v", "error", "-select_streams", stream, "-show_entries", "stream=" + entry, "-of", "default=nk=1:nw=1", name], cwd=media, capture_output=True, text=True)
    return int(r.stdout.split()[0]) if r.stdout.split() else 0


def audio_source(media):
    """Identifies the current WAV files, so that a new export is noticed."""
    names = [n for n in (AMBI, HEAD) if os.path.exists(os.path.join(media, n))]
    return " ".join(f"{n}:{os.path.getsize(os.path.join(media, n))}:{int(os.path.getmtime(os.path.join(media, n)))}" for n in names)


def audio_hash(media):
    h = hashlib.sha256()
    for n in (AMBI, HEAD):
        if os.path.exists(os.path.join(media, n)):
            with open(os.path.join(media, n), "rb") as f:
                while d := f.read(1 << 20): h.update(d)
    return h.hexdigest()


def write_audio_stamp(media, source, digest):
    with open(os.path.join(media, AUDIO_STAMP), "w") as f: f.write(f"{source}\n{digest}\n")


def audio_is_current(media):
    """Dates change when the folder is zipped or copied: if only they differ, the content decides."""
    try:
        with open(os.path.join(media, AUDIO_STAMP)) as f: old = f.read().splitlines()
        if not old or not os.path.exists(os.path.join(media, AUDIO)): return False
        now, sizes = audio_source(media), lambda s: [x.rsplit(":", 1)[0] for x in s.split()]
        if old[0] == now and len(old) > 1: return True
        if old[0] != now and (len(old) < 2 or sizes(old[0]) != sizes(now)): return False
        digest = audio_hash(media)
        if old[0] != now and old[1] != digest: return False
    except OSError: return False
    try: write_audio_stamp(media, now, digest)
    except OSError: pass
    return True


def make_audio(media):
    """Phones on slow Wi-Fi cannot keep up with uncompressed audio: makes an Opus copy, about ten times smaller.

    Every channel is coded on its own (mapping family 255) at a constant 96 kbps, so the channels stay aligned
    and every 20 ms packet has the same size: 240 bytes per channel. The file is just the packets in a row,
    and web/player.js finds any instant with a multiplication.
    """
    path = lambda n: os.path.join(media, n)
    if not os.path.exists(path(AMBI)) or audio_is_current(media): return
    n, part = probe(media, AMBI, "a:0", "channels"), "part-" + AUDIO
    if n not in (4, 9, 16): return
    print("  Preparing a compressed copy of the audio for phones...\n", flush=True)
    source, digest, head = audio_source(media), audio_hash(media), os.path.exists(path(HEAD))
    # FFmpeg cannot merge channels without a layout, so they get an arbitrary one (a mask of the first n speakers):
    # it overlaps with stereo, which makes amerge keep the input order.
    f = "[0:a]channelmap=map=" + "|".join(map(str, range(n))) + f":channel_layout={hex((1 << n) - 1)}"
    f += "[a];[1:a]apad[h];[a][h]amerge=inputs=2,aresample=48000[o]" if head else ",aresample=48000[o]"
    try:
        ffmpeg(media, ["-i", AMBI] + (["-i", HEAD] if head else []) + ["-filter_complex", f, "-map", "[o]", "-c:a", "libopus", "-mapping_family", "255",
                       "-b:a", str(96000 * (n + 2 * head)), "-vbr", "off", "-frame_duration", "20", "-application", "audio", "-f", "data", part], background=True)
        os.replace(path(part), path(AUDIO))
        write_audio_stamp(media, source, digest)
    finally:
        if os.path.exists(path(part)): os.remove(path(part))


def make_mobile(media):
    """Phones cannot play videos wider than 4096 pixels: makes a smaller copy if it is needed and missing."""
    path = lambda n: os.path.join(media, n)
    part = "part-" + MOBILE              # the page looks for this name to know that the copy is on its way
    if os.path.exists(path(MOBILE)) or not os.path.exists(path(VIDEO)): return
    if probe(media, VIDEO, "v:0", "width") <= 4096: return
    print(f"  Preparing media/{MOBILE}, a lighter copy for phones. You can already watch on this computer...\n", flush=True)
    size = r"=w=min(4096\,iw):h=min(2048\,ih)"
    # H.265 first: at about 4 Mbps it looks like H.264 at 14, and 2.4 GHz Wi-Fi can carry it. H.264 is for FFmpeg builds without x265.
    fit = "scale" + size + ",format=yuv420p"
    ways = [(["-hwaccel", "videotoolbox"] if sys.platform == "darwin" else [], fit,
             ["libx265", "-preset", "medium", "-x265-params", "log-level=error", "-b:v", "3500k", "-maxrate", "4500k", "-bufsize", "9M", "-tag:v", "hvc1"]),
            ([], fit, ["libx264", "-preset", "fast", "-crf", "21", "-maxrate", "15M", "-bufsize", "30M"])]
    if sys.platform == "darwin":        # all on the GPU: much faster
        ways.insert(1, (["-hwaccel", "videotoolbox", "-hwaccel_output_format", "videotoolbox_vld"], "scale_vt" + size, ["h264_videotoolbox", "-profile:v", "high", "-b:v", "15M", "-maxrate", "20M", "-bufsize", "30M"]))
    try:
        for i, (decode, scale, encode) in enumerate(ways):
            try:
                ffmpeg(media, decode + ["-i", VIDEO, "-map", "0:v:0", "-an", "-vf", scale, "-c:v"] + encode +
                       ["-g", "50", "-write_tmcd", "0", "-movflags", "+faststart", part], background=True); break
            except Problem:
                if i == len(ways) - 1: raise
        if VIDEO in read_stamp(media)[2]:
            with open(path(STAMP), "a") as f: f.write(f"{MOBILE} {os.path.getsize(path(part))}\n")
        os.replace(path(part), path(MOBILE))
        print("  The copy for phones is ready.\n", flush=True)
    finally:
        if os.path.exists(path(part)): os.remove(path(part))


def prepare(media):
    try:
        for n in (MOBILE, AUDIO):                    # left over from an interrupted start
            if os.path.exists(os.path.join(media, "part-" + n)): os.remove(os.path.join(media, "part-" + n))
        unpack(media)
    except (Problem, OSError) as e: print(f"\n  Problem with the media folder: {e}")
    # An old compressed copy must not be played instead of new WAV files.
    try:
        if os.path.exists(os.path.join(media, AUDIO)) and not audio_is_current(media): os.remove(os.path.join(media, AUDIO))
    except OSError as e: print(f"\n  Problem with the media folder: {e}")


def prepare_mobile(media):
    if not shutil.which("ffprobe") or not shutil.which("ffmpeg"):
        if not all(os.path.exists(os.path.join(media, n)) for n in (MOBILE, AUDIO)):
            print("  FFmpeg is not installed: phones may load slowly, or fail with videos wider than 4096 pixels.\n", flush=True)
        return
    for make in (make_audio, make_mobile):
        try: make(media)
        except (Problem, OSError) as e: print(f"  The copy for phones could not be made: {e}\n", flush=True)
