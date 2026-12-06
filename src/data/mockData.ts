import { AppSettings, ConvertItem, LogEntry, MediaInfo } from "../types/video";

export const FFMPEG_RELEASE_META = {
  provider: "CODEX FFMPEG @ gyan.dev",
  officialPageUrl: "https://ffmpeg.org/download.html#build-windows",
  buildsPageUrl: "https://www.gyan.dev/ffmpeg/builds/",
  zipUrl: "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip",
  sha256Url: "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip.sha256",
  version: "9.1",
  releaseDate: "2026-11-20",
  downloadSizeLabel: "113 MB",
  downloadSizeBytes: 118_489_088, // ~113 MB
  license: "GPLv3 (64-bit static essentials build)",
  installTargetDisplay: "%LOCALAPPDATA%\\VideoTool\\ffmpeg\\bin",
};

export const DETECTION_ORDER = [
  "1. Saved path from Settings",
  "2. App data (%LOCALAPPDATA%\\VideoTool\\ffmpeg\\bin)",
  "3. Next to PureCut .exe",
  "4. System PATH",
  "5. Common locations (winget, Scoop, Chocolatey, C:\\ffmpeg\\bin)",
];

export const FULL_ENCODERS = [
  "libx264",
  "libx265",
  "libvpx-vp9",
  "libvpx",
  "libopus",
  "libvorbis",
  "aac",
  "libmp3lame",
];

export const LIMITED_ENCODERS = [
  "libx264",
  "aac",
  // Simulates a build missing WebM (libvpx/libopus) and MP3 (libmp3lame) encoders
];

export const DEFAULT_SETTINGS: AppSettings = {
  ffmpegPath: "C:\\Users\\boka420\\AppData\\Local\\VideoTool\\ffmpeg\\bin\\ffmpeg.exe",
  ffmpegVersion: "9.1-essentials_build-www.gyan.dev",
  ffmpegSource: "App data (%LOCALAPPDATA%)",
  ffprobeFound: true,
  losslessCutPath: "F:\\Downloads\\LosslessCut-win-x64\\LosslessCut.exe",
  encoders: FULL_ENCODERS,
  defaultOutputDir: "",
  theme: "light",
  reduceMotion: false,
};

export const MOCK_TRIM_VIDEO: MediaInfo = {
  id: "trim-1",
  path: "F:\\Captures\\Screen Recording 2026-12-05 (OBS).mkv",
  fileName: "Screen Recording 2026-12-05 (OBS).mkv",
  stem: "Screen Recording 2026-12-05 (OBS)",
  ext: "mkv",
  folder: "F:\\Captures",
  duration: 278.12,
  startTime: 0,
  sizeBytes: 184_520_400,
  needsRemux: false,
  keyframes: [
    0, 8.4, 16.8, 25.2, 33.6, 42.16, 50.56, 59.0, 67.4, 75.8, 84.2, 92.6, 101.0,
    109.4, 117.8, 126.2, 134.6, 143.0, 151.4, 159.8, 168.2, 176.6, 185.0,
    193.4, 201.8, 210.2, 218.6, 227.0, 235.4, 243.8, 252.2, 260.6, 269.0,
  ],
  previewColor: "from-slate-800 via-indigo-950 to-slate-900",
  streams: [
    {
      codecType: "video",
      codecName: "hevc",
      profile: "Main",
      width: 2560,
      height: 1440,
      pixFmt: "yuv420p",
      fps: "60",
    },
    {
      codecType: "audio",
      codecName: "aac",
      sampleRate: 48000,
      channels: 2,
    },
  ],
};

export const MOCK_CONVERT_ITEMS: ConvertItem[] = [
  {
    id: "conv-1",
    outputStem: "Gameplay Capture's Final_converted",
    selected: false,
    media: {
      id: "c1",
      path: "F:\\Videos\\Gameplay Capture's Final.mp4",
      fileName: "Gameplay Capture's Final.mp4",
      stem: "Gameplay Capture's Final",
      ext: "mp4",
      folder: "F:\\Videos",
      duration: 138.4,
      startTime: 0,
      sizeBytes: 94_200_000,
      needsRemux: false,
      previewColor: "from-sky-900 to-slate-900",
      streams: [
        {
          codecType: "video",
          codecName: "h264",
          profile: "High",
          width: 1920,
          height: 1080,
          pixFmt: "yuv420p",
          fps: "60",
        },
        {
          codecType: "audio",
          codecName: "aac",
          sampleRate: 48000,
          channels: 2,
        },
      ],
    },
  },
  {
    id: "conv-2",
    outputStem: "Bangla Lecture — পাঠ ১_converted",
    selected: false,
    media: {
      id: "c2",
      path: "F:\\Videos\\Bangla Lecture — পাঠ ১.webm",
      fileName: "Bangla Lecture — পাঠ ১.webm",
      stem: "Bangla Lecture — পাঠ ১",
      ext: "webm",
      folder: "F:\\Videos",
      duration: null,
      startTime: 0,
      sizeBytes: 62_450_000,
      needsRemux: true,
      previewColor: "from-violet-950 to-slate-900",
      streams: [
        {
          codecType: "video",
          codecName: "vp9",
          profile: "Profile 0",
          width: 1921,
          height: 1080,
          pixFmt: "yuv420p",
          fps: "30",
        },
        {
          codecType: "audio",
          codecName: "opus",
          sampleRate: 48000,
          channels: 2,
        },
      ],
    },
  },
  {
    id: "conv-3",
    outputStem: "Silent Screen Clip_converted",
    selected: false,
    media: {
      id: "c3",
      path: "F:\\Videos\\Silent Screen Clip.mkv",
      fileName: "Silent Screen Clip.mkv",
      stem: "Silent Screen Clip",
      ext: "mkv",
      folder: "F:\\Videos",
      duration: 45.8,
      startTime: 0,
      sizeBytes: 18_300_000,
      needsRemux: false,
      previewColor: "from-emerald-950 to-slate-900",
      streams: [
        {
          codecType: "video",
          codecName: "h264",
          profile: "High",
          width: 1280,
          height: 720,
          pixFmt: "yuv420p",
          fps: "30",
        },
      ],
    },
  },
];

