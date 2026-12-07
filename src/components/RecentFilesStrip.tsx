import React from "react";
import { Clock } from "lucide-react";
import { RecentFileEntry } from "../types/video";

interface RecentFilesStripProps {
  recent: RecentFileEntry[];
  onOpenRecent: (entry: RecentFileEntry) => void;
  maxItems?: number;
}

export const RecentFilesStrip: React.FC<RecentFilesStripProps> = ({
  recent,
  onOpenRecent,
  maxItems = 5,
}) => {
  if (recent.length === 0) return null;

  return (
    <div className="w-full max-w-lg rounded-xl bg-[var(--bg-surface)]/70 border border-[var(--border-hairline)] p-3 space-y-2 text-left">
      <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)] flex items-center gap-1.5">
        <Clock className="w-3 h-3 text-[var(--accent)]" />
        Recent Files
      </div>
      <div className="flex flex-wrap gap-1.5">
        {recent.slice(0, maxItems).map((item) => (
          <button
            key={item.path}
            type="button"
            onClick={() => onOpenRecent(item)}
            title={item.path}
            className="max-w-[210px] h-7 px-2.5 rounded-lg bg-[var(--bg-surface-elevated)] hover:bg-[var(--bg-surface-hover)] border border-[var(--border-hairline)] text-[11px] font-medium text-[var(--text-primary)] flex items-center gap-1.5 ui-transition cursor-pointer"
          >
            <span className="truncate">{item.fileName}</span>
            <span className="text-[9.5px] uppercase text-[var(--text-muted)] shrink-0">
              {item.tool}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
};
