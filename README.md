# IAMF Player

Watch a 360° video with head-tracked spatial audio in your browser, from files on your own computer. It is meant for checking the mixes you prepare for IAMF / Eclipsa Audio.

**It does not decode IAMF.** It plays the WAV files you feed to the IAMF encoder: an ambisonic mix, which turns with your head, and an optional head-locked stereo mix, which does not. The binaural result can differ slightly from an IAMF renderer.

## Quick start

1. Download this repository (Code > Download ZIP) and extract it.
2. Copy your files into the [`media`](media/README.md) folder, with these names:

   ```
   iamf-player/
   ├── start-mac.command
   ├── start-windows.exe
   └── media/
       ├── video.mp4            360° equirectangular video
       ├── ambisonic.wav        AmbiX, 4, 9 or 16 channels
       ├── headlocked.wav       stereo (optional)
       └── video-mobile.mp4     lighter copy for phones (optional)
   ```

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

WAV files can be 16, 24 or 32-bit PCM, or 32-bit float. H.264 video works almost everywhere; HEVC depends on the browser and hardware. To make a mobile copy with FFmpeg:

```
ffmpeg -i video.mp4 -an -vf scale=4096:2048 -c:v libx264 -crf 18 -maxrate 45M -bufsize 60M -g 25 -pix_fmt yuv420p -movflags +faststart video-mobile.mp4
```

## How it works

- `web/audio-worklet.js` plays the audio, rotates the ambisonic field and is the clock the video follows.
- `web/sh.js` computes the spherical harmonic rotation (up to 3rd order).
- `web/player.js` reads the WAV files in chunks and draws the video with WebGL 2.
- `server.py`, `server.pl` and `windows/Program.cs` are three equivalent local servers. They only expose `web` and `media`.

To rebuild the Windows program: `dotnet build windows -c Release -f net48`, then copy `windows/bin/Release/net48/start-windows.exe` to the main folder.

## Third-party software

[Omnitone](https://github.com/GoogleChrome/omnitone) by Google (HRTF filters and convolver), Apache License 2.0: see `web/omnitone.LICENSE.txt`.