export const MOCK_JOIN_MATCHING: MediaInfo[] = [
  {
    id: "join-1",
    path: "F:\\Clips\\Part 01 Intro.mp4",
    fileName: "Part 01 Intro.mp4",
    stem: "Part 01 Intro",
    ext: "mp4",
    folder: "F:\\Clips",
    duration: 48.2,
    startTime: 0,
    sizeBytes: 34_500_000,
    needsRemux: false,
    previewColor: "from-blue-950 via-slate-900 to-indigo-950",
    previewSubtitle: "00:00 – 00:48",
    streams: [
      {
        codecType: "video",
        codecName: "h264",
        profile: "High",
        width: 1920,
        height: 1080,
        pixFmt: "yuv420p",
        fps: "60",
      },
      {
        codecType: "audio",
        codecName: "aac",
        sampleRate: 48000,
        channels: 2,
      },
    ],
  },
  {
    id: "join-2",
    path: "F:\\Clips\\Part 02 Walkthrough.mp4",
    fileName: "Part 02 Walkthrough.mp4",
    stem: "Part 02 Walkthrough",
    ext: "mp4",
    folder: "F:\\Clips",
    duration: 94.6,
    startTime: 0,
    sizeBytes: 68_900_000,
    needsRemux: false,
    previewColor: "from-cyan-950 via-slate-900 to-blue-950",
    previewSubtitle: "00:00 – 01:34",
    streams: [
      {
        codecType: "video",
        codecName: "h264",
        profile: "High",
        width: 1920,
        height: 1080,
        pixFmt: "yuv420p",
        fps: "60",
      },
      {
        codecType: "audio",
        codecName: "aac",
        sampleRate: 48000,
        channels: 2,
      },
    ],
  },
];

export const MOCK_JOIN_MISMATCHED: MediaInfo[] = [
  MOCK_JOIN_MATCHING[0],
  MOCK_JOIN_MATCHING[1],
  {
    id: "join-3",
    path: "F:\\Clips\\Part 03 Browser Recording.webm",
    fileName: "Part 03 Browser Recording.webm",
    stem: "Part 03 Browser Recording",
    ext: "webm",
    folder: "F:\\Clips",
    duration: 32.5,
    startTime: 0,
    sizeBytes: 14_100_000,
    needsRemux: true,
    previewColor: "from-amber-950 via-slate-900 to-rose-950",
    previewSubtitle: "WebM · 720p · Mono",
    streams: [
      {
        codecType: "video",
        codecName: "vp9",
        profile: "Profile 0",
        width: 1280,
        height: 720,
        pixFmt: "yuv420p",
        fps: "30",
      },
      {
        codecType: "audio",
        codecName: "opus",
        sampleRate: 48000,
        channels: 1,
      },
    ],
  },
];

export const MOCK_EXISTING_FILES = new Set<string>([
  "f:\\videos\\gameplay capture's final_converted.mp4",
  "f:\\captures\\existing_demo.mkv",
]);

export const INITIAL_LOGS: LogEntry[] = [
  {
    id: "log-1",
    time: "23:20:04",
    level: "info",
    text: "FFmpeg detected [App data (%LOCALAPPDATA%)]: C:\\Users\\boka420\\AppData\\Local\\VideoTool\\ffmpeg\\bin\\ffmpeg.exe (v9.1-essentials_build-www.gyan.dev)",
  },
  {
    id: "log-2",
    time: "23:20:04",
    level: "info",
    text: "ffmpeg -version & ffprobe -version verified · 8 encoders active",
  },
  {
    id: "log-3",
    time: "23:20:05",
    level: "cmd",
    text: '> ffprobe -v error -select_streams V:0 -show_entries packet=pts_time,flags -of csv=p=0 "F:\\Captures\\Screen Recording 2026-12-05 (OBS).mkv"',
  },
  {
    id: "log-4",
    time: "23:20:05",
    level: "success",
    text: "Indexed 33 keyframes for Screen Recording 2026-12-05 (OBS).mkv",
  },
];
