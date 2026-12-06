"""Video Tool: drag-and-drop convert, lossless trim and lossless join (FFmpeg front end)."""
import json
import os
import shutil
import subprocess
import sys
import tempfile
from bisect import bisect_right
from pathlib import Path

from PySide6.QtCore import QObject, QProcess, QSettings, Qt, QUrl, Signal
from PySide6.QtGui import QDesktopServices, QKeySequence, QShortcut
from PySide6.QtMultimedia import QAudioOutput, QMediaPlayer
from PySide6.QtMultimediaWidgets import QVideoWidget
from PySide6.QtWidgets import (
    QAbstractItemView, QApplication, QCheckBox, QComboBox, QFileDialog, QFrame,
    QHBoxLayout, QLabel, QLineEdit, QListWidget, QListWidgetItem, QMainWindow,
    QMessageBox, QPlainTextEdit, QProgressBar, QPushButton, QSlider, QTabWidget,
    QVBoxLayout, QWidget,
)

VIDEO_FILTER = ("Media files (*.mkv *.mp4 *.webm *.mov *.avi *.flv *.wmv *.ts *.m4v "
                "*.mpg *.mpeg *.3gp *.mp3 *.m4a);;All files (*)")
FORMATS = ["mkv", "mp4", "mov", "webm", "mp3"]
DEFAULT_LOSSLESSCUT_FFMPEG = r"F:\Downloads\LosslessCut-win-x64\resources\ffmpeg.exe"
NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)

# Codecs that can be stream-copied into each container. MKV takes almost anything.
COPY_OK = {
    "mp4": {"video": {"h264", "hevc", "av1", "vp9", "mpeg4"},
            "audio": {"aac", "mp3", "opus", "ac3", "eac3", "flac", "alac"}},
    "mov": {"video": {"h264", "hevc", "mpeg4", "prores", "mjpeg"},
            "audio": {"aac", "mp3", "alac", "ac3", "pcm_s16le", "pcm_s24le"}},
    "webm": {"video": {"vp8", "vp9", "av1"}, "audio": {"opus", "vorbis"}},
    "mp3": {"video": set(), "audio": {"mp3"}},
}


# ---------------------------------------------------------------- FFmpeg helpers

def find_ffmpeg(saved=""):
    """Return (ffmpeg, ffprobe) paths, or (None, None)."""
    exe = ".exe" if os.name == "nt" else ""
    here = Path(sys.executable if getattr(sys, "frozen", False) else __file__).parent
    for cand in (saved, str(here / f"ffmpeg{exe}"), DEFAULT_LOSSLESSCUT_FFMPEG,
                 shutil.which("ffmpeg") or ""):
        if cand and Path(cand).is_file():
            probe_path = Path(cand).with_name(f"ffprobe{exe}")
            if probe_path.is_file():
                return str(cand), str(probe_path)
    return None, None


def list_encoders(ffmpeg):
    out = subprocess.run([ffmpeg, "-hide_banner", "-encoders"], capture_output=True,
                         text=True, errors="replace", creationflags=NO_WINDOW).stdout
    return {p[1] for p in (line.split() for line in out.splitlines()) if len(p) > 1}


def to_float(value):
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def probe(ffprobe, path):
    res = subprocess.run(
        [ffprobe, "-v", "error", "-show_format", "-show_streams", "-of", "json", str(path)],
        capture_output=True, text=True, encoding="utf-8", errors="replace",
        creationflags=NO_WINDOW, timeout=60)
    if res.returncode != 0:
        raise ValueError(res.stderr.strip() or "Not a readable media file")
    data = json.loads(res.stdout)
    fmt, streams = data.get("format", {}), data.get("streams", [])
    # Cover art shows up as a video stream; it is not the real video.
    streams = [s for s in streams if not s.get("disposition", {}).get("attached_pic")]
    if not any(s.get("codec_type") in ("video", "audio") for s in streams):
        raise ValueError("No video or audio found in this file")
    return {"path": str(path), "streams": streams,
            "duration": to_float(fmt.get("duration")),
            "start_time": to_float(fmt.get("start_time")) or 0.0}


def first_stream(info, kind):
    return next((s for s in info["streams"] if s.get("codec_type") == kind), None)


def describe(info):
    parts = []
    v, a = first_stream(info, "video"), first_stream(info, "audio")
    if v:
        parts.append(f"{v.get('codec_name')} {v.get('width')}x{v.get('height')}")
    parts.append(a.get("codec_name") if a else "no audio")
    if info["duration"]:
        parts.append(fmt_time(info["duration"]))
    return " · ".join(parts)


def needs_remux(info):
    """Browser/screen-recorder WebM files often have no duration or seek index."""
    return info["path"].lower().endswith(".webm") or not info["duration"]


