# Put your files here

## The easy way: one file

Put the output of your IAMF muxer here and call it `iamf.mp4`. The next time you start the player, FFmpeg unpacks it into the files below. This happens once; if you replace `iamf.mp4`, it is unpacked again. The unpacked files take about as much space as the original.

The mix must contain one ambisonic element (1st to 3rd order, mono mode) and, optionally, one stereo element, which is treated as head-locked. The default mix gains are applied; gains that change over time are not.

## Or the separate files

These need no FFmpeg. Files you put here yourself are never overwritten: if they are present, `iamf.mp4` is ignored.

| File | Required | What it is |
|---|---|---|
| `video.mp4` | yes | Equirectangular 360° video, 2:1, mono (not stereoscopic). Its own audio is ignored. |
| `ambisonic.wav` | yes | AmbiX mix (ACN/SN3D): 4, 9 or 16 channels (1st, 2nd or 3rd order). |
| `headlocked.wav` | no | Stereo mix that does not turn with the head. Same sample rate as `ambisonic.wav`. |
| `video-mobile.mp4` | no | Lighter copy of the video, used on phones and tablets. |

All files must start at the same instant. Git ignores everything in this folder except this file. `iamf-unpacked.txt` records what was unpacked: leave it there.
