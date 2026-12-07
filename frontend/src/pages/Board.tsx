/**
 * 第 04 屏：附近宠物成就 / 本周遛狗榜（融合 visual-overview.html 04 屏 `leaderboard-concept.jpeg` 视觉）
 * - 小狗头像趴在奶油大卡顶边 + 手绘漫画星芒（\ / ✦）
 * - 右上角悬浮圆形「休息日」贴纸徽章
 * - 里程 / 成就 / 狗友三个示例标签，默认不公开的「加入榜单」开关，保留「高温和下雨天，休息也算数」温柔文案
 */
import { useState } from 'react';
import { motion } from 'motion/react';
import { Badge, Disclaimer, MascotAvatar, PageHeader } from '../components/bits';
import { navigate } from '../lib/router';
import collie from '../assets/concept/collie-westlake.jpg';
import corgi from '../assets/concept/corgi-night.jpg';
import poodle from '../assets/concept/poodle-riverside.jpg';
import samoyed from '../assets/concept/samoyed-shop.jpg';

type BoardTab = 'distance' | 'achievement' | 'friends';

const TABS: ReadonlyArray<{ id: BoardTab; label: string; emoji: string }> = [
  { id: 'distance', label: '里程榜', emoji: '🏅' },
  { id: 'achievement', label: '成就榜', emoji: '✨' },
  { id: 'friends', label: '狗友榜', emoji: '🐾' },
];

const ROWS: Record<BoardTab, ReadonlyArray<{ rank: number; name: string; sub: string; metric: string; photo: string }>> = {
  distance: [
    { rank: 1, name: '团团', sub: '云蓝组 · 慢步探索', metric: '18.4 公里', photo: samoyed },
    { rank: 2, name: '可乐', sub: '云蓝组 · 绿道常客', metric: '16.9 公里', photo: collie },
    { rank: 3, name: '豆包', sub: '云蓝组 · 夜遛小队长', metric: '15.2 公里', photo: corgi },
  ],
  achievement: [
    { rank: 1, name: '可乐', sub: '点亮良渚 6 条步道', metric: '探索 82%', photo: collie },
    { rank: 2, name: '奶盖', sub: '解锁 5 处水碗与宝箱', metric: '探索 68%', photo: poodle },
    { rank: 3, name: '团团', sub: '连续 3 次雨后散步', metric: '探索 61%', photo: samoyed },
  ],
  friends: [
    { rank: 1, name: '奶盖', sub: '常在白鹭公园偶遇', metric: '5 位同路狗友', photo: poodle },
    { rank: 2, name: '团团', sub: '爱在草坪摇尾巴', metric: '4 位同路狗友', photo: samoyed },
    { rank: 3, name: '豆包', sub: '晚间河畔小分队', metric: '3 位同路狗友', photo: corgi },
  ],
};

function ScallopedRankBadge({ rank }: { rank: number }) {
  if (rank === 1) {
    return (
      <span className="relative grid size-8 shrink-0 place-items-center" aria-label="第 1 名">
        <svg viewBox="0 0 36 36" className="absolute inset-0 size-full drop-shadow-xs" aria-hidden="true">
          <path
            d="M18 2.5 C20.5 2.5 22 4.5 24.5 5.2 C27 5.8 29.3 5 30.8 7 C32.3 9 31.3 11.2 32.1 13.7 C32.8 16.2 34.5 17.5 34.5 20 C34.5 22.5 32.5 23.8 31.8 26.2 C31.1 28.6 31.8 30.8 29.8 32.2 C27.8 33.6 25.6 32.6 23.2 33.3 C20.8 34 19.5 35.5 17 35.5 C14.5 35.5 13.2 33.8 10.8 33.1 C8.4 32.4 6.2 33.2 4.7 31.2 C3.2 29.2 4.2 27 3.5 24.5 C2.8 22 1.5 20.8 1.5 18.2 C1.5 15.6 3.5 14.2 4.2 11.8 C4.9 9.4 4.2 7.2 6.2 5.7 C8.2 4.2 10.4 5.2 12.8 4.5 C15.2 3.8 15.5 2.5 18 2.5 Z"
            fill="#C7D3F5"
          />
        </svg>
        <span className="relative text-[14px] font-black text-ink">1</span>
      </span>
    );
  }
  return (
    <span className="grid size-7 shrink-0 place-items-center rounded-full bg-[#F1EEE5] text-[13px] font-black text-ink-2">
      {rank}
    </span>
  );
}