def fmt_time(seconds):
    ms = int(round(max(0.0, seconds) * 1000))
    h, ms = divmod(ms, 3_600_000)
    m, ms = divmod(ms, 60_000)
    s, ms = divmod(ms, 1000)
    return f"{h:02d}:{m:02d}:{s:02d}.{ms:03d}"


def parse_time(text):
    parts = text.strip().split(":")
    if not 1 <= len(parts) <= 3:
        raise ValueError(text)
    total = 0.0
    for part in parts:
        value = float(part)
        if value < 0:
            raise ValueError(text)
        total = total * 60 + value
    return total


def unique_path(folder, stem, ext, taken=()):
    """Never overwrite an existing file."""
    path = Path(folder) / f"{stem}.{ext}"
    n = 2
    while path.exists() or str(path) in taken:
        path = Path(folder) / f"{stem}_{n}.{ext}"
        n += 1
    return str(path)


def copy_problems(info, ext):
    if ext == "mkv":
        return []
    allowed = COPY_OK[ext]
    bad = [f"{s['codec_type']} codec '{s.get('codec_name')}'" for s in info["streams"]
           if s.get("codec_type") in allowed and allowed[s["codec_type"]]
           and s.get("codec_name") not in allowed[s["codec_type"]]]
    if ext == "mp3" and not any(s.get("codec_name") == "mp3" for s in info["streams"]):
        bad = ["audio is not already MP3"]
    return bad


def copy_args(info, ext):
    if ext == "mkv":
        args = ["-map", "0", "-map", "-0:d", "-c", "copy"]
        if any(s.get("codec_name") == "mov_text" for s in info["streams"]):
            args += ["-c:s", "srt"]
        return args
    if ext == "mp3":
        return ["-map", "0:a:0", "-c", "copy"]
    args = ["-map", "0:V?", "-map", "0:a?", "-c", "copy"]
    if ext in ("mp4", "mov"):
        args += ["-movflags", "+faststart"]
    return args


def pick(encoders, *names):
    return next((n for n in names if n in encoders), names[-1])


def codec_args(ext, encoders):
    """Encoder settings for re-encoding, based on what this FFmpeg build offers."""
    if ext == "mp3":
        return ["-c:a", pick(encoders, "libmp3lame", "mp3_mf"), "-b:a", "192k"]
    if ext == "webm":
        v = pick(encoders, "libvpx-vp9", "libvpx")
        a = pick(encoders, "libopus", "libvorbis")
        return ["-c:v", v, "-crf", "30", "-b:v", "0" if v == "libvpx-vp9" else "4M",
                "-c:a", a, "-b:a", "128k"]
    v = pick(encoders, "libx264", "libopenh264", "h264_mf", "mpeg4")
    quality = {"libx264": ["-crf", "18", "-preset", "medium"],
               "mpeg4": ["-q:v", "3"]}.get(v, ["-b:v", "8M"])
    args = ["-c:v", v, *quality, "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k"]
    if ext in ("mp4", "mov"):
        args += ["-movflags", "+faststart"]
    return args


def encode_args(ext, encoders):
    if ext == "mp3":
        return ["-map", "0:a:0", *codec_args(ext, encoders)]
    # Even dimensions are required by H.264; screen captures are often odd-sized.
    return ["-map", "0:V:0?", "-map", "0:a?", "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2",
            "-fps_mode", "vfr", *codec_args(ext, encoders)]


def trim_args(info, src, start, end, ext, encoders, exact):
    args = []
    if start > 0:
        args += ["-ss", f"{start:.3f}"]
    args += ["-i", src, "-t", f"{end - start:.3f}"]
    if exact:
        return args + encode_args(ext, encoders)
    return args + copy_args(info, ext) + ["-avoid_negative_ts", "make_zero"]


def join_signature(info):
    keys = {"video": ("codec_name", "profile", "width", "height", "pix_fmt"),
            "audio": ("codec_name", "sample_rate", "channels")}
    return [(s["codec_type"], tuple((k, s.get(k)) for k in keys[s["codec_type"]]))
            for s in info["streams"] if s.get("codec_type") in keys]


def join_differences(infos):
    base = join_signature(infos[0])
    problems = []
    for info in infos[1:]:
        sig, name = join_signature(info), Path(info["path"]).name
        if [k for k, _ in sig] != [k for k, _ in base]:
            problems.append(f"{name}: different number or order of video/audio tracks")
            continue
        for (kind, a), (_, b) in zip(base, sig):
            for (key, x), (_, y) in zip(a, b):
                if x != y:
                    problems.append(f"{name}: {kind} {key} is {y}, first file has {x}")
    return problems


def concat_list_text(paths):
    return "".join("file '{}'\n".format(p.replace("\\", "/").replace("'", "'\\''"))
                   for p in paths)


