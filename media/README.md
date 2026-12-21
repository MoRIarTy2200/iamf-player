# Put your files here

Use these exact names:

| File | Required | What it is |
|---|---|---|
| `video.mp4` | yes | Equirectangular 360° video, 2:1, mono (not stereoscopic). Its own audio is ignored. |
| `ambisonic.wav` | yes | AmbiX mix (ACN/SN3D): 4, 9 or 16 channels (1st, 2nd or 3rd order). |
| `headlocked.wav` | no | Stereo mix that does not turn with the head. Same sample rate as `ambisonic.wav`. |
| `video-mobile.mp4` | no | Lighter copy of the video, used on phones and tablets. |

All files must start at the same instant. Git ignores everything in this folder except this file.
