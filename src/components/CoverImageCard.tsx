import React from "react";
import { Image, Sparkles, X } from "lucide-react";
import { CoverConfig } from "../types/video";

interface CoverImageCardProps {
  cover: CoverConfig | null;
  format: string;
  busy: boolean;
  onPickImage: () => void;
  onChange: (cover: CoverConfig | null) => void;
}

const OPENING_DURATIONS = [0, 1, 1.5, 2, 3];

export const CoverImageCard: React.FC<CoverImageCardProps> = ({
  cover,
  format,
  busy,
  onPickImage,
  onChange,
}) => {
  const unsupportedContainer = format === "mp3" || format === "webm";

  return (
    <div className="rounded-xl bg-[var(--bg-surface-elevated)]/50 border border-[var(--border-hairline)] p-2.5 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)] flex items-center gap-1.5">
          <Image className="w-3.5 h-3.5 text-[var(--accent)]" />
          Cover / Thumbnail
        </span>
        {cover && (
          <button
            type="button"
            disabled={busy}
            onClick={() => onChange(null)}
            title="Remove cover image"
            className="w-5 h-5 rounded flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--danger)] hover:bg-[var(--danger-soft)] disabled:opacity-45 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {unsupportedContainer ? (
        <div className="text-[11px] text-[var(--text-muted)] leading-snug">
          Cover and thumbnail apply to MKV, MP4, or MOV output.
        </div>
      ) : !cover ? (
        <button
          type="button"
          disabled={busy}
          onClick={onPickImage}
          className="w-full h-8 px-2.5 rounded-lg bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] disabled:opacity-45 border border-dashed border-[var(--border-strong)] text-[11.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] flex items-center justify-center gap-1.5 ui-transition cursor-pointer disabled:cursor-not-allowed"
        >
          <Image className="w-3.5 h-3.5 text-[var(--accent)]" />
          Choose Thumbnail Image…
        </button>
      ) : (
        <div className="space-y-2">
          <div className="flex items-center gap-2 rounded-lg bg-[var(--bg-input)] border border-[var(--border-hairline)] p-1.5">
            {cover.imagePreviewUrl ? (
              <img
                src={cover.imagePreviewUrl}
                alt=""
                className="w-10 h-7 rounded object-cover shrink-0 border border-white/10"
              />
            ) : (
              <div className="w-10 h-7 rounded bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center shrink-0">
                <Image className="w-3.5 h-3.5" />
              </div>
            )}
            <div className="min-w-0 flex-1">
              <div
                className="text-[11px] font-medium text-[var(--text-primary)] truncate"
                title={cover.imagePath}
              >
                {cover.imagePath.split(/[\\/]/).pop()}
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={onPickImage}
                className="text-[10.5px] text-[var(--accent)] hover:underline cursor-pointer"
              >
                Change image…
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[var(--bg-input)] border border-[var(--border-hairline)]">
            <button
              type="button"
              disabled={busy}
              onClick={() => onChange({ ...cover, mode: "attach" })}
              className={`h-7 px-2 rounded-lg text-[11px] font-medium ui-transition cursor-pointer ${
                cover.mode === "attach"
                  ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--border-strong)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              Cover (lossless)
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => onChange({ ...cover, mode: "prepend" })}
              className={`h-7 px-2 rounded-lg text-[11px] font-medium ui-transition cursor-pointer ${
                cover.mode === "prepend"
                  ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-xs ring-1 ring-[var(--border-strong)]"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
            >
              Thumbnail
            </button>
          </div>

          {cover.mode === "prepend" ? (
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[10.5px] text-[var(--text-secondary)]">
                <span>Thumbnail length</span>
                <div className="flex items-center gap-1">
                  {OPENING_DURATIONS.map((sec) => (
                    <button
                      key={sec}
                      type="button"
                      disabled={busy}
                      onClick={() => onChange({ ...cover, durationSec: sec })}
                      className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-medium cursor-pointer ${
                        Math.abs(cover.durationSec - sec) < 0.05
                          ? "bg-[var(--accent)] text-white"
                          : "bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {sec === 0 ? "1st frame" : `${sec}s`}
                    </button>
                  ))}
                </div>
              </div>
              <div className="text-[10px] text-[var(--text-muted)] flex items-center gap-1">
                <Sparkles className="w-3 h-3 text-[var(--accent)] shrink-0" />
                {cover.durationSec <= 0.1
                  ? "Places the thumbnail on frame 1 so platforms show it as the preview."
                  : "Adds this thumbnail at the start of the video with accurate audio and duration."}
              </div>
            </div>
          ) : (
            <div className="text-[10px] text-[var(--text-muted)] leading-snug">
              Attaches cover art without re-encoding video frames.
            </div>
          )}
        </div>
      )}
    </div>
  );
};
