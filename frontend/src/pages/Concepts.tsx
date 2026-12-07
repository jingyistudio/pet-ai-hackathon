/**
 * 两张远期概念（六屏第 05、06 屏）：只展示想法，不能下单、付款、接狗，也没有商家后台和核销。
 * 照片是 AI 生成的概念图，不是真实犬只或门店。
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
  { name: '奶盖', photo: poodle, kind: '泰迪', mood: '慢热观察家', pace: '慢走，爱在河边闻草', lit: 3, area: '良渚街道' },
  { name: '可乐', photo: collie, kind: '边牧', mood: '好奇的玩伴', pace: '步子快，喜欢宽绿道', lit: 5, area: '良渚街道' },
  { name: '豆包', photo: corgi, kind: '柯基', mood: '夜遛小队长', pace: '晚上精神好，路线短', lit: 2, area: '良渚街道' },
] as const;

function ConceptNote({ children }: { children: string }) {
  return (
    <p className="flex items-start gap-2 rounded-2xl bg-[#F3E3A6] px-4 py-3 text-[13px] font-bold leading-relaxed">
      <Icon name="info" size={18} className="mt-0.5 shrink-0" />
      {children}
    </p>
  );
}

export function VisitConceptPage() {
  const [picked, setPicked] = useState<string | null>(null);
  return (
    <div className="scroll-area flex-1">
      <PageHeader title="选一只本地狗" onBack={back} right={<Badge text="远期概念" />} />
      <div className="flex flex-col gap-3 px-4 pb-4">
        <p className="px-1 text-[15px] font-bold text-ink-2">到一个陌生城市，跟一只本地狗走它熟悉的路，认识这片街区。</p>
        <ConceptNote>远期概念：只展示候选卡和它的地图，不能预约、付款或接狗；照片是概念图，地点只写到街道。</ConceptNote>
        {DOGS.map((d) => (
          <article key={d.name} className="local-pet-card card overflow-hidden">
            <div className="flex gap-3 p-3">
              <img src={d.photo} alt={`${d.kind}概念图`} className="h-28 w-24 shrink-0 rounded-2xl object-cover" />
              <div className="min-w-0 flex-1">
                <p className="text-[19px] font-black">{d.name} <span className="text-[13px] font-extrabold text-ink-3">{d.kind}</span></p>
                <p className="text-[14px] font-extrabold text-olive-deep">{d.mood}</p>
                <p className="text-[13px] font-bold text-ink-2">{d.pace}</p>
                <p className="mt-1 text-[12px] font-bold text-ink-3">{d.area} · 已点亮 {d.lit} 条路（示例）</p>
              </div>
            </div>
            <button type="button" aria-expanded={picked === d.name} className="btn-ghost w-full rounded-none border-t border-ink/10 bg-cream-2" onClick={() => setPicked(picked === d.name ? null : d.name)}>
              <Icon name="map" size={18} /> 看它的地图
            </button>
            {picked === d.name && (
              <p className="bg-cream-2 px-4 pb-4 text-[14px] font-bold text-ink-2">
                以后这里会显示{d.name}走熟的那几条路和它的纪念轨迹。主人陪同、怎么约，都还没定，比赛版不做。
              </p>
            )}
          </article>
        ))}
      </div>
      <Disclaimer />
    </div>
  );
}

export function MerchantConceptPage() {
  const [preview, setPreview] = useState(false);
  return (
    <div className="scroll-area flex-1">
      <PageHeader title="商家：设置路过福利" onBack={back} right={<Badge text="示例" />} />
      <div className="flex flex-col gap-3 px-4 pb-4">
        <img src={samoyed} alt="宠物友好小店门口的概念图" className="h-44 w-full rounded-[24px] object-cover" />
        <ConceptNote>示例与广告概念：没有商家后台、真实领取和核销；安全提示和路线不能购买，福利点不会把路线引向危险路段。</ConceptNote>
        <section className="merchant-ticket card px-5 py-4" aria-label="示例任务">
          <p className="flex items-center gap-2 text-[17px] font-black">示例宠物店 <Badge text="广告" /> <Badge text="示例" /></p>
          <dl className="mt-3 grid grid-cols-2 gap-2 text-[14px]">
            {[
              ['任务', '遛狗路过门口 2 次'],
              ['福利', '一杯狗狗饮水＋拾便袋'],
              ['数量', '每天 20 份'],
              ['有效期', '7 天'],
            ].map(([k, v]) => (
              <div key={k} className="rounded-2xl bg-cream-2 px-3 py-2">
                <dt className="text-[12px] font-extrabold text-ink-3">{k}</dt>
                <dd className="font-black">{v}</dd>
              </div>
            ))}
          </dl>
          <p className="mt-3 text-[13px] font-bold text-ink-3">核销示意：店员看一眼完成记录，点一下「已领取」。商家只看到汇总次数，看不到路线和住址。</p>
          <button type="button" className="btn-primary mt-3 w-full" aria-expanded={preview} onClick={() => setPreview(!preview)}>
            预览示例任务
          </button>
          {preview && (
            <div className="mt-3 rounded-2xl border-2 border-dashed border-ink/25 px-4 py-3" role="status">
              <p className="text-[15px] font-black">地图上会出现：福利点 · 示例 · 广告</p>
              <p className="text-[13px] font-bold text-ink-2">主人可以关掉福利点；路过 2 次后显示「可领取」，只是预览，不会真的发券。</p>
            </div>
          )}
        </section>
      </div>
      <Disclaimer />
    </div>
  );
}