export function BoardPage() {
  const [tab, setTab] = useState<BoardTab>('distance');
  const [joined, setJoined] = useState(false);

  return (
    <div className="scroll-area flex flex-1 flex-col bg-gradient-to-b from-[#EBF3E8] via-[#E5EFE2] to-[#EEF3E7]">
      <PageHeader title="附近宠物成就" onBack={() => navigate({ name: 'map' })} right={<Badge text="示例" />} />

      <div className="px-4 pb-6 pt-3">
        {/* 小狗趴在奶油大卡顶边 + 手绘漫画星芒 + 右上角「休息日」贴纸 */}
        <div className="relative pt-12">
          {/* 手绘漫画星芒与小狗头像 */}
          <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex items-end justify-center gap-3">
            <svg width="34" height="30" viewBox="0 0 34 30" className="mb-3 text-[#6B744E]" aria-hidden="true">
              <path d="M8 22 L15 8 M18 24 L25 12" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
              <circle cx="5" cy="12" r="2.2" fill="none" stroke="currentColor" strokeWidth="1.8" />
            </svg>
            <div className="relative">
              <MascotAvatar size={84} className="ring-[5px] ring-[#FAF6EA] shadow-[0_8px_22px_rgb(75_46_31/0.16)]" />
              <span className="absolute -bottom-1 left-1/2 -translate-x-1/2 rounded-full bg-[#FAF6EA] px-2 text-[11px] font-black text-ink-2 shadow-xs">
                🐾 🐾
              </span>
            </div>
            <svg width="34" height="30" viewBox="0 0 34 30" className="mb-3 text-[#6B744E]" aria-hidden="true">
              <path d="M12 10 L12 20 M7 15 L17 15" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
              <path d="M23 19 L29 9" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
            </svg>
          </div>

          {/* 悬浮右上角圆形「休息日」贴纸 */}
          <div className="absolute right-1 top-6 z-20 flex size-16 rotate-6 flex-col items-center justify-center rounded-full border-2 border-white bg-[#FAF6EA] text-center shadow-[0_8px_18px_rgb(75_46_31/0.14)]">
            <span className="text-[13px] font-black leading-none text-ink">休息日</span>
            <span className="mt-0.5 text-[9px] font-extrabold text-[#6B744E]">也算数 ☁️</span>
          </div>

          {/* 柔和有机奶油大卡 */}
          <section
            className="relative rounded-[34px] border-2 border-white/95 bg-[#FAF6EA] px-5 pb-5 pt-11 shadow-[0_16px_40px_rgb(75_46_31/0.11)]"
            aria-label="本周遛狗榜"
          >
            <div className="text-center">
              <h2 className="text-[24px] font-black tracking-tight text-ink">本周遛狗榜</h2>
              <p className="mt-1 text-[12px] font-bold text-ink-3">云蓝组 · 只显示昵称和示例数据，默认不公开</p>
            </div>

            {/* 三标签切换：里程 / 成就 / 狗友 */}
            <div className="mt-4 flex gap-1 rounded-full bg-[#EFECE1] p-1" role="tablist" aria-label="榜单维度">
              {TABS.map((t) => {
                const active = tab === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setTab(t.id)}
                    className={`flex min-h-9 flex-1 items-center justify-center gap-1 rounded-full text-[13px] font-black transition-all ${
                      active ? 'bg-white text-ink shadow-[0_2px_8px_rgb(75_46_31/0.10)]' : 'text-ink-3'
                    }`}
                  >
                    <span aria-hidden="true">{t.emoji}</span>
                    {t.label}
                  </button>
                );
              })}
            </div>

            {/* 榜单列表 */}
            <motion.ul
              key={tab}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.18 }}
              className="mt-4 divide-y divide-ink/[0.08]"
            >
              {ROWS[tab].map((row) => (
                <li key={row.name} className="flex items-center gap-3 py-3.5">
                  <ScallopedRankBadge rank={row.rank} />
                  <img
                    src={row.photo}
                    alt={`${row.name}示例头像`}
                    className="size-12 shrink-0 rounded-full object-cover ring-2 ring-white shadow-xs"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[16px] font-black text-ink">{row.name}</p>
                    <p className="truncate text-[12px] font-bold text-ink-3">{row.sub}</p>
                  </div>
                  <span className="shrink-0 rounded-full bg-white px-3 py-1 text-[14px] font-black tabular-nums text-[#5E48B2] shadow-2xs ring-1 ring-ink/[0.05]">
                    {row.metric}
                  </span>
                </li>
              ))}
            </motion.ul>

            {/* 默认关闭的温柔「加入榜单」开关 */}
            <div className="mt-4 flex items-center justify-between gap-3 rounded-[22px] bg-white/85 px-4 py-3.5 ring-1 ring-ink/[0.06]">
              <div>
                <p className="text-[15px] font-black text-ink">加入榜单</p>
                <p className="text-[12px] font-bold text-ink-3">高温和下雨天，休息也算数 ☂️</p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={joined}
                aria-label="加入榜单"
                onClick={() => setJoined((v) => !v)}
                className={`relative h-9 w-16 shrink-0 rounded-full transition-colors ${joined ? 'bg-[#7B5CE0]' : 'bg-[#D6D2C7]'}`}
              >
                <span
                  className={`absolute top-1 size-7 rounded-full bg-white shadow transition-transform ${joined ? 'translate-x-8' : 'translate-x-1'}`}
                />
              </button>
            </div>

            {joined && (
              <p className="mt-2.5 text-center text-[12px] font-extrabold text-[#5E48B2]" role="status">
                已勾选示例加入（比赛版只存在本机，不上传排名也不展示小区住址）
              </p>
            )}
          </section>
        </div>

        <p className="mt-4 px-2 text-center text-[12px] font-bold leading-relaxed text-ink-3">
          不展示精确小区或实时位置；所有榜单人物与数字均为概念示例。
        </p>
      </div>

      <Disclaimer />
    </div>
  );
}
