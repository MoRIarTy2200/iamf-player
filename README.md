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

   **Without FFmpeg**, put the separate files there instead: `video.mp4`, `ambisonic.wav` and, if you have it, `headlocked.wav`. See [`media/README.md`](media/README.md). To share a project with people who do not have FFmpeg, send them these unpacked files.
3. Start the player. It opens Google Chrome at `http://localhost:8360`.
   - **Mac:** double-click `start-mac.command`. If macOS blocks it, go to System Settings > Privacy & Security > Open Anyway.
   - **Windows 10/11:** double-click `start-windows.exe`. It is not signed, so Windows may show a warning: More info > Run anyway.
   - **Linux, or any system with Python 3:** `python3 server.py`

Use headphones. Drag to look around, scroll to zoom, press space to play or pause, F for full screen.

## Android phone or tablet

Needs Python 3 on the computer. Motion sensors and a Cardboard view are available.

- **USB:** enable USB debugging, install `adb`, run `python3 server.py --usb`, then open `http://localhost:8360` on the phone.
- **Wi-Fi:** run `python3 server.py --lan` (needs `openssl`) and open the https address it prints. Chrome warns about the self-signed certificate: Advanced > Proceed. Anyone on the same network can open the player while it runs.

## Preparing the files

WAV files can be 16, 24 or 32-bit PCM, or 32-bit float. H.264 video works almost everywhere; HEVC depends on the browser and hardware.

Phones need a lighter copy of 8K videos, `video-mobile.mp4`. The player makes it if you start it once with `--mobile` (`./start-mac.command --mobile`, `start-windows.exe --mobile` or `python3 server.py --mobile`). It needs FFmpeg and can take several minutes.

## How it works

- `web/audio-worklet.js` plays the audio, rotates the ambisonic field and is the clock the video follows.
- `web/sh.js` computes the spherical harmonic rotation (up to 3rd order).
- `web/player.js` reads the WAV files in chunks and draws the video with WebGL 2.
- `unpack.py` and `windows/Unpack.cs` split `iamf.mp4` into video and WAV files with FFmpeg. The video is copied, not re-encoded.
- `server.py`, `server.pl` and `windows/Program.cs` are three equivalent local servers. They only expose `web` and `media`. The Perl one is used on Macs without Python and cannot unpack `iamf.mp4`.

To rebuild the Windows program: `dotnet build windows -c Release -f net48`, then copy `windows/bin/Release/net48/start-windows.exe` to the main folder.

## Third-party software

[Omnitone](https://github.com/GoogleChrome/omnitone) by Google (HRTF filters and convolver), Apache License 2.0: see `web/omnitone.LICENSE.txt`.