def join_encode_args(infos, sources, ext, encoders):
    """Re-encode join: fit every clip to the first clip's size and frame rate."""
    video = first_stream(infos[0], "video")
    if not video or not all(first_stream(i, "video") for i in infos):
        raise ValueError("Every file needs a video track for a re-encoded join")
    w, h = video["width"] // 2 * 2, video["height"] // 2 * 2
    try:
        num, den = video.get("avg_frame_rate", "0/0").split("/")
        fps = float(num) / float(den)
    except (ValueError, ZeroDivisionError):
        fps = 30
    if not 1 <= fps <= 120:
        fps = 30
    has_audio = any(first_stream(i, "audio") for i in infos)
    args, chains, pads = [], [], ""
    for n, (info, src) in enumerate(zip(infos, sources)):
        args += ["-i", src]
        chains.append(f"[{n}:V:0]scale={w}:{h}:force_original_aspect_ratio=decrease,"
                      f"pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps={fps:.3f},"
                      f"format=yuv420p[v{n}]")
        pads += f"[v{n}]"
        if has_audio:
            if first_stream(info, "audio"):
                chains.append(f"[{n}:a:0]aresample=48000,"
                              f"aformat=sample_fmts=fltp:channel_layouts=stereo[a{n}]")
            else:
                chains.append(f"anullsrc=r=48000:cl=stereo,"
                              f"atrim=duration={info['duration']:.3f}[a{n}]")
            pads += f"[a{n}]"
    out = "[v][a]" if has_audio else "[v]"
    chains.append(f"{pads}concat=n={len(infos)}:v=1:a={int(has_audio)}{out}")
    args += ["-filter_complex", ";".join(chains), "-map", "[v]"]
    if has_audio:
        args += ["-map", "[a]"]
    return args + codec_args(ext, encoders)


# ---------------------------------------------------------------- Job runner

class Runner(QObject):
    """Runs FFmpeg jobs one after another without freezing the window."""
    log = Signal(str)
    status = Signal(str)
    progress = Signal(int)  # -1 means unknown length
    busy = Signal(bool)

    def __init__(self):
        super().__init__()
        self.ffmpeg = None
        self.proc = None
        self.jobs = []

    def start(self, jobs, done=None, stop_on_error=True):
        self.jobs = list(jobs)
        self.done, self.stop_on_error = done, stop_on_error
        self.failed, self.cancelled = 0, False
        self.busy.emit(True)
        self._next()

    def _next(self):
        if not self.jobs or self.cancelled or (self.failed and self.stop_on_error):
            self.jobs = []
            ok = not self.failed and not self.cancelled
            self.busy.emit(False)
            self.status.emit("Done" if ok else "Cancelled" if self.cancelled
                             else "Failed (see log)")
            self.progress.emit(100 if ok else 0)
            if self.done:
                self.done(ok)
            return
        self.job = self.jobs.pop(0)
        args = ["-hide_banner", "-nostdin", "-n", "-loglevel", "error",
                "-progress", "pipe:1", "-nostats", *self.job["args"], self.job["output"]]
        self.status.emit(self.job["label"])
        self.progress.emit(0 if self.job.get("duration") else -1)
        self.log.emit("> ffmpeg " + subprocess.list2cmdline(args[8:]))
        self.buffer = ""
        self.proc = QProcess(self)
        self.proc.readyReadStandardOutput.connect(self._read_progress)
        self.proc.readyReadStandardError.connect(self._read_errors)
        self.proc.finished.connect(self._finished)
        self.proc.errorOccurred.connect(self._error)
        self.proc.start(self.ffmpeg, args)

    def _read_progress(self):
        self.buffer += bytes(self.proc.readAllStandardOutput()).decode("utf-8", "replace")
        *lines, self.buffer = self.buffer.split("\n")
        for line in lines:
            key, _, value = line.strip().partition("=")
            us = to_float(value)
            if key == "out_time_us" and us is not None and self.job.get("duration"):
                self.progress.emit(max(0, min(99, int(us / 1e4 / self.job["duration"]))))

    def _read_errors(self):
        text = bytes(self.proc.readAllStandardError()).decode("utf-8", "replace").strip()
        if text:
            self.log.emit(text)

    def _error(self, error):
        if error == QProcess.FailedToStart:
            self.log.emit("Could not start FFmpeg. Check the FFmpeg path.")
            self.failed += 1
            self.proc = None
            self._next()

    def _finished(self, code, exit_status):
        self._read_errors()
        out = Path(self.job["output"])
        if code == 0 and exit_status == QProcess.NormalExit and not self.cancelled:
            if not self.job.get("temp"):
                self.log.emit(f"Saved: {out}")
        else:
            self.failed += 1
            out.unlink(missing_ok=True)  # remove the half-written file we created
        self.proc.deleteLater()
        self.proc = None
        self._next()

    def cancel(self):
        if self.proc:
            self.cancelled = True
            if self.proc.state() != QProcess.NotRunning:
                self.proc.kill()


