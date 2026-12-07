/**
 * 顶部悬浮探索度胶囊：圆形爪印进度环 + 「已探索 · 模拟 XX%」 + 暖琥珀「任务点 X / Y ›」。
 */
export function ExploreHudPill({
  exploredPct,
  doneTasks,
  totalTasks,
  subLabel = '已探索 · 模拟',
  onTasksClick,
}: {
  exploredPct: number;
  doneTasks: number;
  totalTasks: number;
  subLabel?: string;
  onTasksClick?: () => void;
}) {
  const pct = Math.max(0, Math.min(100, Math.round(exploredPct)));
  const r = 13;
  const c = 2 * Math.PI * r;
  const dash = ((pct / 100) * c).toFixed(1);

  return (
    <div className="pointer-events-auto inline-flex items-center gap-2 rounded-full border border-white/95 bg-white/92 py-1 pl-1.5 pr-1.5 shadow-[0_6px_20px_rgb(75_46_31/0.12)] backdrop-blur-md">
      <div className="flex items-center gap-2 pl-0.5">
        <span className="relative grid size-8 shrink-0 place-items-center" aria-hidden="true">
          <svg viewBox="0 0 32 32" className="size-8 -rotate-90">
            <circle cx="16" cy="16" r={r} fill="none" stroke="#ECE6FA" strokeWidth="3" />
            <circle
              cx="16"
              cy="16"
              r={r}
              fill="none"
              stroke="#7B5CE0"
              strokeWidth="3"
              strokeLinecap="round"
              strokeDasharray={`${dash} ${c.toFixed(1)}`}
            />
          </svg>
          <span className="absolute text-[11px] leading-none">🐾</span>
        </span>
        <div className="leading-tight">
          <span className="block text-[10px] font-bold text-ink-3">{subLabel}</span>
          <strong className="block text-[14px] font-black tabular-nums text-ink">{pct}%</strong>
        </div>
      </div>
      {totalTasks > 0 && (
        <button
          type="button"
          onClick={onTasksClick}
          className="inline-flex items-center gap-1 rounded-full bg-gradient-to-br from-[#FDE7B6] to-[#F6CF86] px-2.5 py-1 text-left shadow-inner transition-transform active:scale-95"
        >
          <span className="leading-tight">
            <span className="block text-[9.5px] font-bold text-[#7A5114]">任务点</span>
            <strong className="block text-[12.5px] font-black tabular-nums text-[#4B2E1F]">
              {doneTasks} / {totalTasks}
            </strong>
          </span>
          <span className="text-[12px] font-black text-[#8B5E1A]" aria-hidden="true">›</span>
        </button>
      )}
    </div>
  );
}
