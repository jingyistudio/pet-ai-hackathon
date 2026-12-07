/** 开始页：吉祥物探头在奶油卡上（mascot-v1 的构图），两个入口。演示走「用示例小号团子」（Q7）。 */
import { useState } from 'react';
import { mascotUrl, Disclaimer } from '../components/bits';
import { navigate } from '../lib/router';
import { IS_PUBLIC } from '../lib/services';
import { useApp } from '../lib/state';

export function StartPage() {
  const { loadDemo } = useApp();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const useDemo = async () => {
    setBusy(true);
    setError(null);
    try {
      await loadDemo();
      navigate({ name: 'persona' });
    } catch (err) {
      console.error('[start] 载入示例小号失败', err);
      setError('示例数据没载入，检查一下本机后端是否在跑。');
      setBusy(false);
    }
  };

  return (
    <div className="scroll-area flex flex-1 flex-col">
      <div className="relative mx-4 mt-4 overflow-hidden rounded-[32px] border-2 border-white shadow-[0_18px_40px_rgb(75_46_31/0.14)]">
        <span className="pointer-events-none absolute left-3.5 top-3.5 z-10 inline-flex items-center gap-1 rounded-full bg-white/92 px-3 py-1 text-[12px] font-black text-[#6B4FD3] shadow-sm backdrop-blur-xs">
          🐾 良渚宠物探索地图
        </span>
        <img src={mascotUrl} alt="遛遛的奶白色小狗趴在卡片上" className="block w-full" />
        <div className="absolute inset-x-0 bottom-0 top-[60%] flex flex-col justify-center px-8">
          <p className="text-[13px] font-extrabold tracking-wide text-ink-3">遛遛 · 街区散步</p>
          <h1 className="mt-1 text-[25px] font-black leading-tight text-ink">按它今天的状态选路，<br />每走一次，地图亮一点</h1>
          <p className="mt-1.5 text-[13px] font-bold leading-relaxed text-ink-2">建个小号，看适合它的路线，走完留下一张纪念地图。</p>
        </div>
      </div>
      <div className="mx-4 mt-3.5 flex items-center justify-center gap-1.5">
        <span className="rounded-full bg-[#F4F0FC] px-2.5 py-1 text-[11px] font-black text-[#5E48B2]">🗺️ 点亮街区迷雾</span>
        <span className="rounded-full bg-[#FFF4DA] px-2.5 py-1 text-[11px] font-black text-[#9A530B]">🧬 测汪星 MBTI</span>
        <span className="rounded-full bg-[#E9F8EE] px-2.5 py-1 text-[11px] font-black text-[#1F7A3E]">📮 收集明信片</span>
      </div>
      <div className="mt-4 flex flex-col gap-3 px-6">
        <button type="button" className="btn-primary" onClick={useDemo} disabled={busy}>
          {busy ? '载入中…' : '🐾 用示例小号「团子」体验'}
        </button>
        {!IS_PUBLIC && (
          <button type="button" className="btn-outline min-h-12 w-full" onClick={() => navigate({ name: 'profile' })}>
            ✨ 建我自己的小号 & 测 MBTI
          </button>
        )}
        {IS_PUBLIC && (
          <button type="button" className="btn-ghost min-h-12" onClick={() => navigate({ name: 'quiz' })}>
            试玩性格测验（不保存）
          </button>
        )}
        {error && <p className="text-center text-[14px] font-bold text-alert" role="alert">{error}</p>}
        <a href={`${import.meta.env.BASE_URL}liuliu/index.html`} className="text-center text-[13px] font-extrabold text-ink/80 underline">游客带狗散步的交互样稿（远期概念，另一个入口）</a>
        <p className="text-center text-[12px] leading-relaxed text-ink/80">
          {IS_PUBLIC ? '公开版只用示例宠物，不收集任何信息。' : '档案和遛狗记录只存在这台电脑的浏览器里。'}
          <a href="#/about" className="ml-1 font-extrabold underline">数据和位置说明</a>
        </p>
      </div>
      <div className="mt-auto pt-4">
        <Disclaimer />
      </div>
    </div>
  );
}
