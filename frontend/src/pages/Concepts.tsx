/**
 * 两张远期概念（六屏第 05、06 屏，深度对齐 visual-overview.html 第一组原型）：
 * - 05 无宠用户选本地狗：每张犬格卡片内嵌「迷你卡通点亮路线图 + 性格标签 + 看它地图 · 概念」
 * - 06 商家设置解锁福利：完整的「任务模板 / 路过次数 / 礼品数量 / 券或赠品 / 有效期 / 广告展示标签」表单预览
 * 只展示想法，不能下单、付款、接狗，也没有商家后台和核销；照片是 AI 生成的概念图。
 */
import { useState } from 'react';
import { Icon } from '../components/Icon';
import { Badge, Disclaimer, PageHeader } from '../components/bits';
import { navigate } from '../lib/router';
import collie from '../assets/concept/collie-westlake.jpg';
import corgi from '../assets/concept/corgi-night.jpg';
import poodle from '../assets/concept/poodle-riverside.jpg';
import samoyed from '../assets/concept/samoyed-shop.jpg';

const back = () => navigate({ name: 'map' });

const DOGS = [
  {
    name: '奶盖',
    photo: poodle,
    kind: '泰迪',
    chips: ['慢慢走', '喜欢安静', '精力中等'],
    pace: '良渚街道 · 爱在河边闻草（示例档案）',
    lit: 3,
    path: 'M20 52 C58 14 82 60 124 34 S194 10 232 38 S274 52 298 18',
  },
  {
    name: '团团',
    photo: samoyed,
    kind: '萨摩耶',
    chips: ['爱交朋友', '慢步探索'],
    pace: '附近街道 · 看看它常走的绿道和新点亮的路',
    lit: 4,
    path: 'M18 46 Q74 12 132 42 T236 26 T300 44',
  },
  {
    name: '可乐',
    photo: collie,
    kind: '边牧',
    chips: ['步子快', '喜欢宽绿道', '探索达人'],
    pace: '良渚街道 · 已点亮 5 条公园环线（示例档案）',
    lit: 5,
    path: 'M22 24 C72 56 126 12 178 44 S250 18 296 42',
  },
  {
    name: '豆包',
    photo: corgi,
    kind: '柯基',
    chips: ['夜遛小队长', '短慢舒适'],
    pace: '良渚街道 · 晚上精神好，路线平坦轻松',
    lit: 2,
    path: 'M24 44 C90 48 130 20 198 32 S260 44 294 26',
  },
] as const;

function MiniRoutePreview({ path }: { path: string }) {
  return (
    <div className="relative mt-2.5 h-[72px] overflow-hidden rounded-[14px] bg-[#E8F1DF] ring-1 ring-ink/[0.05]">
      <svg viewBox="0 0 320 72" className="block h-full w-full" aria-hidden="true">
        <path d="M-10 30 L330 16" stroke="#FFFDF5" strokeWidth="5" opacity="0.85" />
        <path d="M-10 54 L330 62" stroke="#FFFDF5" strokeWidth="4" opacity="0.75" />
        <path d={path} fill="none" stroke="#FFFFFF" strokeWidth="9" strokeLinecap="round" />
        <path d={path} fill="none" stroke="#7B5CE0" strokeWidth="4.8" strokeLinecap="round" />
        <circle cx="296" cy="24" r="5" fill="#F59326" stroke="#FFFFFF" strokeWidth="2" />
      </svg>
      <span className="absolute bottom-1.5 right-2 rounded-full bg-white/90 px-2 py-0.5 text-[10px] font-black text-ink-2 shadow-2xs">
        它的地图 · 示意
      </span>
    </div>
  );
}

export function VisitConceptPage() {
  const [picked, setPicked] = useState<string | null>(null);
  return (
    <div className="scroll-area flex-1">
      <PageHeader title="选一只本地狗" onBack={back} right={<Badge text="远期概念" />} />
      <div className="flex flex-col gap-3.5 px-4 pb-4">
        <div className="px-1">
          <h2 className="text-[24px] font-black leading-tight text-ink">跟一只本地狗，<br />认识这座城市</h2>
          <p className="mt-1.5 text-[13px] font-bold text-ink-2">先看看它的性格和走过的点亮地图（全部为示例）。</p>
        </div>

        {DOGS.map((d) => (
          <article key={d.name} className="overflow-hidden rounded-[24px] border border-white bg-white/95 p-4 shadow-[0_10px_26px_rgb(75_46_31/0.09)]">
            <div className="flex items-center gap-3">
              <img src={d.photo} alt={`${d.kind}概念图`} className="size-16 shrink-0 rounded-full object-cover ring-2 ring-[#F4F0FC]" />
              <div className="min-w-0 flex-1">
                <p className="text-[19px] font-black text-ink">
                  {d.name} <span className="text-[12px] font-extrabold text-ink-3">{d.kind}</span>
                </p>
                <p className="mt-0.5 text-[12px] font-bold text-ink-3">{d.pace}</p>
              </div>
            </div>

            <div className="mt-2.5 flex flex-wrap gap-1.5">
              {d.chips.map((c) => (
                <span key={c} className="rounded-full bg-[#EDF2E3] px-2.5 py-0.5 text-[11px] font-extrabold text-[#4E6138]">
                  {c}
                </span>
              ))}
            </div>

            <MiniRoutePreview path={d.path} />

            <button
              type="button"
              aria-expanded={picked === d.name}
              className="mt-3 flex min-h-11 w-full items-center justify-center gap-1.5 rounded-full bg-[#D2DCFA] text-[14px] font-black text-ink transition-transform active:scale-[0.98]"
              onClick={() => setPicked(picked === d.name ? null : d.name)}
            >
              <Icon name="map" size={16} /> 看它地图 · 概念
            </button>

            {picked === d.name && (
              <p className="mt-2.5 rounded-2xl bg-[#FAF8F2] px-3.5 py-2.5 text-[13px] font-bold leading-relaxed text-ink-2">
                以后这里会展示「{d.name}」走熟的 {d.lit} 条公开绿道与纪念轨迹。主人陪同、怎么约均未上线，比赛版不做预约、付款或交接。
              </p>
            )}
          </article>
        ))}

        <p className="px-2 text-[12px] font-bold leading-relaxed text-ink-3">
          不展示主人住址和实时位置。付费共创为远期想法，本次不提供预约、付款或交接。
        </p>
      </div>
      <Disclaimer />
    </div>
  );
}

