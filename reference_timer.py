#!/usr/bin/env python3
"""Reference timer: timed drawing practice from your own image folders.

Runs fully offline. Nothing is uploaded. Remembers your last folder and settings.

Setup:  pip install pillow
Run:    python reference_timer.py
"""

import json
import os
import random
import sys
import time
import tkinter as tk
from tkinter import filedialog, messagebox, ttk

try:
    from PIL import Image, ImageOps, ImageTk
except ImportError:
    _r = tk.Tk()
    _r.withdraw()
    messagebox.showerror(
        "Pillow is missing",
        "This app needs the Pillow library.\n\n"
        "Open a terminal and run:\n    pip install pillow\n\nThen start the app again.",
    )
    sys.exit(1)

CONFIG_PATH = os.path.join(os.path.expanduser("~"), ".reference_timer.json")
IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".tif", ".tiff"}
RAMP_PLAN = [30] * 5 + [60] * 3 + [120] * 2
PRESETS = [(30, "30 sec"), (60, "1 min"), (120, "2 min"), (300, "5 min"), (600, "10 min")]

BG = "#1a1f25"
PANEL = "#242b33"
TEXT = "#e6e9ec"
MUTED = "#96a1ac"
ACCENT = "#78b4e0"
STAGE = "#12161b"


def find_images(folder, recursive):
    found = []
    if recursive:
        for root, _dirs, names in os.walk(folder):
            for n in names:
                if os.path.splitext(n)[1].lower() in IMAGE_EXTS:
                    found.append(os.path.join(root, n))
    else:
        for n in os.listdir(folder):
            p = os.path.join(folder, n)
            if os.path.isfile(p) and os.path.splitext(n)[1].lower() in IMAGE_EXTS:
                found.append(p)
    return found


def fmt(seconds):
    s = max(0, int(seconds + 0.999))
    return f"{s // 60}:{s % 60:02d}"


