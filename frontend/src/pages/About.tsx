/** 数据来源与位置保护说明：给评委看「建议是靠哪几份公开数据算的」「位置怎么保护」。 */
import type { ReactNode } from 'react';
import { Badge, Disclaimer, PageHeader, SourceList } from '../components/bits';
import { PublicRecords } from '../components/PublicRecords';
import { navigate } from '../lib/router';
import { IS_PUBLIC } from '../lib/services';
import type { Source } from '../lib/types';

/** 出处名称和链接与 mock/ 里的一致（来自 docs/15、17、20、23、25）。 */
const DATA_SOURCES: Source[] = [
  { type: 'regulation', name: '《杭州市限制养犬规定》第十一条', provider: '杭州市人大公报（国家法律法规数据库）', url: 'https://wb.flk.npc.gov.cn/dfxfg/PDF/cdc84fa6dca24ee2871db0dd2670f9a4.pdf#page=2' },
  { type: 'public_data', name: '遗址公园游客出入园信息', provider: '杭州良渚遗址管理区管委会', date: '2023', url: 'https://hzdata.coze.site/api/tables/auEzu%2F20210423180953886215' },
  { type: 'web', name: '杭州市犬伤门诊汇总（余杭区）', provider: '杭州本地宝，作者栏杭州疾控', date: '2026-03-09', url: 'http://m.hz.bendibao.com/news/151708.shtm' },
  { type: 'amap', name: '高德天气·余杭区实况', provider: '高德开放平台', url: 'https://lbs.amap.com/api/webservice/guide/api/weatherinfo' },
  { type: 'regulation', name: '良渚博物院官网提示：遗址公园禁止携带宠物', provider: '良渚博物院', url: 'https://www.lzmuseum.cn/LiangBoXinWen/2026275098279.html' },
];

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="card px-5 py-4">
      <h2 className="text-[18px] font-black">{title}</h2>
      <div className="mt-2 text-[15px] leading-relaxed">{children}</div>
    </section>
  );
}

export function AboutPage() {
  return (
    <div className="scroll-area flex-1">
      <PageHeader title="遛遛 · 数据和位置" onBack={() => (history.length > 1 ? history.back() : navigate({ name: 'today' }))} />
      <div className="flex flex-col gap-4 px-4">
        {IS_PUBLIC ? <Section title="静态示例的资料出处">
          <p className="mb-2 text-ink-2">此版本只读随包示例。历史统计保留资料所属年份。</p>
          <SourceList sources={DATA_SOURCES} />
        </Section> : <PublicRecords />}
        <Section title="哪些是模拟">
          <p className="flex flex-wrap items-center gap-1.5">
            标 <Badge text="模拟" /> 的是写死的演示内容：同路缘分、偶遇、气味留言、演示用的历史遛狗记录。
          </p>
          <p className="mt-1.5 flex flex-wrap items-center gap-1.5">
            标 <Badge text="示例" /> 的来自演示材料。本机版业务接口失败时会显示错误。
          </p>
          <p className="mt-1.5 text-ink-2">社交电量和想避开是 3 道场景题的估算值，不是生理数据或行为诊断。</p>
        </Section>
        <a href={`${import.meta.env.BASE_URL}liuliu/index.html`} className="btn-ghost min-h-12">历史游客交互样稿</a>
        <Section title="位置怎么保护">
          <ul className="list-disc pl-5 text-ink-2">
            <li>这个版本不申请定位，模拟遛狗不用真实位置。</li>
            <li>「同路提醒」默认关闭，单独同意才开；只到小区或路段一级，好友才可见，延后显示，24 小时删除。</li>
            <li>分享路线卡只署宠物小号，起终点各裁约 200 米，不显示小区名。</li>
            <li>演示区域只写「良渚街道某住宅小区」。</li>
          </ul>
        </Section>
        <Section title="数据存在哪">
          <p className="text-ink-2">
            档案和遛狗记录只存在这台电脑的浏览器里。{IS_PUBLIC ? '公开版不发送任何信息。' : '问小号时会随请求发给本机后端生成回答，后端不保存。'}
          </p>
          <p className="mt-1.5 text-ink-2">性格测验的 7 道题沿用团队此前做的宠物档案小程序；3 道遛狗场景题、路线、事件卡和 Agent 是这次新做的。</p>
        </Section>
      </div>
      <Disclaimer />
    </div>
  );
}
