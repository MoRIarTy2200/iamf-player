# IAMF Player

Watch a 360° video with head-tracked spatial audio in your browser, from files on your own computer. It is meant for checking IAMF / Eclipsa Audio mixes made of ambisonics plus an optional head-locked stereo track.

Give it the MP4 written by your IAMF muxer, or the separate video and WAV files. The ambisonic mix turns with your head, the head-locked one does not.

**It is not an IAMF renderer.** It extracts the audio elements and renders them with its own binaural filters, so the result can differ slightly from other IAMF players. Channel-based mixes such as 5.1 or 7.1.4 are not supported.

## Quick start

1. Download this repository (Code > Download ZIP) and extract it.
2. Put the output of your IAMF muxer into the `media` folder and call it `iamf.mp4`:

   ```
   iamf-player/
   ├── start-mac.command
   ├── start-windows.exe
   └── media/
       └── iamf.mp4
   ```

   The first start unpacks it, which needs [FFmpeg](https://ffmpeg.org) in a recent version (tested with 9.0): `brew install ffmpeg` on Mac (Python 3 is also needed), `winget install Gyan.FFmpeg` on Windows.

   **Without FFmpeg**, put the separate files there instead: `video.mp4`, `ambisonic.wav` and, if you have it, `headlocked.wav`. See [Media files](#media-files). To share a project with people who do not have FFmpeg, send them these unpacked files.
3. Start the player. It opens Google Chrome at `http://localhost:8360`.
   - **Mac:** double-click `start-mac.command`. If macOS blocks it, go to System Settings > Privacy & Security > Open Anyway.
   - **Windows 10/11:** double-click `start-windows.exe`. It is not signed, so Windows may show a warning: More info > Run anyway.
   - **Linux, or any system with Python 3:** `python3 server.py`

Use headphones. Drag to look around, scroll to zoom, press space to play or pause, F for full screen.

## Android phone or tablet

Phones on the same Wi-Fi can connect by default, with motion sensors and a Cardboard view.

1. Start the player on the computer as usual. On Mac and Linux this needs Python 3 and `openssl`.
2. In Chrome on the phone, open the `https://...:8443` address shown in the player window.
3. Chrome warns about the self-signed certificate: Advanced > Proceed. If Windows Firewall asks, allow access on private networks.

If the video keeps stopping to load, use 5 GHz Wi-Fi or connect the computer to the router with a cable: a phone needs about 6 Mbps, or 40 without the copies described in [Lighter copies for phones](#lighter-copies-for-phones).

If your network is too slow or blocks connections between devices, use USB: enable USB debugging, install `adb`, connect the phone, start the player on a Mac or Linux computer and open `http://localhost:8360` on the phone.

**While the player runs, anyone on the same network can open it, without a password.** To keep it on your computer only, start it with `--local`: `./start-mac.command --local`, `start-windows.exe --local` or `python3 server.py --local`.

## Media files

Everything goes into the `media` folder. Git ignores its contents, so your videos and audio stay on your computer.

### One file: `iamf.mp4`

FFmpeg unpacks it into the separate files below when you start the player. This happens once; if you replace `iamf.mp4`, it is unpacked again. The unpacked files take about as much space as the original. `iamf-unpacked.txt` records what was unpacked: leave it there.

The mix must contain one ambisonic element (1st to 3rd order, mono mode) and, optionally, one stereo element, which is treated as head-locked. The default mix gains are applied; gains that change over time are not.

### Or the separate files

These need no FFmpeg. Files you put here yourself are never overwritten: if `video.mp4` or one of the WAV files is yours, `iamf.mp4` is ignored.

| File | Required | What it is |
|---|---|---|
| `video.mp4` | yes | Equirectangular 360° video, 2:1, mono (not stereoscopic). Its own audio is ignored. |
| `ambisonic.wav` | yes | AmbiX mix (ACN/SN3D): 4, 9 or 16 channels (1st, 2nd or 3rd order). |
| `headlocked.wav` | no | Stereo mix that does not turn with the head. Same sample rate as `ambisonic.wav`. |
| `video-mobile.mp4` | no | Lighter copy of the video, used on phones and tablets. Made automatically if needed. |

All files must start at the same instant. WAV files can be 16, 24 or 32-bit PCM, or 32-bit float. H.264 video works almost everywhere; HEVC depends on the browser and hardware.

### Lighter copies for phones

The player makes these by itself, in the background, with FFmpeg. Phones wait for them, while the computer can already play the originals.

- `audio-mobile.bin`: the two WAV files compressed with Opus, about 2 Mbps instead of 21 for a 3rd order mix. Every channel is coded on its own, so directions are preserved. It is made again when the WAV files change (`audio-mobile.txt` keeps track of that).
- `video-mobile.mp4`: only if the video is wider than 4096 pixels, such as 8K, which phones cannot play. H.265 at about 4 Mbps, or H.264 at about 15 if your FFmpeg has no x265 encoder; it can take several minutes. If a phone cannot play H.265, put your own H.264 file there with this name. Delete the old copy if you replace `video.mp4` yourself, or to update one made by an older version.

## How it works

- `web/audio-worklet.js` plays the audio, rotates the ambisonic field and is the clock the video follows.
- `web/sh.js` computes the spherical harmonic rotation (up to 3rd order).
- `web/player.js` reads the WAV files in chunks and draws the video with WebGL 2.
- `unpack.py` and `windows/Unpack.cs` split `iamf.mp4` into video and WAV files with FFmpeg. The video is copied, not re-encoded.
- `server.py`, `server.pl` and `windows/Program.cs` are three equivalent local servers. They only expose `web` and `media`. The Perl one is used on Macs without Python: it cannot unpack `iamf.mp4` or accept phones.

To rebuild the Windows program: `dotnet build windows -c Release -f net48`, then copy `windows/bin/Release/net48/start-windows.exe` to the main folder.

## Third-party software

[Omnitone](https://github.com/GoogleChrome/omnitone) by Google (HRTF filters and convolver), Apache License 2.0: see `web/omnitone.LICENSE.txt`.
