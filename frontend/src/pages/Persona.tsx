import { PageHeader } from '../components/bits';
import { navigate } from '../lib/router';
import { useApp } from '../lib/state';
import { PersonaCard } from './PersonaCard';

export function PersonaPage() {
  const { profile } = useApp();
  if (!profile) return null;
  return (
    <div className="scroll-area flex flex-1 flex-col">
      <PageHeader title="小号性格卡" />
      <div className="px-5 pb-8">
        <PersonaCard name={profile.name} mbti={profile.mbti_type} socialBattery={profile.social_battery} avoidTags={profile.avoid_tags} voice={profile.voice} />
        <button type="button" className="btn-primary mt-6 w-full" onClick={() => navigate({ name: 'today' })}>
          问问{profile.name}：今天怎么遛
        </button>
      </div>
    </div>
  );
}