# ---------------------------------------------------------------- Widgets

class DropZone(QFrame):
    picked = Signal(list)

    def __init__(self, text):
        super().__init__()
        self.setObjectName("drop")
        self.setCursor(Qt.PointingHandCursor)
        self.setMinimumHeight(72)
        layout = QVBoxLayout(self)
        label = QLabel(f"<b>{text}</b><br><span style='color:#8b93a7'>or click to browse</span>")
        label.setAlignment(Qt.AlignCenter)
        layout.addWidget(label)

    def mousePressEvent(self, event):
        files, _ = QFileDialog.getOpenFileNames(self, "Choose files", "", VIDEO_FILTER)
        if files:
            self.picked.emit(files)


class FileList(QListWidget):
    """List that accepts files from Explorer and can be reordered by dragging."""
    dropped = Signal(list)

    def __init__(self, reorder):
        super().__init__()
        self.setSelectionMode(QAbstractItemView.ExtendedSelection)
        self.setAcceptDrops(True)
        if reorder:
            self.setDragDropMode(QAbstractItemView.InternalMove)
            self.setDefaultDropAction(Qt.MoveAction)

    def dragEnterEvent(self, e):
        e.acceptProposedAction() if e.mimeData().hasUrls() else super().dragEnterEvent(e)

    def dragMoveEvent(self, e):
        e.acceptProposedAction() if e.mimeData().hasUrls() else super().dragMoveEvent(e)

    def dropEvent(self, e):
        if e.mimeData().hasUrls():
            self.dropped.emit([u.toLocalFile() for u in e.mimeData().urls() if u.isLocalFile()])
            e.acceptProposedAction()
        else:
            super().dropEvent(e)

    def keyPressEvent(self, e):
        if e.key() == Qt.Key_Delete:
            self.remove_selected()
        else:
            super().keyPressEvent(e)

    def remove_selected(self):
        for item in self.selectedItems():
            self.takeItem(self.row(item))

    def infos(self):
        return [self.item(i).data(Qt.UserRole) for i in range(self.count())]


def button(text, slot, primary=False):
    b = QPushButton(text)
    b.clicked.connect(lambda _=False: slot())
    if primary:
        b.setObjectName("primary")
    return b


def format_box(formats=FORMATS):
    box = QComboBox()
    for ext in formats:
        box.addItem(ext.upper(), ext)
    return box


def row(*items):
    layout = QHBoxLayout()
    for item in items:
        if item is None:
            layout.addStretch()
        elif isinstance(item, str):
            layout.addWidget(QLabel(item))
        else:
            layout.addWidget(item)
    return layout


# ---------------------------------------------------------------- Main window

