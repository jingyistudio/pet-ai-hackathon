import React, { useState, useRef } from 'react';
import { PetProfile, CardTheme } from '../types';
import { 
  FileImage, Camera, Sparkles, AlertCircle, Info, CheckCircle, 
  Trash2, User, Phone, Plus, X, Heart, Shield 
} from 'lucide-react';
import CameraModal from './CameraModal';

interface GenerationConsoleProps {
  profile: PetProfile;
  setProfile: React.Dispatch<React.SetStateAction<PetProfile>>;
  activeThemeId: string;
  setActiveThemeId: (id: string) => void;
  themes: CardTheme[];
  onGenerate: (photos: { front: string; side: string; closeup: string }) => Promise<void>;
  isGenerating: boolean;
  onClearForm: () => void;
}

export default function GenerationConsole({
  profile,
  setProfile,
  activeThemeId,
  setActiveThemeId,
  themes,
  onGenerate,
  isGenerating,
  onClearForm,
}: GenerationConsoleProps) {
  // Photos states (Base64)
  const [frontPhoto, setFrontPhoto] = useState<string>('');
  const [sidePhoto, setSidePhoto] = useState<string>('');
  const [closeupPhoto, setCloseupPhoto] = useState<string>('');

  // Drag over states
  const [isDragOverFront, setIsDragOverFront] = useState(false);
  const [isDragOverSide, setIsDragOverSide] = useState(false);
  const [isDragOverCloseup, setIsDragOverCloseup] = useState(false);

  // Camera capture state
  const [cameraActive, setCameraActive] = useState<{ active: boolean; slot: 'front' | 'side' | 'closeup' | null }>({
    active: false,
    slot: null,
  });

  // Inputs refs for clicking
  const frontInputRef = useRef<HTMLInputElement>(null);
  const sideInputRef = useRef<HTMLInputElement>(null);
  const closeupInputRef = useRef<HTMLInputElement>(null);

  // Available personality presets
  const PERSONALITY_OPTIONS = ['温顺', '活泼', '贪吃', '傲娇', '粘人', '淘气', '元气', '健谈', '憨厚', '淑女', '高冷', '好奇', '胆小', '乖巧'];

  // Handle value triggers
  const handleInputChange = (field: keyof PetProfile, value: any) => {
    setProfile(prev => ({
      ...prev,
      [field]: value
    }));
  };

  const handleTogglePersonality = (tag: string) => {
    const list = [...profile.personality];
    if (list.includes(tag)) {
      handleInputChange('personality', list.filter(t => t !== tag));
    } else {
      if (list.length >= 3) {
        // limit to max 3 tags for clean visual balance
        return;
      }
      handleInputChange('personality', [...list, tag]);
    }
  };

  // Convert File to Base64 helper
  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>, slot: 'front' | 'side' | 'closeup') => {
    const file = e.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onloadend = () => {
        if (typeof reader.result === 'string') {
          if (slot === 'front') setFrontPhoto(reader.result);
          if (slot === 'side') setSidePhoto(reader.result);
          if (slot === 'closeup') setCloseupPhoto(reader.result);
        }
      };
      reader.readAsDataURL(file);
    }
  };

  // Drag & drop handlers
  const handleDragOver = (e: React.DragEvent, setDragOver: (over: boolean) => void) => {
    e.preventDefault();
    setDragOver(true);
  };

  const handleDragLeave = (e: React.DragEvent, setDragOver: (over: boolean) => void) => {
    e.preventDefault();
    setDragOver(false);
  };

  const handleDrop = (e: React.DragEvent, slot: 'front' | 'side' | 'closeup', setDragOver: (over: boolean) => void) => {
    e.preventDefault();
    setDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onloadend = () => {
        if (typeof reader.result === 'string') {
          if (slot === 'front') setFrontPhoto(reader.result);
          if (slot === 'side') setSidePhoto(reader.result);
          if (slot === 'closeup') setCloseupPhoto(reader.result);
        }
      };
      reader.readAsDataURL(file);
    }
  };

  const deletePhoto = (slot: 'front' | 'side' | 'closeup') => {
    if (slot === 'front') setFrontPhoto('');
    if (slot === 'side') setSidePhoto('');
    if (slot === 'closeup') setCloseupPhoto('');
  };

  // Custom onSubmit handler
  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onGenerate({
      front: frontPhoto,
      side: sidePhoto,
      closeup: closeupPhoto
    });
  };

  const handleLocalClear = () => {
    setFrontPhoto('');
    setSidePhoto('');
    setCloseupPhoto('');
    onClearForm();
  };

  return (
    <div id="generation-console-form" className="bg-white border border-slate-200/95 rounded-2xl p-6 sm:p-8 shadow-sm relative text-slate-800">
      <div className="absolute top-0 right-8 -translate-y-1/2 bg-gradient-to-r from-teal-500 to-indigo-500 text-white text-[10px] font-bold tracking-widest uppercase px-3 py-1 rounded-full shadow-md">
        AI Laboratorie
      </div>

      <form onSubmit={handleSubmit} className="space-y-6">
        {/* Section 1: Upload Reference Photos */}
        <div>
          <div className="flex items-center justify-between mb-3.5">
            <h3 className="text-sm font-bold tracking-wide text-slate-800 uppercase flex items-center gap-2 select-none">
              <span className="w-5 h-5 rounded-full bg-indigo-50 text-indigo-600 font-mono text-xs flex items-center justify-center font-bold">1</span>
              <span>上传宠物参考照</span>
            </h3>
            <span className="text-[10px] text-slate-400 italic">正面照为必填，3D化精确到斑纹骨相</span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
            {/* Slot A: Front Photo */}
            <div 
              id="front-photo-dropzone"
              onDragOver={(e) => handleDragOver(e, setIsDragOverFront)}
              onDragLeave={(e) => handleDragLeave(e, setIsDragOverFront)}
              onDrop={(e) => handleDrop(e, 'front', setIsDragOverFront)}
              className={`relative aspect-square rounded-2xl border-2 border-dashed flex flex-col items-center justify-center p-3 text-center transition-all ${
                frontPhoto 
                  ? 'border-indigo-500 bg-slate-55 animate-pulse' 
                  : isDragOverFront
                    ? 'border-indigo-400 bg-indigo-50'
                    : 'border-slate-200 hover:border-slate-350 bg-slate-50/50'
              }`}
            >
              {frontPhoto ? (
                <div className="w-full h-full relative group">
                  <img 
                    src={frontPhoto} 
                    alt="Front reference" 
                    className="w-full h-full object-cover rounded-xl"
                    referrerPolicy="no-referrer"
                  />
                  <div className="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 flex items-center justify-center rounded-xl transition-opacity">
                    <button 
                      id="del-front-photo-btn"
                      type="button" 
                      onClick={() => deletePhoto('front')}
                      className="p-1.5 bg-red-650 hover:bg-red-700 text-white rounded-full transition-colors flex items-center gap-1 text-xs"
                    >
                      <Trash2 className="w-4 h-4" />
                      <span>移除</span>
                    </button>
                  </div>
                  <span className="absolute bottom-2 left-2 bg-slate-900/80 text-white font-semibold text-[9px] px-1.5 py-0.5 rounded backdrop-blur">
                    正面主视图 (必上传)
                  </span>
                </div>
              ) : (
                <div className="flex flex-col items-center p-2">
                  <FileImage className="w-8 h-8 text-slate-400 group-hover:text-slate-555 mb-2" />
                  <p className="text-xs font-bold text-slate-705">正面照 <span className="text-indigo-500 font-bold">*</span></p>
                  <p className="text-[10px] text-slate-400 mt-1 leading-normal">拖拽或点击上传</p>
                  <div className="mt-3 flex gap-1.5 justify-center">
                    <button
                      id="choose-front-local-btn"
                      type="button"
                      onClick={() => frontInputRef.current?.click()}
                      className="px-2 py-1 bg-white border border-slate-200 hover:bg-slate-50 text-slate-600 text-[10px] rounded-lg font-medium transition-colors"
                    >
                      本地
                    </button>
                    <button
                      id="choose-front-cam-btn"
                      type="button"
                      onClick={() => setCameraActive({ active: true, slot: 'front' })}
                      className="px-2 py-1 bg-white border border-slate-200 hover:bg-indigo-50 hover:text-indigo-650 text-slate-600 text-[10px] rounded-lg font-medium flex items-center gap-0.5 transition-all"
                    >
                      <Camera className="w-3 h-3 text-indigo-500" />
                      <span>拍照</span>
                    </button>
                  </div>
                </div>
              )}
              <input 
                ref={frontInputRef}
                type="file" 
                accept="image/*" 
                onChange={(e) => handleFileChange(e, 'front')} 
                className="hidden" 
              />
            </div>

            {/* Slot B: Side Photo */}
            <div 
              id="side-photo-dropzone"
              onDragOver={(e) => handleDragOver(e, setIsDragOverSide)}
              onDragLeave={(e) => handleDragLeave(e, setIsDragOverSide)}
              onDrop={(e) => handleDrop(e, 'side', setIsDragOverSide)}
              className={`relative aspect-square rounded-2xl border-2 border-dashed flex flex-col items-center justify-center p-3 text-center transition-all ${
                sidePhoto 
                  ? 'border-indigo-500/70 bg-slate-55' 
                  : isDragOverSide
                    ? 'border-indigo-400 bg-indigo-50'
                    : 'border-slate-200 hover:border-slate-355 bg-slate-50/50'
              }`}
            >
              {sidePhoto ? (
                <div className="w-full h-full relative group">
                  <img 
                    src={sidePhoto} 
                    alt="Side reference" 
                    className="w-full h-full object-cover rounded-xl"
                    referrerPolicy="no-referrer"
                  />
                  <div className="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 flex items-center justify-center rounded-xl transition-opacity">
                    <button 
                      id="del-side-photo-btn"
                      type="button" 
                      onClick={() => deletePhoto('side')}
                      className="p-1.5 bg-red-650 hover:bg-red-750 text-white rounded-full transition-colors flex items-center gap-1 text-xs"
                    >
                      <Trash2 className="w-4 h-4" />
                      <span>移除</span>
                    </button>
                  </div>
                  <span className="absolute bottom-2 left-2 bg-slate-900/80 text-white font-semibold text-[9px] px-1.5 py-0.5 rounded backdrop-blur">
                    侧侧面/全身 (可选)
                  </span>
                </div>
              ) : (
                <div className="flex flex-col items-center p-2">
                  <FileImage className="w-8 h-8 text-slate-400 mb-2" />
                  <p className="text-xs font-bold text-slate-705">侧面或全身照</p>
                  <p className="text-[10px] text-slate-400 mt-1 leading-normal">提供体型/长尾侧写</p>
                  <div className="mt-3 flex gap-1.5 justify-center">
                    <button
                      id="choose-side-local-btn"
                      type="button"
                      onClick={() => sideInputRef.current?.click()}
                      className="px-2 py-1 bg-white border border-slate-200 hover:bg-slate-50 text-slate-600 text-[10px] rounded-lg font-medium transition-colors"
                    >
                      本地
                    </button>
                    <button
                      id="choose-side-cam-btn"
                      type="button"
                      onClick={() => setCameraActive({ active: true, slot: 'side' })}
                      className="px-2 py-1 bg-white border border-slate-200 hover:bg-indigo-50 hover:text-indigo-650 text-slate-600 text-[10px] rounded-lg font-medium flex items-center gap-0.5 transition-all"
                    >
                      <Camera className="w-3 h-3 text-indigo-500" />
                      <span>拍照</span>
                    </button>
                  </div>
                </div>
              )}
              <input 
                ref={sideInputRef}
                type="file" 
                accept="image/*" 
                onChange={(e) => handleFileChange(e, 'side')} 
                className="hidden" 
              />
            </div>

            {/* Slot C: Closeup Photo */}
            <div 
              id="closeup-photo-dropzone"
              onDragOver={(e) => handleDragOver(e, setIsDragOverCloseup)}
              onDragLeave={(e) => handleDragLeave(e, setIsDragOverCloseup)}
              onDrop={(e) => handleDrop(e, 'closeup', setIsDragOverCloseup)}
              className={`relative aspect-square rounded-2xl border-2 border-dashed flex flex-col items-center justify-center p-3 text-center transition-all ${
                closeupPhoto 
                  ? 'border-indigo-500/70 bg-slate-55' 
                  : isDragOverCloseup
                    ? 'border-indigo-400 bg-indigo-50'
                    : 'border-slate-200 hover:border-slate-355 bg-slate-50/50'
              }`}
            >
              {closeupPhoto ? (
                <div className="w-full h-full relative group">
                  <img 
                    src={closeupPhoto} 
                    alt="Closeup reference" 
                    className="w-full h-full object-cover rounded-xl"
                    referrerPolicy="no-referrer"
                  />
                  <div className="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 flex items-center justify-center rounded-xl transition-opacity">
                    <button 
                      id="del-closeup-photo-btn"
                      type="button" 
                      onClick={() => deletePhoto('closeup')}
                      className="p-1.5 bg-red-650 hover:bg-red-750 text-white rounded-full transition-colors flex items-center gap-1 text-xs"
                    >
                      <Trash2 className="w-4 h-4" />
                      <span>移除</span>
                    </button>
                  </div>
                  <span className="absolute bottom-2 left-2 bg-slate-900/80 text-white font-semibold text-[9px] px-1.5 py-0.5 rounded backdrop-blur">
                    脸部特写 (可选)
                  </span>
                </div>
              ) : (
                <div className="flex flex-col items-center p-2">
                  <FileImage className="w-8 h-8 text-slate-400 mb-2" />
                  <p className="text-xs font-bold text-slate-705">脸部特写</p>
                  <p className="text-[10px] text-slate-400 mt-1 leading-normal">精雕眼睛/鼻子轮廓</p>
                  <div className="mt-3 flex gap-1.5 justify-center">
                    <button
                      id="choose-closeup-local-btn"
                      type="button"
                      onClick={() => closeupInputRef.current?.click()}
                      className="px-2 py-1 bg-white border border-slate-200 hover:bg-slate-50 text-slate-600 text-[10px] rounded-lg font-medium transition-colors"
                    >
                      本地
                    </button>
                    <button
                      id="choose-closeup-cam-btn"
                      type="button"
                      onClick={() => setCameraActive({ active: true, slot: 'closeup' })}
                      className="px-2 py-1 bg-white border border-slate-200 hover:bg-indigo-50 hover:text-indigo-650 text-slate-600 text-[10px] rounded-lg font-medium flex items-center gap-0.5 transition-all"
                    >
                      <Camera className="w-3 h-3 text-indigo-500" />
                      <span>拍照</span>
                    </button>
                  </div>
                </div>
              )}
              <input 
                ref={closeupInputRef}
                className="hidden" 
                type="file"
                accept="image/*"
                onChange={(e) => handleFileChange(e, 'closeup')}
              />
            </div>
          </div>
        </div>

        {/* Section 2: Pet basic credentials */}
        <div>
          <h3 className="text-sm font-bold tracking-wide text-slate-800 uppercase flex items-center gap-2 mb-3.5 select-none">
            <span className="w-5 h-5 rounded-full bg-indigo-50 text-indigo-600 font-mono text-xs flex items-center justify-center font-bold">2</span>
            <span>建立宠物档案</span>
          </h3>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-500 mb-1.5">名字 <span className="text-indigo-500 font-bold">*</span></label>
              <input 
                id="form-pet-name"
                required
                type="text" 
                value={profile.name || ''} 
                onChange={(e) => handleInputChange('name', e.target.value)} 
                placeholder="例如: 咪咪"
                className="w-full px-4 py-2.5 bg-slate-50/80 border border-slate-200 focus:border-indigo-500 focus:bg-white rounded-xl text-sm font-medium text-slate-800 transition-colors outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-500 mb-1.5">品种 <span className="text-indigo-500 font-bold">*</span></label>
              <input 
                id="form-pet-breed"
                required
                type="text" 
                value={profile.breed || ''} 
                onChange={(e) => handleInputChange('breed', e.target.value)} 
                placeholder="例如: 英国短毛猫"
                className="w-full px-4 py-2.5 bg-slate-50/80 border border-slate-200 focus:border-indigo-500 focus:bg-white rounded-xl text-sm font-medium text-slate-800 transition-colors outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-500 mb-1.5">性别</label>
              <div className="grid grid-cols-3 gap-2">
                {(['male', 'female', 'unknown'] as const).map((genderOption) => (
                  <button
                    key={genderOption}
                    id={`gender-select-${genderOption}`}
                    type="button"
                    onClick={() => handleInputChange('gender', genderOption)}
                    className={`py-2 px-3 rounded-xl text-xs font-semibold border transition-all ${
                      profile.gender === genderOption
                        ? 'bg-indigo-50 text-indigo-650 border-indigo-300 font-bold shadow-sm shadow-indigo-100'
                        : 'bg-slate-50 border-slate-200 text-slate-500 hover:border-slate-350'
                    }`}
                  >
                    {genderOption === 'male' ? '男生 ♂' : genderOption === 'female' ? '女生 ♀' : '未知'}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-500 mb-1.5">生长阶段/年龄</label>
              <input 
                id="form-pet-age"
                type="text" 
                value={profile.age || ''} 
                onChange={(e) => handleInputChange('age', e.target.value)} 
                placeholder="例如: 2岁"
                className="w-full px-4 py-2.5 bg-slate-50/80 border border-slate-200 focus:border-indigo-500 focus:bg-white rounded-xl text-sm font-medium text-slate-800 transition-colors outline-none"
              />
            </div>
          </div>
        </div>

        {/* Section 3: Visual parameters & Marks */}
        <div>
          <h3 className="text-sm font-bold tracking-wide text-slate-800 uppercase flex items-center gap-2 mb-3.5 select-none">
            <span className="w-5 h-5 rounded-full bg-indigo-50 text-indigo-600 font-mono text-xs flex items-center justify-center font-bold">3</span>
            <span>细节斑纹与个性</span>
          </h3>

          <div className="space-y-4">
            <div>
              <label className="block text-xs font-semibold text-slate-500 mb-1 flex items-center gap-1.5 justify-between">
                <span>身体花纹与特殊标记 (毛色、眼色、斑点)</span>
                <span className="font-mono text-[9px] bg-slate-100 py-0.5 px-2 rounded tracking-wide text-amber-600 uppercase flex items-center gap-1 border border-slate-200">
                  <Shield className="w-3 h-3 text-amber-500" />
                  <span>本真还原 • 不加修饰</span>
                </span>
              </label>
              <textarea 
                id="form-pet-marks"
                value={profile.specialMarks || ''} 
                onChange={(e) => handleInputChange('specialMarks', e.target.value)} 
                rows={2}
                placeholder="描述宠物的五官颜色、花纹样式和显著特征，例: 圆眼，铜色眼角，背部有褐色对称花纹，四脚穿白手套。名片会自动保持这一本真印记！"
                className="w-full px-4 py-3 bg-slate-50/80 border border-slate-200 focus:border-indigo-500 focus:bg-white rounded-xl text-xs font-normal text-slate-850 transition-colors outline-none resize-none leading-relaxed"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-500 mb-2">个性特征及心情选择 (限选 3 个 🏷️)</label>
              <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto pr-1">
                {PERSONALITY_OPTIONS.map((tag) => {
                  const isSelected = profile.personality.includes(tag);
                  const isFull = profile.personality.length >= 3;
                  return (
                    <button
                      key={tag}
                      id={`personality-tag-${tag}`}
                      type="button"
                      disabled={!isSelected && isFull}
                      onClick={() => handleTogglePersonality(tag)}
                      className={`px-2.5 py-1 text-xs rounded-lg font-medium border flex items-center gap-0.5 transition-all ${
                        isSelected 
                          ? 'bg-teal-50 border-teal-400 text-teal-600 font-bold shadow-sm'
                          : 'bg-white border-slate-200 text-slate-500 hover:text-slate-700 hover:border-slate-350 disabled:opacity-40 disabled:hover:border-slate-200 disabled:hover:text-slate-500'
                      }`}
                    >
                      {isSelected && <Heart className="w-3 h-3 fill-teal-550 text-teal-555 shrink-0" />}
                      <span>{tag}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>

        {/* Section 4: Owner cards info */}
        <div>
          <h3 className="text-sm font-bold tracking-wide text-slate-800 uppercase flex items-center gap-2 mb-3.5 select-none">
            <span className="w-5 h-5 rounded-full bg-indigo-50 text-indigo-600 font-mono text-xs flex items-center justify-center font-bold">4</span>
            <span>联络卡片个性备注</span>
          </h3>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-500 mb-1.5 flex items-center gap-1.5">
                <User className="w-3.5 h-3.5 text-indigo-500" />
                <span>铲屎官称呼</span>
              </label>
              <input 
                id="form-pet-owner"
                type="text" 
                value={profile.ownerName || ''} 
                onChange={(e) => handleInputChange('ownerName', e.target.value)} 
                placeholder="例如: 妙妙妈"
                className="w-full px-4 py-2.5 bg-slate-50/80 border border-slate-200 focus:border-indigo-500 focus:bg-white rounded-xl text-sm font-medium text-slate-800 transition-colors outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-550 mb-1.5 flex items-center gap-1.5">
                <Phone className="w-3.5 h-3.5 text-indigo-500" />
                <span>联络方式</span>
              </label>
              <input 
                id="form-pet-contact"
                type="text" 
                value={profile.contact || ''} 
                onChange={(e) => handleInputChange('contact', e.target.value)} 
                placeholder="微信/电话，例: 138-xxxx-xxxx"
                className="w-full px-4 py-2.5 bg-slate-50/80 border border-slate-200 focus:border-indigo-500 focus:bg-white rounded-xl text-sm font-medium text-slate-800 transition-colors outline-none"
              />
            </div>
            <div className="col-span-2">
              <label className="block text-xs font-semibold text-slate-500 mb-1.5">宠物寄语/我的留言</label>
              <input 
                id="form-pet-note"
                type="text" 
                value={profile.ownerNote || ''} 
                onChange={(e) => handleInputChange('ownerNote', e.target.value)} 
                placeholder="例: 我是快乐的小胖子，欢迎找我一起草坪撒野！"
                className="w-full px-4 py-2.5 bg-slate-50/80 border border-slate-200 focus:border-indigo-500 focus:bg-white rounded-xl text-sm font-medium text-slate-800 transition-colors outline-none"
              />
            </div>
          </div>
        </div>

        {/* Section 5: Card style customiser (Theme selected) */}
        <div>
          <h3 className="text-sm font-bold tracking-wide text-slate-800 uppercase flex items-center gap-2 mb-3 select-none">
            <span className="w-5 h-5 rounded-full bg-indigo-50 text-indigo-600 font-mono text-xs flex items-center justify-center font-bold">5</span>
            <span>选择名片美学主题配色</span>
          </h3>

          <div className="grid grid-cols-4 gap-2">
            {themes.map((theme) => {
              const isActive = activeThemeId === theme.id;
              return (
                <button
                  key={theme.id}
                  id={`theme-btn-${theme.id}`}
                  type="button"
                  onClick={() => setActiveThemeId(theme.id)}
                  className={`py-3 px-2 rounded-2xl border text-center transition-all ${
                    isActive 
                      ? 'bg-indigo-50 border-indigo-400 text-indigo-950 font-bold' 
                      : 'bg-slate-50/80 border-slate-200 text-slate-500 hover:border-slate-300 hover:text-slate-700'
                  }`}
                >
                  <div className="w-5 h-5 rounded-full mx-auto mb-1.5 shadow-sm" style={{ backgroundColor: theme.primaryColor }} />
                  <span className="text-[10px] sm:text-xs">{theme.name}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Action blocks row */}
        <div className="pt-4 border-t border-slate-200/80 flex flex-col sm:flex-row gap-3">
          <button
            id="clear-form-btn"
            type="button"
            onClick={handleLocalClear}
            className="px-5 py-3.5 bg-slate-100 hover:bg-slate-200 text-slate-705 font-bold rounded-2xl text-sm transition-all animate-none"
          >
            清空重置
          </button>
          
          <button
            id="generate-exclusive-avatar-btn"
            type="submit"
            disabled={isGenerating || !profile.name || !profile.breed}
            className="flex-1 py-3.5 bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-100 disabled:text-slate-400 text-white font-bold rounded-2xl flex items-center justify-center gap-2.5 shadow-md shadow-indigo-100 transition-all duration-200"
          >
            <Sparkles className={`w-5 h-5 ${isGenerating ? 'animate-spin' : ''}`} />
            <span>一键生成专属 3D 卡通名片</span>
          </button>
        </div>
      </form>

      {/* Safety instructions and clear principles box */}
      <div className="mt-6 p-4 bg-slate-50 border border-slate-200/85 rounded-2xl text-[11px] leading-relaxed text-slate-500 flex items-start gap-2.5">
        <AlertCircle className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
        <div className="space-y-1">
          <p className="font-bold text-slate-800 text-xs">Moodmold 宠物名片形象 3D 雕塑自律守则:</p>
          <p>
            • **纯净还原**: 保持参考图毛皮色彩斑纹、耳朵形状、瞳孔及鼻子颜色等本真面目。
          </p>
          <p>
            • **决无多余点缀**: **严格遵循不添加任何帽子、围巾、衣服等服饰，无任何防走失项圈及饰品，拒绝幼化或拟人化姿势**。
          </p>
          <p>
            • **纯色清爽背底**: 背景呈现完美契合卡片主题色调的干净单色画卷（非刺白，无生硬投影与复杂杂物）。
          </p>
        </div>
      </div>

      {/* Embedded Device Webcam capture modal popup */}
      {cameraActive.active && cameraActive.slot && (
        <CameraModal 
          title={`拍摄宠物【${cameraActive.slot === 'front' ? '正面照' : cameraActive.slot === 'side' ? '侧面全身照' : '脸部大特写'}】`}
          onCapture={(base64) => {
            if (cameraActive.slot === 'front') setFrontPhoto(base64);
            if (cameraActive.slot === 'side') setSidePhoto(base64);
            if (cameraActive.slot === 'closeup') setCloseupPhoto(base64);
          }}
          onClose={() => setCameraActive({ active: false, slot: null })}
        />
      )}
    </div>
  );
}
