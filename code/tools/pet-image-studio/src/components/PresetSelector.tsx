import React, { useState, useEffect } from 'react';
import { Sparkles, ArrowRight, Check } from 'lucide-react';

interface PresetSelectorProps {
  onSelectPreset: (presetId: string, details: any) => void;
  activePresetId: string | null;
}

export default function PresetSelector({ onSelectPreset, activePresetId }: PresetSelectorProps) {
  const [examples, setExamples] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [avatars, setAvatars] = useState<Record<string, string>>({});

  useEffect(() => {
    async function loadPresets() {
      try {
        const res = await fetch('/api/examples');
        const data = await res.json();
        if (data.status === 'ok') {
          setExamples(data.examples);
          
          // Request base64 avatars for small preview circles
          const avatarData: Record<string, string> = {};
          for (const ex of data.examples) {
            try {
              const resImg = await fetch(`/api/avatar-preset/${ex.imageKey}`);
              const dataImg = await resImg.json();
              if (dataImg.base64) {
                avatarData[ex.id] = dataImg.base64;
              }
            } catch (err) {
              console.error("Failed to load preset avatar:", ex.id, err);
            }
          }
          setAvatars(avatarData);
        }
      } catch (err) {
        console.error("Failed to fetch presets list:", err);
      } finally {
        setLoading(false);
      }
    }
    loadPresets();
  }, []);

  if (loading) {
    return (
      <div className="flex gap-2 justify-center py-6">
        {[1, 2, 3, 4].map((i) => (
          <div key={i} className="w-16 h-16 rounded-full bg-slate-100 animate-pulse" />
        ))}
      </div>
    );
  }

  return (
    <div id="preset-selector-panel" className="bg-white rounded-2xl p-5 border border-slate-200/95 shadow-sm">
      <div className="flex items-center justify-between mb-4">
        <h4 className="text-xs font-bold text-slate-500 tracking-wider uppercase flex items-center gap-1.5 select-none">
          <Sparkles className="w-3.5 h-3.5 text-indigo-500 animate-pulse" />
          <span>免上传 • 一键试玩 3D 卡通模版</span>
        </h4>
        <span className="text-[10px] text-indigo-600 font-bold px-2 py-0.5 rounded-full bg-indigo-50 border border-indigo-100">
          极速秒出
        </span>
      </div>

      <div className="grid grid-cols-2 xs:grid-cols-4 gap-3">
        {examples.map((item) => {
          const isActive = activePresetId === item.id;
          const avatarImg = avatars[item.id] || 'https://picsum.photos/seed/' + item.id + '/128/128';

          return (
            <button
              key={item.id}
              id={`preset-btn-${item.id}`}
              onClick={() => onSelectPreset(item.id, { ...item, base64: avatarImg })}
              className={`group relative flex flex-col items-center p-3 rounded-2xl border transition-all duration-300 ${
                isActive
                  ? 'bg-indigo-50/55 border-indigo-500/80 shadow-sm shadow-indigo-100'
                  : 'bg-slate-50 border-slate-200/60 hover:border-slate-300 hover:bg-slate-100/60'
              }`}
            >
              {/* Pet circular avatar preview */}
              <div className="relative w-14 h-14 rounded-full overflow-hidden mb-2 shadow bg-slate-100 border border-slate-250/60">
                <img
                  src={avatarImg}
                  alt={item.name}
                  className="w-full h-full object-cover group-hover:scale-108 transition-transform duration-300"
                  referrerPolicy="no-referrer"
                />
                {isActive && (
                  <div className="absolute inset-0 bg-indigo-500/20 flex items-center justify-center">
                    <Check className="w-5 h-5 text-indigo-600 stroke-[3]" />
                  </div>
                )}
              </div>

              {/* Pet Details */}
              <div className="text-center w-full">
                <p className="text-xs font-bold text-slate-800 tracking-tight truncate">{item.name.split(' ')[0]}</p>
                <p className="text-[10px] text-slate-500 font-medium truncate mt-0.5">{item.breed}</p>
              </div>

              {/* Active marker line */}
              <div
                className={`absolute bottom-0 left-1/3 right-1/3 h-[2px] rounded-t transition-all ${
                  isActive ? 'bg-indigo-500' : 'bg-transparent'
                }`}
              />
            </button>
          );
        })}
      </div>
    </div>
  );
}