class MainWindow(QMainWindow):
    def __init__(self):
        super().__init__()
        self.setWindowTitle("Video Tool")
        self.resize(880, 760)
        self.setAcceptDrops(True)
        self.settings = QSettings("VideoTool", "VideoTool")
        self.tmp = tempfile.TemporaryDirectory(prefix="videotool_")
        self.tmp_count = 0
        self.encoders = set()
        self.out_dir = ""
        self.last_output = None
        self.trim_info = None
        self.trim_source = None
        self.keyframes = []
        self.key_proc = None
        self.runner = Runner()

        self.tabs = QTabWidget()
        self.tabs.addTab(self._convert_tab(), "Convert")
        self.tabs.addTab(self._trim_tab(), "Trim")
        self.tabs.addTab(self._join_tab(), "Join")

        self.ffmpeg_label = QLabel()
        self.folder_label = QLabel("Save to: same folder as source")
        self.status = QLabel("Ready")
        self.bar = QProgressBar()
        self.bar.setValue(0)
        self.cancel_btn = button("Cancel", self.runner.cancel)
        self.cancel_btn.setEnabled(False)
        self.log = QPlainTextEdit()
        self.log.setReadOnly(True)
        self.log.setAcceptDrops(False)
        self.log.setFixedHeight(90)

        root = QWidget()
        layout = QVBoxLayout(root)
        layout.addLayout(row(self.ffmpeg_label, None, button("Set FFmpeg…", self.choose_ffmpeg)))
        layout.addWidget(self.tabs, 1)
        layout.addLayout(row(self.folder_label, None,
                             button("Change folder…", self.choose_folder),
                             button("Same as source", self.reset_folder),
                             button("Open output folder", self.open_folder)))
        layout.addLayout(row(self.status, self.bar, self.cancel_btn))
        layout.addWidget(self.log)
        self.setCentralWidget(root)

        self.runner.log.connect(self.log.appendPlainText)
        self.runner.status.connect(self.status.setText)
        self.runner.progress.connect(self._set_progress)
        self.runner.busy.connect(self._set_busy)

        for key, slot in (("Space", self.toggle_play), ("I", self.set_start), ("O", self.set_end)):
            QShortcut(QKeySequence(key), self, activated=lambda s=slot: self._if_trim(s))

        self._load_ffmpeg(self.settings.value("ffmpeg", ""))

    # ----- tabs

    def _convert_tab(self):
        tab = QWidget()
        layout = QVBoxLayout(tab)
        drop = DropZone("Drop videos here to convert")
        drop.picked.connect(self.add_convert)
        self.conv_list = FileList(reorder=False)
        self.conv_list.dropped.connect(self.add_convert)
        self.conv_format = format_box()
        self.conv_mode = QComboBox()
        self.conv_mode.addItem("Lossless copy (fast)", False)
        self.conv_mode.addItem("Re-encode", True)
        self.conv_btn = button("Convert", self.convert, primary=True)
        layout.addWidget(drop)
        layout.addWidget(self.conv_list, 1)
        layout.addLayout(row("Output format", self.conv_format, "Mode", self.conv_mode, None,
                             button("Remove selected", self.conv_list.remove_selected),
                             button("Clear", self.conv_list.clear), self.conv_btn))
        return tab

    def _trim_tab(self):
        tab = QWidget()
        layout = QVBoxLayout(tab)
        drop = DropZone("Drop one video here to trim")
        drop.picked.connect(self.load_trim)
        self.trim_name = QLabel("No video loaded")
        self.video = QVideoWidget()
        self.video.setMinimumHeight(200)
        self.audio = QAudioOutput()
        self.player = QMediaPlayer()
        self.player.setAudioOutput(self.audio)
        self.player.setVideoOutput(self.video)
        self.slider = QSlider(Qt.Horizontal)
        self.slider.sliderMoved.connect(self.player.setPosition)
        self.pos_label = QLabel(fmt_time(0))
        self.player.positionChanged.connect(self._position_changed)
        self.player.durationChanged.connect(lambda d: self.slider.setRange(0, d))
        self.player.errorOccurred.connect(
            lambda _e, msg: self.log.appendPlainText(
                f"Preview problem: {msg}. You can still type the times and export."))
        self.start_edit, self.end_edit = QLineEdit(fmt_time(0)), QLineEdit(fmt_time(0))
        for edit in (self.start_edit, self.end_edit):
            edit.setFixedWidth(110)
            edit.setAcceptDrops(False)
        self.start_edit.editingFinished.connect(self.update_key_hint)
        self.key_hint = QLabel("")
        self.key_hint.setObjectName("hint")
        self.trim_format = format_box(["mkv", "mp4", "mov", "webm"])
        self.exact = QCheckBox("Frame-accurate (re-encodes, slower)")
        self.exact.toggled.connect(lambda _: self.update_key_hint())
        self.trim_btn = button("Export trim", self.trim, primary=True)
        self.lc_btn = button("Open in LosslessCut", self.open_losslesscut)
        controls = [button("Play / Pause", self.toggle_play),
                    button("-5s", lambda: self.seek(-5000)),
                    button("+5s", lambda: self.seek(5000))]
        for b in controls:
            b.setFocusPolicy(Qt.NoFocus)
        layout.addWidget(drop)
        layout.addWidget(self.trim_name)
        layout.addWidget(self.video, 1)
        layout.addWidget(self.slider)
        layout.addLayout(row(*controls, self.pos_label, None, self.lc_btn))
        layout.addLayout(row("Start", self.start_edit, button("Set start [I]", self.set_start),
                             "End", self.end_edit, button("Set end [O]", self.set_end), None))
        layout.addWidget(self.key_hint)
        layout.addLayout(row("Output format", self.trim_format, self.exact, None, self.trim_btn))
        return tab

    def _join_tab(self):
        tab = QWidget()
        layout = QVBoxLayout(tab)
        drop = DropZone("Drop two or more videos here to join")
        drop.picked.connect(self.add_join)
        self.join_list = FileList(reorder=True)
        self.join_list.dropped.connect(self.add_join)
        self.join_format = format_box(["mkv", "mp4", "mov", "webm"])
        self.join_btn = button("Join", self.join, primary=True)
        hint = QLabel("Drag items to change the order. Videos are joined from top to bottom.")
        hint.setObjectName("hint")
        layout.addWidget(drop)
        layout.addWidget(self.join_list, 1)
        layout.addWidget(hint)
        layout.addLayout(row("Output format", self.join_format, None,
                             button("Remove selected", self.join_list.remove_selected),
                             button("Clear", self.join_list.clear), self.join_btn))
        return tab

    # ----- common

    def _load_ffmpeg(self, saved):
        ffmpeg, ffprobe = find_ffmpeg(saved)
        self.runner.ffmpeg, self.ffprobe = ffmpeg, ffprobe
        if ffmpeg:
            self.encoders = list_encoders(ffmpeg)
            self.settings.setValue("ffmpeg", ffmpeg)
            self.ffmpeg_label.setText(f"FFmpeg: {ffmpeg}")
        else:
            self.ffmpeg_label.setText("FFmpeg not found. Click 'Set FFmpeg…'")
        self.lc_btn.setVisible(bool(self.losslesscut_path()))

    def choose_ffmpeg(self):
        path, _ = QFileDialog.getOpenFileName(self, "Select ffmpeg.exe (ffprobe.exe must be beside it)")
        if not path:
            return
        if Path(path).stem.lower() != "ffmpeg" or find_ffmpeg(path)[0] != path:
            self.warn("Pick the ffmpeg file itself, with ffprobe in the same folder.")
            return
        self._load_ffmpeg(path)

    def losslesscut_path(self):
        if self.runner.ffmpeg:
            exe = Path(self.runner.ffmpeg).parent.parent / "LosslessCut.exe"
            if exe.is_file():
                return str(exe)
        return None

    def open_losslesscut(self):
        files = [self.trim_info["path"]] if self.trim_info else []
        QProcess.startDetached(self.losslesscut_path(), files)

    def choose_folder(self):
        folder = QFileDialog.getExistingDirectory(self, "Output folder")
        if folder:
            self.out_dir = folder
            self.folder_label.setText(f"Save to: {folder}")

    def reset_folder(self):
        self.out_dir = ""
        self.folder_label.setText("Save to: same folder as source")

    def open_folder(self):
        folder = self.out_dir or (str(Path(self.last_output).parent) if self.last_output else "")
        if folder:
            QDesktopServices.openUrl(QUrl.fromLocalFile(folder))

    def output_for(self, source, suffix, ext, taken=()):
        src = Path(source)
        return unique_path(self.out_dir or src.parent, f"{src.stem}_{suffix}", ext, taken)

    def temp_path(self, ext):
        self.tmp_count += 1
        return str(Path(self.tmp.name) / f"part{self.tmp_count}.{ext}")

    def warn(self, text):
        QMessageBox.warning(self, "Video Tool", text)

    def ready(self):
        if self.runner.ffmpeg:
            return True
        self.warn("Set the FFmpeg path first.")
        return False

    def read_files(self, paths):
        infos = []
        for path in paths:
            try:
                if Path(path).is_file():
                    infos.append(probe(self.ffprobe, path))
            except (ValueError, OSError, subprocess.SubprocessError) as err:
                self.log.appendPlainText(f"Skipped {Path(path).name}: {err}")
        return infos

    def _set_progress(self, value):
        self.bar.setRange(0, 0 if value < 0 else 100)
        if value >= 0:
            self.bar.setValue(value)

    def _set_busy(self, busy):
        self.cancel_btn.setEnabled(busy)
        self.tabs.setEnabled(not busy)

    def dragEnterEvent(self, e):
        if e.mimeData().hasUrls() and self.tabs.isEnabled():
            e.acceptProposedAction()

    def dropEvent(self, e):
        paths = [u.toLocalFile() for u in e.mimeData().urls() if u.isLocalFile()]
        if paths:
            (self.add_convert, self.load_trim, self.add_join)[self.tabs.currentIndex()](paths)
            e.acceptProposedAction()

    def closeEvent(self, e):
        proc = self.runner.proc
        self.runner.cancel()
        if proc:
            proc.waitForFinished(3000)
        self._stop_key_scan()
        self.player.setSource(QUrl())
        try:
            self.tmp.cleanup()
        except OSError:
            pass
        super().closeEvent(e)

    # ----- convert

    def _add_to(self, widget, paths):
        if not self.ready():
            return
        for info in self.read_files(paths):
            item = QListWidgetItem(f"{Path(info['path']).name}    [{describe(info)}]")
            item.setToolTip(info["path"])
            item.setData(Qt.UserRole, info)
            widget.addItem(item)

    def add_convert(self, paths):
        self._add_to(self.conv_list, paths)

    def convert(self):
        if not self.ready():
            return
        ext, encode = self.conv_format.currentData(), self.conv_mode.currentData()
        jobs, taken = [], set()
        for info in self.conv_list.infos():
            name = Path(info["path"]).name
            problems = [] if encode else copy_problems(info, ext)
            if problems:
                self.log.appendPlainText(
                    f"Skipped {name}: {', '.join(problems)} can't be copied into "
                    f"{ext.upper()}. Choose Re-encode or MKV.")
                continue
            if ext == "mp3" and not first_stream(info, "audio"):
                self.log.appendPlainText(f"Skipped {name}: no audio track")
                continue
            out = self.output_for(info["path"], "converted", ext, taken)
            taken.add(out)
            args = encode_args(ext, self.encoders) if encode else copy_args(info, ext)
            jobs.append({"args": ["-i", info["path"], *args], "output": out,
                         "duration": info["duration"], "label": f"Converting {name}"})
        if jobs:
            self.last_output = jobs[-1]["output"]
            self.runner.start(jobs, stop_on_error=False)
        elif not self.conv_list.count():
            self.warn("Add a video first.")
        else:
            self.warn("Nothing could be converted with these settings. See the log.")

    # ----- trim

    def load_trim(self, paths):
        if not self.ready() or not paths:
            return
        infos = self.read_files(paths[:1])
        if not infos:
            return
        info = infos[0]
        self._stop_key_scan()
        self.player.setSource(QUrl())
        self.trim_info = None
        self.trim_name.setText("Preparing…")
        if not needs_remux(info):
            self._show_trim(info, info)
            return
        fixed = self.temp_path("mkv")

        def done(ok):
            fixed_info = self.read_files([fixed]) if ok else []
            if fixed_info:
                self._show_trim(info, fixed_info[0])
            else:
                self.trim_name.setText("Could not prepare this video")

        self.runner.start([{"args": ["-i", info["path"], *copy_args(info, "mkv")],
                            "output": fixed, "duration": info["duration"],
                            "label": "Preparing preview (lossless)", "temp": True}], done)

    def _show_trim(self, original, working):
        self.trim_info, self.trim_source = original, working
        self.trim_name.setText(f"{Path(original['path']).name}    [{describe(working)}]")
        self.start_edit.setText(fmt_time(0))
        self.end_edit.setText(fmt_time(working["duration"] or 0))
        self.player.setSource(QUrl.fromLocalFile(working["path"]))
        self.player.pause()
        self._scan_keyframes(working)

    def _scan_keyframes(self, info):
        self.keyframes = []
        if not first_stream(info, "video"):
            self.update_key_hint()
            return
        self.key_hint.setText("Finding keyframes…")
        proc = QProcess(self)

        def done(code, _status):
            text = bytes(proc.readAllStandardOutput()).decode("utf-8", "replace")
            times = []
            for line in text.splitlines():
                parts = line.split(",")
                t = to_float(parts[0])
                if len(parts) > 1 and "K" in parts[1] and t is not None:
                    times.append(max(0.0, t - info["start_time"]))
            self.keyframes = sorted(times)
            self.key_proc = None
            proc.deleteLater()
            self.update_key_hint()

        proc.finished.connect(done)
        self.key_proc = proc
        proc.start(self.ffprobe, ["-v", "error", "-select_streams", "V:0", "-show_entries",
                                  "packet=pts_time,flags", "-of", "csv=p=0", info["path"]])

    def _stop_key_scan(self):
        if self.key_proc:
            self.key_proc.finished.disconnect()
            self.key_proc.kill()
            self.key_proc.waitForFinished(2000)
            self.key_proc = None

    def update_key_hint(self):
        try:
            start = parse_time(self.start_edit.text())
        except ValueError:
            self.key_hint.setText("Time format: HH:MM:SS.mmm")
            return
        if self.exact.isChecked():
            self.key_hint.setText("The cut will be exact.")
        elif self.keyframes:
            i = bisect_right(self.keyframes, start + 0.001)
            actual = self.keyframes[i - 1] if i else 0.0
            self.key_hint.setText(f"Lossless cut will start at keyframe {fmt_time(actual)}")
        else:
            self.key_hint.setText("")

    def _position_changed(self, ms):
        if not self.slider.isSliderDown():
            self.slider.setValue(ms)
        self.pos_label.setText(fmt_time(ms / 1000))

    def _if_trim(self, slot):
        if self.tabs.currentIndex() == 1 and self.tabs.isEnabled():
            slot()

    def toggle_play(self):
        if self.player.playbackState() == QMediaPlayer.PlayingState:
            self.player.pause()
        else:
            self.player.play()

    def seek(self, delta):
        self.player.setPosition(max(0, min(self.player.duration(), self.player.position() + delta)))

    def set_start(self):
        self.start_edit.setText(fmt_time(self.player.position() / 1000))
        self.update_key_hint()

    def set_end(self):
        self.end_edit.setText(fmt_time(self.player.position() / 1000))

    def trim(self):
        if not self.ready():
            return
        if not self.trim_info:
            self.warn("Load a video first.")
            return
        try:
            start, end = parse_time(self.start_edit.text()), parse_time(self.end_edit.text())
        except ValueError:
            self.warn("Use the time format HH:MM:SS.mmm")
            return
        if end <= start:
            self.warn("End time must be after start time.")
            return
        duration = self.trim_source["duration"]
        if duration and start >= duration:
            self.warn("Start time is past the end of the video.")
            return
        if duration:
            end = min(end, duration)
        ext, exact, info = self.trim_format.currentData(), self.exact.isChecked(), self.trim_source
        problems = [] if exact else copy_problems(info, ext)
        if problems:
            self.warn(f"{', '.join(problems)} can't be copied into {ext.upper()}.\n"
                      "Choose MKV, or tick Frame-accurate to re-encode.")
            return
        out = self.output_for(self.trim_info["path"], "trimmed", ext)
        self.last_output = out
        self.runner.start([{
            "args": trim_args(info, info["path"], start, end, ext, self.encoders, exact),
            "output": out, "duration": end - start, "label": "Trimming"}])

    # ----- join

    def add_join(self, paths):
        self._add_to(self.join_list, paths)

    def join(self):
        if not self.ready():
            return
        originals = self.join_list.infos()
        if len(originals) < 2:
            self.warn("Add at least two videos.")
            return
        ext = self.join_format.currentData()
        sources, jobs = [], []
        for info in originals:
            if needs_remux(info):
                fixed = self.temp_path("mkv")
                jobs.append({"args": ["-i", info["path"], *copy_args(info, "mkv")],
                             "output": fixed, "duration": info["duration"],
                             "label": f"Preparing {Path(info['path']).name}", "temp": True})
                sources.append(fixed)
            else:
                sources.append(info["path"])

        def merge(ok=True):
            if not ok:
                return
            infos = self.read_files(sources)
            if len(infos) != len(sources):
                self.warn("One of the files could not be read.")
                return
            for info, original in zip(infos, originals):
                info["path"] = original["path"]  # show real names in messages
            problems = join_differences(infos) + copy_problems(infos[0], ext)
            out = self.output_for(originals[0]["path"], "joined", ext)
            total = sum(i["duration"] or 0 for i in infos)
            try:
                if problems:
                    answer = QMessageBox.question(
                        self, "Can't join without re-encoding",
                        "\n".join(problems[:8]) + "\n\nRe-encode and join anyway?")
                    if answer != QMessageBox.Yes:
                        return
                    args = join_encode_args(infos, sources, ext, self.encoders)
                else:
                    listing = self.temp_path("txt")
                    Path(listing).write_text(concat_list_text(sources), encoding="utf-8")
                    args = ["-f", "concat", "-safe", "0", "-i", listing,
                            *copy_args(infos[0], ext)]
            except (ValueError, TypeError) as err:
                self.warn(str(err))
                return
            self.last_output = out
            self.runner.start([{"args": args, "output": out, "duration": total,
                                "label": "Joining"}])

        if jobs:
            self.runner.start(jobs, merge)
        else:
            merge()


