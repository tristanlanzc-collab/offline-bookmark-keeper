# Reference Timer

A small desktop app for timed drawing practice (gesture drawing) from your own image folders. It shows random reference images, counts down, and moves to the next one. It runs fully offline, and nothing is uploaded.

## Features
- Pick any folder of images (jpg, png, webp, gif, bmp, tiff), optionally including subfolders
- Random order with no repeats, and you choose how many images per session
- Time per image: 30 sec, 1, 2, 5, 10 min, or a custom number of seconds
- **Warm-up ramp:** five images at 30 sec, three at 1 min, two at 2 min
- Flip horizontally and grayscale toggles (useful for checking proportions and values), with options to start a session already flipped or in grayscale
- Optional tone when time is up
- Remembers your last folder and settings in `~/.reference_timer.json`
- Session summary at the end

## Controls
| Key | Action |
|---|---|
| Space | Pause / resume |
| Right / Left | Next / previous image |
| F | Flip image |
| G | Toggle grayscale |
| Esc | End session |

## Run it
Requires Python 3 with Tkinter (included in the standard Windows and macOS installers; on some Linux distros install `python3-tk`).

```bash
pip install -r requirements.txt
python reference_timer.py
```

If Pillow is missing, the app shows a message telling you how to install it.

## How it works
Single-file Tkinter app. Images are loaded and resized with Pillow, the countdown runs on Tk's `after` loop using elapsed time rather than a fixed tick count, so pauses and window resizes don't drift the timer.

## License
MIT. See [LICENSE](LICENSE).