class App:
    def __init__(self, root):
        self.root = root
        root.title("Reference timer")
        root.geometry("960x720")
        root.minsize(640, 480)
        root.configure(bg=BG)

        self.cfg = self.load_config()
        self.images = []

        # Setup variables
        self.folder = tk.StringVar(value=self.cfg.get("folder", ""))
        self.recursive = tk.BooleanVar(value=self.cfg.get("recursive", True))
        self.sec_var = tk.IntVar(value=self.cfg.get("seconds", 120))
        self.custom = tk.StringVar(value=self.cfg.get("custom", ""))
        self.ramp = tk.BooleanVar(value=self.cfg.get("ramp", False))
        self.count = tk.IntVar(value=self.cfg.get("count", 10))
        self.start_flip = tk.BooleanVar(value=self.cfg.get("flip", False))
        self.start_gray = tk.BooleanVar(value=self.cfg.get("gray", False))
        self.sound = tk.BooleanVar(value=self.cfg.get("sound", True))

        # Session state
        self.queue = []
        self.durations = []
        self.idx = 0
        self.remaining = 0.0
        self.running = False
        self.active = False
        self.last = 0.0
        self.drawn = 0.0
        self.after_id = None
        self.resize_id = None
        self.orig = None
        self.photo = None
        self.flip = False
        self.gray = False

        self.style()
        self.build_setup()
        self.build_session()
        self.build_done()
        self.show("setup")

        root.bind("<space>", lambda e: self.toggle_pause() if self.active else None)
        root.bind("<Right>", lambda e: self.advance(False) if self.active else None)
        root.bind("<Left>", lambda e: self.back() if self.active else None)
        root.bind("<f>", lambda e: self.toggle_flip() if self.active else None)
        root.bind("<g>", lambda e: self.toggle_gray() if self.active else None)
        root.bind("<Escape>", lambda e: self.end_session() if self.active else None)
        root.protocol("WM_DELETE_WINDOW", self.on_close)

        if self.folder.get() and os.path.isdir(self.folder.get()):
            self.refresh_images()

    # ---------- config ----------
    def load_config(self):
        try:
            with open(CONFIG_PATH, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            return {}

    def save_config(self):
        data = {
            "folder": self.folder.get(),
            "recursive": self.recursive.get(),
            "seconds": self.sec_var.get(),
            "custom": self.custom.get(),
            "ramp": self.ramp.get(),
            "count": self.safe_int(self.count, 10),
            "flip": self.start_flip.get(),
            "gray": self.start_gray.get(),
            "sound": self.sound.get(),
        }
        try:
            with open(CONFIG_PATH, "w", encoding="utf-8") as f:
                json.dump(data, f, indent=2)
        except Exception:
            pass

    @staticmethod
    def safe_int(var, default):
        try:
            return int(var.get())
        except (tk.TclError, ValueError):
            return default

    def on_close(self):
        self.save_config()
        self.root.destroy()

    # ---------- styling ----------
    def style(self):
        s = ttk.Style()
        try:
            s.theme_use("clam")
        except tk.TclError:
            pass
        s.configure(".", background=BG, foreground=TEXT, fieldbackground=PANEL, font=("Segoe UI", 11))
        s.configure("TFrame", background=BG)
        s.configure("TLabel", background=BG, foreground=TEXT)
        s.configure("Muted.TLabel", foreground=MUTED)
        s.configure("Title.TLabel", font=("Segoe UI", 20, "bold"))
        s.configure("Head.TLabel", font=("Segoe UI", 12, "bold"))
        s.configure("Clock.TLabel", font=("Segoe UI", 22, "bold"), background=PANEL)
        s.configure("Bar.TFrame", background=PANEL)
        s.configure("Bar.TLabel", background=PANEL, foreground=MUTED)
        s.configure("TButton", background=PANEL, foreground=TEXT, padding=(12, 7), borderwidth=1)
        s.map("TButton", background=[("active", "#2d3641")])
        s.configure("Accent.TButton", background=ACCENT, foreground="#11202c", font=("Segoe UI", 11, "bold"), padding=(20, 10))
        s.map("Accent.TButton", background=[("active", "#93c4e8"), ("disabled", "#3a4652")],
              foreground=[("disabled", MUTED)])
        s.configure("TCheckbutton", background=BG, foreground=TEXT)
        s.map("TCheckbutton", background=[("active", BG)])
        s.configure("TRadiobutton", background=BG, foreground=TEXT)
        s.map("TRadiobutton", background=[("active", BG)])
        s.configure("Horizontal.TProgressbar", troughcolor=PANEL, background=ACCENT, borderwidth=0)

    # ---------- screens ----------
    def show(self, name):
        for key, frame in (("setup", self.setup), ("session", self.session), ("done", self.done)):
            if key == name:
                frame.pack(fill="both", expand=True)
            else:
                frame.pack_forget()

    def build_setup(self):
        self.setup = ttk.Frame(self.root, padding=(32, 28))
        f = self.setup
        ttk.Label(f, text="Reference timer", style="Title.TLabel").pack(anchor="w")
        ttk.Label(
            f,
            text="Timed practice from your own images. Everything stays on this computer.",
            style="Muted.TLabel",
        ).pack(anchor="w", pady=(2, 22))

        ttk.Label(f, text="Reference folder", style="Head.TLabel").pack(anchor="w")
        row = ttk.Frame(f)
        row.pack(anchor="w", fill="x", pady=(6, 0))
        ttk.Button(row, text="Choose folder", command=self.choose_folder).pack(side="left")
        ttk.Checkbutton(row, text="Include subfolders", variable=self.recursive,
                        command=self.refresh_images).pack(side="left", padx=14)
        self.status = ttk.Label(f, text="No folder chosen yet.", style="Muted.TLabel", wraplength=800)
        self.status.pack(anchor="w", pady=(6, 22))

        ttk.Label(f, text="Time per image", style="Head.TLabel").pack(anchor="w")
        prow = ttk.Frame(f)
        prow.pack(anchor="w", pady=(6, 0))
        for sec, label in PRESETS:
            ttk.Radiobutton(prow, text=label, value=sec, variable=self.sec_var,
                            command=lambda: self.custom.set("")).pack(side="left", padx=(0, 12))
        ttk.Label(prow, text="Custom seconds").pack(side="left", padx=(8, 6))
        ttk.Entry(prow, textvariable=self.custom, width=6).pack(side="left")
        ttk.Checkbutton(
            f, text="Warm-up ramp: five at 30 sec, three at 1 min, two at 2 min",
            variable=self.ramp, command=self.ramp_changed,
        ).pack(anchor="w", pady=(10, 22))

        ttk.Label(f, text="Session", style="Head.TLabel").pack(anchor="w")
        crow = ttk.Frame(f)
        crow.pack(anchor="w", pady=(6, 0))
        ttk.Label(crow, text="Number of images").pack(side="left", padx=(0, 8))
        self.count_spin = ttk.Spinbox(crow, from_=1, to=999, textvariable=self.count, width=6)
        self.count_spin.pack(side="left")
        ttk.Label(f, text="Images are picked at random without repeats.", style="Muted.TLabel").pack(anchor="w", pady=(4, 6))
        ttk.Checkbutton(f, text="Start with images flipped", variable=self.start_flip).pack(anchor="w")
        ttk.Checkbutton(f, text="Start in grayscale", variable=self.start_gray).pack(anchor="w")
        ttk.Checkbutton(f, text="Play a tone when time is up", variable=self.sound).pack(anchor="w")

        self.start_btn = ttk.Button(f, text="Start session", style="Accent.TButton",
                                    command=self.start_session, state="disabled")
        self.start_btn.pack(anchor="w", pady=(26, 0))
        ttk.Label(
            f,
            text="During a session: Space pauses, Right and Left change image, F flips, G toggles grayscale, Esc ends.",
            style="Muted.TLabel",
        ).pack(anchor="w", pady=(24, 0))
        self.ramp_changed()

    def build_session(self):
        self.session = ttk.Frame(self.root)
        s = self.session
        self.progress = ttk.Progressbar(s, maximum=100, value=100, style="Horizontal.TProgressbar")
        self.progress.pack(fill="x")
        bar = ttk.Frame(s, style="Bar.TFrame", padding=(12, 8))
        bar.pack(fill="x")
        self.clock = ttk.Label(bar, text="0:00", style="Clock.TLabel", width=5)
        self.clock.pack(side="left")
        self.counter = ttk.Label(bar, text="", style="Bar.TLabel")
        self.counter.pack(side="left", padx=12)
        for text, cmd, attr in (
            ("End", self.end_session, None),
            ("Grayscale", self.toggle_gray, "gray_btn"),
            ("Flip", self.toggle_flip, "flip_btn"),
            ("Next", lambda: self.advance(False), None),
            ("Pause", self.toggle_pause, "pause_btn"),
            ("Back", self.back, None),
        ):
            b = ttk.Button(bar, text=text, command=cmd, takefocus=False)
            b.pack(side="right", padx=3)
            if attr:
                setattr(self, attr, b)
        self.canvas = tk.Canvas(s, bg=STAGE, highlightthickness=0)
        self.canvas.pack(fill="both", expand=True)
        self.canvas.bind("<Configure>", self.on_canvas_resize)

    def build_done(self):
        self.done = ttk.Frame(self.root, padding=(32, 60))
        self.done_title = ttk.Label(self.done, text="Session complete", style="Title.TLabel")
        self.done_title.pack(anchor="w")
        self.done_sub = ttk.Label(self.done, text="", style="Muted.TLabel")
        self.done_sub.pack(anchor="w", pady=(4, 22))
        row = ttk.Frame(self.done)
        row.pack(anchor="w")
        ttk.Button(row, text="Start again", style="Accent.TButton", command=self.start_session).pack(side="left")
        ttk.Button(row, text="Change settings", command=lambda: self.show("setup")).pack(side="left", padx=10)

    # ---------- setup logic ----------
    def ramp_changed(self):
        self.count_spin.configure(state="disabled" if self.ramp.get() else "normal")

    def choose_folder(self):
        start = self.folder.get() if os.path.isdir(self.folder.get()) else os.path.expanduser("~")
        chosen = filedialog.askdirectory(initialdir=start, title="Choose a reference folder")
        if chosen:
            self.folder.set(chosen)
            self.refresh_images()
            self.save_config()

    def refresh_images(self):
        folder = self.folder.get()
        if not folder or not os.path.isdir(folder):
            self.images = []
            self.status.configure(text="That folder can't be found. Choose it again.")
            self.start_btn.configure(state="disabled")
            return
        self.images = find_images(folder, self.recursive.get())
        n = len(self.images)
        if n:
            self.status.configure(text=f"{n} image{'s' if n != 1 else ''} found in {folder}")
            self.start_btn.configure(state="normal")
        else:
            self.status.configure(text=f"No images found in {folder}. Looking for jpg, png, webp, gif, bmp and tiff.")
            self.start_btn.configure(state="disabled")

    # ---------- session logic ----------
    def chosen_seconds(self):
        try:
            v = int(self.custom.get())
            if v >= 5:
                return v
        except ValueError:
            pass
        return self.sec_var.get()

    def start_session(self):
        if not self.images:
            return
        pool = self.images[:]
        random.shuffle(pool)
        if self.ramp.get():
            n = min(len(RAMP_PLAN), len(pool))
            self.durations = RAMP_PLAN[:n]
        else:
            n = max(1, min(self.safe_int(self.count, 10), len(pool)))
            self.durations = [self.chosen_seconds()] * n
        self.queue = pool[:n]
        self.flip = self.start_flip.get()
        self.gray = self.start_gray.get()
        self.drawn = 0.0
        self.save_config()
        self.show("session")
        self.root.update_idletasks()
        self.active = True
        self.running = True
        self.show_image(0)
        self.last = time.monotonic()
        self.tick()

    def show_image(self, i):
        while True:
            if not self.queue or i >= len(self.queue):
                self.finish()
                return
            try:
                im = Image.open(self.queue[i])
                im = ImageOps.exif_transpose(im)
                if getattr(im, "is_animated", False):
                    im.seek(0)
                self.orig = im.convert("RGB")
                break
            except Exception:
                # Unreadable file: drop it and try the next one.
                del self.queue[i]
                del self.durations[i]
        self.idx = i
        self.remaining = float(self.durations[i])
        self.counter.configure(text=f"Image {i + 1} of {len(self.queue)}")
        self.update_toggles()
        self.render()
        self.paint_timer()

    def update_toggles(self):
        self.flip_btn.configure(text="Flip (on)" if self.flip else "Flip")
        self.gray_btn.configure(text="Grayscale (on)" if self.gray else "Grayscale")
        self.pause_btn.configure(text="Pause" if self.running else "Resume")

    def paint_timer(self):
        self.clock.configure(text=fmt(self.remaining))
        total = self.durations[self.idx] if self.durations else 1
        self.progress.configure(value=max(0.0, self.remaining / total) * 100)

    def render(self):
        if self.orig is None:
            return
        w, h = self.canvas.winfo_width(), self.canvas.winfo_height()
        if w < 20 or h < 20:
            return
        img = self.orig
        if self.flip:
            img = ImageOps.mirror(img)
        if self.gray:
            img = ImageOps.grayscale(img).convert("RGB")
        iw, ih = img.size
        scale = min((w - 16) / iw, (h - 16) / ih)
        nw, nh = max(1, int(iw * scale)), max(1, int(ih * scale))
        img = img.resize((nw, nh), Image.LANCZOS)
        self.photo = ImageTk.PhotoImage(img)
        self.canvas.delete("all")
        self.canvas.create_image(w // 2, h // 2, image=self.photo)

    def on_canvas_resize(self, _event):
        if self.resize_id:
            self.root.after_cancel(self.resize_id)
        self.resize_id = self.root.after(120, self.render)

    def tick(self):
        if not self.active:
            return
        now = time.monotonic()
        if self.running:
            dt = now - self.last
            self.remaining -= dt
            self.drawn += dt
            if self.remaining <= 0:
                self.last = now
                self.advance(True)
                if self.active:
                    self.after_id = self.root.after(200, self.tick)
                return
            self.paint_timer()
        self.last = now
        self.after_id = self.root.after(200, self.tick)

    def advance(self, auto):
        if auto and self.sound.get():
            self.beep()
        if self.idx < len(self.queue) - 1:
            self.show_image(self.idx + 1)
            self.last = time.monotonic()
        else:
            self.finish()

    def back(self):
        if self.idx > 0:
            self.show_image(self.idx - 1)
            self.last = time.monotonic()

    def toggle_pause(self):
        self.running = not self.running
        self.last = time.monotonic()
        self.update_toggles()

    def toggle_flip(self):
        self.flip = not self.flip
        self.update_toggles()
        self.render()

    def toggle_gray(self):
        self.gray = not self.gray
        self.update_toggles()
        self.render()

    def stop_timer(self):
        self.active = False
        self.running = False
        if self.after_id:
            self.root.after_cancel(self.after_id)
            self.after_id = None

    def end_session(self):
        self.stop_timer()
        self.show("setup")

    def finish(self):
        self.stop_timer()
        shown = min(self.idx + 1, len(self.queue)) if self.queue else 0
        mins = round(self.drawn / 60)
        span = "under a minute" if mins < 1 else f"{mins} minute{'s' if mins != 1 else ''}"
        self.done_sub.configure(text=f"You went through {shown} image{'s' if shown != 1 else ''} in about {span}.")
        self.show("done")

    def beep(self):
        try:
            import winsound
            winsound.Beep(660, 150)
        except Exception:
            self.root.bell()


def main():
    root = tk.Tk()
    App(root)
    root.mainloop()


if __name__ == "__main__":
    main()