STYLE = """
QWidget { background:#151821; color:#e6e9f2; font-size:13px; }
QTabWidget::pane { border:1px solid #2a3040; border-radius:8px; }
QTabBar::tab { padding:8px 26px; background:#1d212d; border-top-left-radius:6px;
               border-top-right-radius:6px; margin-right:2px; }
QTabBar::tab:selected { background:#4f7cff; color:white; }
#drop { border:2px dashed #3d4660; border-radius:10px; }
#drop:hover { border-color:#4f7cff; }
#drop QLabel { background:transparent; }
#hint { color:#8b93a7; }
QCheckBox::indicator { width:14px; height:14px; border:1px solid #6b7590; border-radius:3px; }
QCheckBox::indicator:checked { background:#4f7cff; border-color:#9db5ff; }
QPushButton { background:#262c3b; border:none; border-radius:6px; padding:7px 14px; }
QPushButton:hover { background:#323a4f; }
QPushButton:disabled { color:#666d7e; }
QPushButton#primary { background:#4f7cff; color:white; font-weight:bold; padding:7px 26px; }
QPushButton#primary:hover { background:#668dff; }
QListWidget, QPlainTextEdit, QLineEdit, QComboBox {
    background:#1d212d; border:1px solid #2a3040; border-radius:6px; padding:4px; }
QListWidget::item { padding:7px; }
QListWidget::item:selected { background:#303a5c; }
QProgressBar { background:#1d212d; border-radius:6px; text-align:center; }
QProgressBar::chunk { background:#4f7cff; border-radius:6px; }
"""


def main():
    app = QApplication(sys.argv)
    app.setStyle("Fusion")
    app.setStyleSheet(STYLE)
    window = MainWindow()
    window.show()
    sys.exit(app.exec())


if __name__ == "__main__":
    main()
