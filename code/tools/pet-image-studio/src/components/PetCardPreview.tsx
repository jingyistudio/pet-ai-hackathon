import React, { useState, useRef } from 'react';
import { PetProfile, CardTheme } from '../types';
import { ShieldCheck, Heart, Sparkles, Phone, User, Award, Quote, Download, CheckCircle, HelpCircle } from 'lucide-react';

interface PetCardPreviewProps {
  profile: PetProfile;
  avatarUrl: string;
  theme: CardTheme;
  isGenerating: boolean;
}

export default function PetCardPreview({ profile, avatarUrl, theme, isGenerating }: PetCardPreviewProps) {
  const [rotate, setRotate] = useState({ x: 0, y: 0 });
  const [isHovered, setIsHovered] = useState(false);
  const [copiedStatus, setCopiedStatus] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);

  // Mouse move 3D tilt effect
  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!cardRef.current) return;
    const card = cardRef.current;
    const box = card.getBoundingClientRect();
    const x = e.clientX - box.left - box.width / 2;
    const y = e.clientY - box.top - box.height / 2;

    // Normalize and scale to max 10 degrees tilt
    const tiltX = (y / (box.height / 2)) * -8;
    const tiltY = (x / (box.width / 2)) * 8;

    setRotate({ x: tiltX, y: tiltY });
  };

  const handleMouseLeave = () => {
    setIsHovered(false);
    setRotate({ x: 0, y: 0 });
  };

  // Safe Chinese gender representation
  const getGenderText = (g: PetProfile['gender']) => {
    if (g === 'male') return '男生 ♂';
    if (g === 'female') return '女生 ♀';
    return '未知';
  };

  // Dynamic template styling based on theme
  const getThemeBgStyle = () => {
    switch (theme.id) {
      case 'warm-biscuit':
        return 'bg-gradient-to-br from-[#FDFBF7] to-[#F5EFE4] text-amber-950 border border-amber-200/50';
      case 'cool-lavender':
        return 'bg-gradient-to-br from-[#FAF8FF] to-[#EFF0FF] text-indigo-950 border border-indigo-200/50';
      case 'bento-sage':
        return 'bg-gradient-to-br from-[#F7FCF7] to-[#ECF5EC] text-emerald-950 border border-emerald-200/50';
      case 'peach-sorbet':
        return 'bg-gradient-to-br from-[#FFF5F5] to-[#FFEBEB] text-rose-950 border border-rose-200/50';
      default:
        return 'bg-gradient-to-br from-slate-50 to-slate-150 text-slate-900 border border-slate-200';
    }
  };

  const getThemeAccentClass = () => {
    switch (theme.id) {
      case 'warm-biscuit':
        return 'bg-amber-100 text-amber-850';
      case 'cool-lavender':
        return 'bg-indigo-100 text-indigo-850';
      case 'bento-sage':
        return 'bg-emerald-100 text-emerald-850';
      case 'peach-sorbet':
        return 'bg-rose-100 text-rose-850';
      default:
        return 'bg-indigo-100 text-indigo-800';
    }
  };

  const exportToPNG = () => {
    // Canvas download fallback or neat alert
    setCopiedStatus(true);
    setTimeout(() => setCopiedStatus(false), 2000);

    // Dynamic PNG generator inside canvas for genuine functional experience!
    const canvas = document.createElement('canvas');
    canvas.width = 600;
    canvas.height = 900;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // Draw background with nice soft gradient
    const gradient = ctx.createLinearGradient(0, 0, 0, 900);
    if (theme.id === 'warm-biscuit') {
      gradient.addColorStop(0, '#FDFBF7'); gradient.addColorStop(1, '#F5EFE4');
    } else if (theme.id === 'cool-lavender') {
      gradient.addColorStop(0, '#FAF8FF'); gradient.addColorStop(1, '#EFF0FF');
    } else if (theme.id === 'bento-sage') {
      gradient.addColorStop(0, '#F7FCF7'); gradient.addColorStop(1, '#ECF5EC');
    } else {
      gradient.addColorStop(0, '#FFF5F5'); gradient.addColorStop(1, '#FFEBEB');
    }
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 600, 900);

    // Decorative frame border
    ctx.strokeStyle = theme.primaryColor;
    ctx.lineWidth = 12;
    ctx.strokeRect(15, 15, 570, 870);

    // Header banner text
    ctx.fillStyle = theme.primaryColor;
    ctx.textAlign = 'center';
    ctx.font = 'bold 30px "Outfit", sans-serif';
    ctx.fillText('MOODMOLD 宠物专属社交名片', 300, 70);

    // Draw lines
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(40, 95);
    ctx.lineTo(560, 95);
    ctx.stroke();

    // Create a new image to draw the avatar URL
    const img = new Image();
    img.crossOrigin = 'anonymous'; 
    img.onload = () => {
      // Draw centered smooth scaled Avatar with double border
      ctx.save();
      const radius = 170;
      const cx = 300;
      const cy = 300;
      
      // Shadow for avatar
      ctx.shadowColor = 'rgba(0, 0, 0, 0.08)';
      ctx.shadowBlur = 10;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 4;

      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.closePath();
      ctx.clip();
      ctx.drawImage(img, cx - radius, cy - radius, radius * 2, radius * 2);
      ctx.restore();

      // Draw Avatar Frame
      ctx.strokeStyle = theme.primaryColor;
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(cx, cy, radius + 2, 0, Math.PI * 2);
      ctx.stroke();

      // Content text styling
      ctx.shadowBlur = 0;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 0;
      
      ctx.fillStyle = '#0f172a';
      ctx.font = 'bold 38px "Inter", sans-serif';
      ctx.fillText(profile.name || '可爱宠宝', 300, 520);

      // Breed and Gender tag
      const description = `${profile.breed || '中华田园犬'}  •  ${getGenderText(profile.gender)}  •  ${profile.age || '1岁'}`;
      ctx.font = 'medium 20px "Inter", sans-serif';
      ctx.fillStyle = '#475569';
      ctx.fillText(description, 300, 560);

      // Draw Divider
      ctx.strokeStyle = '#e2e8f0';
      ctx.beginPath();
      ctx.moveTo(100, 590);
      ctx.lineTo(500, 590);
      ctx.stroke();

      // Details block (Special markings / Tags)
      ctx.textAlign = 'left';
      ctx.fillStyle = '#1e293b';
      ctx.font = 'bold 20px "Inter", sans-serif';
      ctx.fillText('🐾 专属特征:', 60, 635);
      
      ctx.fillStyle = '#334155';
      ctx.font = 'normal 18px "Inter", sans-serif';
      // Word wrap for special marks
      const marks = profile.specialMarks || '健康纯润，五官标致，具有极度治愈能力。无衣服，无项圈，保持自然本真之美。';
      wrapText(ctx, marks, 180, 635, 360, 24);

      // Details tags row
      ctx.fillStyle = '#1e293b';
      ctx.font = 'bold 20px "Inter", sans-serif';
      ctx.fillText('🏷️ 个性标签:', 60, 715);

      ctx.fillStyle = '#334155';
      ctx.font = 'normal 18px "Inter", sans-serif';
      ctx.fillText(profile.personality.join('  •  ') || '治愈  温顺  元气', 180, 715);

      // Owner details
      ctx.fillStyle = '#1e293b';
      ctx.font = 'bold 20px "Inter", sans-serif';
      ctx.fillText('👤 粑粑麻麻:', 60, 770);

      ctx.fillStyle = '#334155';
      ctx.font = 'normal 18px "Inter", sans-serif';
      ctx.fillText(`${profile.ownerName || 'Moodmold 首席粉丝'}  (📞 ${profile.contact || '暂无联络方式'})`, 180, 770);

      // Quote block
      ctx.textAlign = 'center';
      ctx.fillStyle = theme.primaryColor;
      ctx.font = 'italic 18px "Inter", sans-serif';
      const note = `“ ${profile.ownerNote || '我是快乐的小可爱，世界因我而闪亮。'} ”`;
      ctx.fillText(note, 300, 830);

      // Secondary watermark URL
      ctx.fillStyle = '#94a3b8';
      ctx.font = 'normal 12px "JetBrains Mono", monospace';
      ctx.fillText('MOODMOLD 3D PET PASSPORT  •  MADE WITH GEMINI AI', 300, 875);

      // Create download link
      const dataUrl = canvas.toDataURL('image/png');
      const link = document.createElement('a');
      link.download = `Moodmold_PetCard_${profile.name || 'pet'}.png`;
      link.href = dataUrl;
      link.click();
    };

    img.src = avatarUrl;
  };

  // Helper function to wrap text inside canvas
  function wrapText(context: CanvasRenderingContext2D, text: string, x: number, y: number, maxWidth: number, lineHeight: number) {
    let words = text.split('');
    let line = '';
    
    for (let n = 0; n < words.length; n++) {
      let testLine = line + words[n];
      let metrics = context.measureText(testLine);
      let testWidth = metrics.width;
      if (testWidth > maxWidth && n > 0) {
        context.fillText(line, x, y);
        line = words[n];
        y += lineHeight;
      } else {
        line = testLine;
      }
    }
    context.fillText(line, x, y);
  }

  return (
    <div className="flex flex-col items-center">
      {/* 3D Perspective Wrapper */}
      <div 
        id="card-3d-perspective"
        className="w-full max-w-[360px] aspect-[1/1.5] cursor-pointer touch-none select-none"
        style={{ perspective: '1200px' }}
        onMouseMove={handleMouseMove}
        onMouseEnter={() => setIsHovered(true)}
        onMouseLeave={handleMouseLeave}
      >
        <div
          ref={cardRef}
          id="pet-card-body"
          className={`w-full h-full rounded-3xl p-6 flex flex-col justify-between shadow-2xl relative overflow-hidden transition-all duration-300 ${getThemeBgStyle()}`}
          style={{
            transform: isHovered 
              ? `rotateX(${rotate.x}deg) rotateY(${rotate.y}deg) scale(1.03)` 
              : 'rotateX(0deg) rotateY(0deg) scale(1)',
            transformStyle: 'preserve-3d',
            transition: isHovered ? 'none' : 'transform 0.5s ease-out',
            boxShadow: isHovered 
              ? `0 25px 50px -12px ${theme.primaryColor}22, 0 12px 24px -4px rgba(0,0,0,0.1)` 
              : '0 20px 25px -5px rgba(0,0,0,0.15)'
          }}
        >
          {/* Card Top Decorative Grid */}
          <div className="absolute inset-0 bg-grid-slate-900/[0.03] pointer-events-none" />
          
          {/* Floating Neon Accent circles */}
          <div 
            className="absolute rounded-full filter blur-[60px] opacity-20 -top-12 -right-12 w-48 h-48 pointer-events-none"
            style={{ backgroundColor: theme.primaryColor }}
          />

          {/* Core Header */}
          <div className="flex items-center justify-between border-b border-black/5 pb-3.5" style={{ transform: 'translateZ(20px)' }}>
            <span className="text-[10px] font-mono tracking-widest font-semibold uppercase opacity-60 flex items-center gap-1.5">
              <Award className="w-3.5 h-3.5" style={{ color: theme.primaryColor }} />
              <span>Moodmold Passport</span>
            </span>
            <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold tracking-wider flex items-center gap-1" style={{ backgroundColor: `${theme.primaryColor}15`, color: theme.primaryColor }}>
              <ShieldCheck className="w-3 h-3" />
              <span>100% 纯净美</span>
            </span>
          </div>

          {/* Main Visual Frame */}
          <div id="avatar-frame-container" className="my-4 flex justify-center relative group" style={{ transform: 'translateZ(30px)' }}>
            <div 
              className="relative aspect-square w-52 h-52 rounded-2xl overflow-hidden shadow-md flex items-center justify-center bg-black/5 transition-all duration-300"
              style={{
                outline: `2.5px solid ${theme.primaryColor}50`,
                outlineOffset: '4px'
              }}
            >
              {isGenerating ? (
                <div className="absolute inset-0 bg-slate-950/80 backdrop-blur-md flex flex-col items-center justify-center p-4 text-center">
                  <div className="relative flex items-center justify-center w-12 h-12 mb-3">
                    <div className="absolute inset-0 rounded-full border-4 border-slate-700 border-t-indigo-500 animate-spin" />
                    <Heart className="w-5 h-5 text-indigo-400 absolute animate-pulse" />
                  </div>
                  <p className="text-xs text-slate-300 font-medium">3D 雕琢中...</p>
                  <p className="text-[10px] text-slate-500 mt-1">大约需要 10-15 秒</p>
                </div>
              ) : avatarUrl ? (
                <img 
                  src={avatarUrl} 
                  alt={profile.name || "Moodmold Pet"} 
                  className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105"
                  referrerPolicy="no-referrer"
                />
              ) : (
                <div className="flex flex-col items-center text-slate-400 p-6 text-center">
                  <HelpCircle className="w-10 h-10 text-slate-400 animate-bounce mb-3" />
                  <p className="text-xs font-semibold">待生成 3D 卡通</p>
                  <p className="text-[10px] mt-1 opacity-80">点击左侧配置并点击“一键生成”</p>
                </div>
              )}
            </div>
            
            {/* Visual shine */}
            <div className="absolute inset-0 rounded-2xl bg-gradient-to-tr from-white/0 via-white/8 to-white/0 pointer-events-none group-hover:left-full transition-all duration-1000" />
          </div>

          {/* Card Info Center */}
          <div className="text-center" style={{ transform: 'translateZ(25px)' }}>
            <h2 className="text-xl font-bold font-display tracking-tight flex items-center justify-center gap-1.5">
              <span>{profile.name || "萌萌宝贝"}</span>
              <Sparkles className="w-4 h-4" style={{ color: theme.primaryColor }} />
            </h2>
            
            <p className="text-xs opacity-75 mt-1 font-medium flex items-center justify-center gap-1">
              <span>{profile.breed || "未知品种"}</span>
              <span>•</span>
              <span>{getGenderText(profile.gender)}</span>
              <span>•</span>
              <span>{profile.age || "未知年龄"}</span>
            </p>
          </div>

          {/* Physical traits & details */}
          <div 
            className="space-y-2 text-xs bg-black/[0.02]/ rounded-xl p-3.5 border border-black/[0.04] mt-2.5 text-left"
            style={{ 
              transform: 'translateZ(15px)',
              backgroundColor: 'rgba(0,0,0,0.02)'
            }}
          >
            <div className="flex items-start gap-1.5">
              <span className="font-semibold opacity-85 select-none shrink-0">🐾 特殊特征:</span>
              <span className="opacity-95 text-slate-700 font-normal leading-relaxed">
                {profile.specialMarks || "无添加衣服与多余项圈配饰，还原独一无二的毛皮斑纹与五官。"}
              </span>
            </div>

            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="font-semibold opacity-85 select-none shrink-0">🏷️ 个性特征:</span>
              <div className="flex gap-1 flex-wrap">
                {profile.personality.length > 0 ? (
                  profile.personality.map((tag, i) => (
                    <span 
                      key={i} 
                      className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${getThemeAccentClass()}`}
                    >
                      {tag}
                    </span>
                  ))
                ) : (
                  <span className="text-[10px] opacity-50 italic">未定制标签</span>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2 border-t border-black/[0.04] pt-2 mt-1">
              <div className="flex items-center gap-1 text-[10px] text-slate-500 flex-1">
                <User className="w-3 h-3 stroke-[2.5]" />
                <span className="truncate">{profile.ownerName || "Moodmold 主人"}</span>
              </div>
              <div className="flex items-center gap-1 text-[10px] text-slate-500">
                <Phone className="w-3 h-3 stroke-[2.5]" />
                <span>{profile.contact || "130-****-****"}</span>
              </div>
            </div>
          </div>

          {/* Foot Note Footer */}
          <div className="mt-4 text-center border-t border-black/5 pt-3" style={{ transform: 'translateZ(10px)' }}>
            <p className="text-[10px] italic font-medium leading-relaxed opacity-85 flex items-center justify-center gap-1">
              <Quote className="w-3 h-3 opacity-60 inline shrink-0" style={{ color: theme.primaryColor }} />
              <span className="truncate max-w-[280px]">{profile.ownerNote || "“只要铲屎官开心，喵汪一切都值得！”"}</span>
            </p>
          </div>
        </div>
      </div>

      {/* Controller Buttons below Card */}
      <div className="mt-6 flex flex-col sm:flex-row items-center gap-3 w-full max-w-[360px]">
        <button
          id="export-png-card-btn"
          onClick={exportToPNG}
          disabled={!avatarUrl || isGenerating}
          className="w-full py-3 px-5 bg-gradient-to-r from-indigo-500 to-purple-600 hover:from-indigo-600 hover:to-purple-700 disabled:opacity-50 text-white font-medium rounded-2xl flex items-center justify-center gap-2 shadow-lg hover:shadow-indigo-500/10 active:scale-98 transition-all duration-200"
        >
          <Download className="w-4.5 h-4.5" />
          <span>下载名片海报 (PNG)</span>
        </button>

        {copiedStatus && (
          <div id="capture-status-toast" className="absolute top-4 left-1/2 -translate-x-1/2 z-[100] px-4 py-2.5 bg-emerald-500 text-white rounded-xl text-xs font-semibold shadow-lg flex items-center gap-1.5 animate-bounce">
            <CheckCircle className="w-4 h-4" />
            <span>制作高清 PNG 文件并触发浏览器下载</span>
          </div>
        )}
      </div>
    </div>
  );
}