export function MerchantConceptPage() {
  const [preview, setPreview] = useState(false);
  return (
    <div className="scroll-area flex-1">
      <PageHeader title="遛遛 · 示例小店" onBack={back} right={<Badge text="商家概念" />} />
      <div className="flex flex-col gap-3.5 px-4 pb-4">
        <div className="px-1">
          <h2 className="text-[24px] font-black leading-tight text-ink">设置一个路过福利</h2>
          <p className="mt-1 text-[13px] font-bold text-ink-2">商家设置概念 · 不会保存、不发布、不核销。</p>
        </div>

        <img src={samoyed} alt="宠物友好小店门口的概念图" className="h-36 w-full rounded-[24px] object-cover shadow-sm" />

        <section className="rounded-[26px] border border-white bg-white/95 p-4 shadow-[0_12px_30px_rgb(75_46_31/0.09)]" aria-label="示例任务设置">
          <div className="flex flex-col gap-3">
            <div>
              <p className="mb-1 text-[12px] font-extrabold text-ink-3">任务模板</p>
              <div className="flex items-center justify-between rounded-[14px] border border-ink/[0.08] bg-[#F7F6F0] px-3.5 py-2.5 text-[14px] font-black text-ink">
                <span>累计路过任务</span>
                <span className="text-ink-3">⌄</span>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <p className="mb-1 text-[12px] font-extrabold text-ink-3">路过次数</p>
                <div className="rounded-[14px] border border-ink/[0.08] bg-[#F7F6F0] px-3.5 py-2.5 text-[14px] font-black text-ink">3 次</div>
              </div>
              <div>
                <p className="mb-1 text-[12px] font-extrabold text-ink-3">礼品数量</p>
                <div className="rounded-[14px] border border-ink/[0.08] bg-[#F7F6F0] px-3.5 py-2.5 text-[14px] font-black text-ink">20 份</div>
              </div>
            </div>

            <div>
              <p className="mb-1 text-[12px] font-extrabold text-ink-3">券或赠品</p>
              <div className="rounded-[14px] border border-ink/[0.08] bg-[#F7F6F0] px-3.5 py-2.5 text-[14px] font-black text-ink">到店洗澡体验券 · 示例</div>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <p className="mb-1 text-[12px] font-extrabold text-ink-3">有效期</p>
                <div className="rounded-[14px] border border-ink/[0.08] bg-[#F7F6F0] px-3 py-2.5 text-[13px] font-black text-ink">领取后 7 天</div>
              </div>
              <div>
                <p className="mb-1 text-[12px] font-extrabold text-ink-3">地图展示标签</p>
                <div className="rounded-[14px] border border-ink/[0.08] bg-[#F7F6F0] px-3 py-2.5 text-[13px] font-black text-ink">广告 · 示例任务</div>
              </div>
            </div>

            <p className="rounded-[14px] bg-[#F9EDC4] px-3.5 py-2.5 text-[12px] font-bold leading-relaxed text-ink">
              奖励由商家提供，数量由商家设定。安全提醒和犬伤门诊不能购买；任务不得引向危险路线。
            </p>

            <button type="button" className="btn-primary w-full" aria-expanded={preview} onClick={() => setPreview(!preview)}>
              预览示例任务
            </button>

            {preview && (
              <div className="rounded-[18px] border-2 border-dashed border-[#7B5CE0]/35 bg-[#F4F0FC] px-4 py-3" role="status">
                <p className="text-[14px] font-black text-[#5E48B2]">🗺️ 地图上会出现：福利点 · 广告 · 示例任务</p>
                <p className="mt-1 text-[12px] font-bold leading-relaxed text-ink-2">
                  宠物主人可随时关掉福利点；累计路过 3 次后显示「可领取」。商家只看汇总核销次数，不获取用户身份或具体路线。
                </p>
              </div>
            )}
          </div>
        </section>
      </div>
      <Disclaimer />
    </div>
  );
}
