//
//      计次是**打卡思维**——它假设人每天都会记；而真实行为是**正常的日子没人掏手机，
//      只有看着不对劲才记**。计次块的结局必然是长期显示 0。
//
//   这一屏的设计依据（不是"我觉得"，是查来的）：
//     · 兽医问诊固定问四件事：拉了多久 / 拉了几次 / 什么颜色有没有血 / **带样本，实在不行至少一张
//       清楚的照片**（petMD、VCA、Small Door 口径一致）→ 所以**照片是主角**，放最上面最大。
//     · 次数和天数**不问用户**：一条记录=一次排便，当天几条就是"拉了几次"，连着几天有记录就是
//       "拉了多久"。让用户去数是把我们该算的活推给他。
//     · 性状用 Purina 粪便评分（宠物医院在用的 7 分制）压成 5 档、**从硬到稀**排；
//       用词取中文养宠圈的高频说法（软便/拉稀，不是"偏软""水样"）。
//     · 颜色是兽医最看重的危险信号（黑/带血/番茄酱色要立即就医）→ 单独一排，带血标红排第一。
//
//   🔒 两条红线：
//     ① 照片是**私域**（assetType='diary_photo' → COS /private/ + 私有 ACL），库里存 key 不存直链，
//        绝不进主页和广场。文案里必须把这句说给用户听，不然没人敢拍。
//     ② 只记现象，不下判断。勾了带血/有虫时给的那句是**怎么取样带去医院**（照护常识），
//        不是"TA 可能得了什么"。判断永远留给兽医。
const fieldChips = require('../../utils/field-chips');
const api = require('../../utils/api');
const { compressForUpload } = require('../../utils/img-upload');

function pad2(n) { return n < 10 ? '0' + n : '' + n; }
function todayStr() { const d = new Date(); return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
function dateLabel(ds) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ds || '');
  if (!m) return '选个日子';
  const s = Number(m[2]) + '月' + Number(m[3]) + '日';
  return ds === todayStr() ? ('今天 · ' + s) : s;
}

Component({
  properties: {
    show: { type: Boolean, value: false },
    petId: { type: String, value: '' },
    // 当天已经记了几条 → 标题上显示「今天 · 第 N 次」，这就是医生要的"拉了几次"，用户一次也不用数
    todayCount: { type: Number, value: 0 },
  },
  data: {
    shapes: [], flags: [],
    shape: '', picked: {}, none: false,
    photos: [],        // { path(本地临时/可显示的 url), key(上传后的私域 key), up(上传中) }
    date: '', dateText: '',
    note: '',
    sampleTip: false,  // 勾了带血/有虫 → 显示取样提示
  },
  observers: {
    show(v) { if (v) this.reset(); },
  },
  methods: {
    reset() {
      const t = todayStr();
      this.setData({
        shapes: fieldChips.POOP_SHAPES.map((t2) => ({ t: t2, on: false })),
        flags: fieldChips.POOP_FLAGS.map((f) => ({ t: f.t, bad: !!f.bad, on: false })),
        shape: '', picked: {}, none: false, photos: [], note: '',
        date: t, dateText: dateLabel(t), sampleTip: false,
      });
    },
    // 点遮罩（含被它盖住的左上角返回位）/ 点 × 都走这里。
    //   ⚠️ 同「记录弹层」那条守则：**填过东西就不许一声不响地丢掉**——这一屏尤其严重，
    //   照片可能已经拍好并传上去了，静默丢掉等于让人白拍一次（今天已经为记录表单修过一模一样的坑）。
    onMask() {
      const d = this.data;
      const touched = !!(d.shape || d.none || d.photos.length || String(d.note || '').trim()
        || (d.flags || []).some((f) => f.on));
      if (!touched) { this.triggerEvent('close'); return; }
      wx.showModal({
        title: '这条还没记下来',
        content: d.photos.length ? '照片和刚点的都会丢掉' : '刚点的都会丢掉',
        confirmText: '记下来', cancelText: '不记了', confirmColor: '#6E5AAE',
        success: (m) => { if (m.confirm) this.onSave(); else this.triggerEvent('close'); },
      });
    },
    noop() {},

    // 拍照 / 相册：最多 3 张。先本地显示（马上看得见），后台传，传完把 key 填回那一格。
    onAddPhoto(e) {
      if (this.data.photos.length >= 3) { wx.showToast({ title: '最多 3 张', icon: 'none' }); return; }
      const src = e.currentTarget.dataset.src === 'camera' ? ['camera'] : ['album'];
      wx.chooseMedia({
        count: 1, mediaType: ['image'], sourceType: src, sizeType: ['compressed'],
        success: (r) => {
          const p = ((r.tempFiles || [])[0] || {}).tempFilePath;
          if (!p) return;
          const list = this.data.photos.concat([{ path: p, key: '', up: true }]);
          this.setData({ photos: list });
          this._upload(p, list.length - 1);
        },
      });
    },
    _upload(path, idx) {
      const petId = this.data.petId;
      compressForUpload(path).then((c) => {
        if (!c || !c.dataUrl) throw new Error('compress_failed');
        return api.uploadPoopPhoto(petId, c.dataUrl);
      }).then((r) => {
        // 后端约定：私图回的是 COS key（pets/<petId>/private/…），不是公网直链
        const key = (r && (r.key || r.url)) || '';
        const photos = this.data.photos.slice();
        if (photos[idx]) { photos[idx] = Object.assign({}, photos[idx], { key: key, up: false }); }
        this.setData({ photos: photos });
      }).catch(() => {
        // 传失败就把这一格去掉并说一声——**绝不留一张"看着传上去了其实没有"的假照片**
        const photos = this.data.photos.filter((_, i) => i !== idx);
        this.setData({ photos: photos });
        wx.showToast({ title: '这张没传上去，再试一次', icon: 'none' });
      });
    },
    onDropPhoto(e) {
      const i = +e.currentTarget.dataset.i;
      this.setData({ photos: this.data.photos.filter((_, k) => k !== i) });
    },
    onPreview(e) {
      const i = +e.currentTarget.dataset.i;
      const urls = this.data.photos.map((p) => p.path).filter(Boolean);
      if (urls.length) wx.previewImage({ current: urls[i], urls: urls });
    },

    // 性状：单选（再点一次取消）。⚠️ 每项自带 on，绝不在 wxml 里用外部数组 indexOf 判选中
    //   （wx:for 项的 class 依赖外部数组时 setData 不重渲染，点了不亮——本仓踩过）。
    onShape(e) {
      const t = e.currentTarget.dataset.t;
      const next = this.data.shape === t ? '' : t;
      this.setData({
        shape: next,
        shapes: this.data.shapes.map((x) => ({ t: x.t, on: x.t === next })),
        none: next ? false : this.data.none, // 选了性状就不可能是"没拉"
      });
    },
    onFlag(e) {
      const t = e.currentTarget.dataset.t;
      const flags = this.data.flags.map((x) => (x.t === t ? { t: x.t, bad: x.bad, on: !x.on } : x));
      const on = flags.filter((x) => x.on).map((x) => x.t);
      this.setData({
        flags: flags,
        sampleTip: on.some((x) => fieldChips.POOP_SAMPLE_FLAGS.indexOf(x) >= 0),
      });
    },
    // 「TA 今天没拉」：跟性状互斥（没拉就没有形状可言），照片也用不上
    onNone() {
      const none = !this.data.none;
      this.setData({
        none: none,
        shape: none ? '' : this.data.shape,
        shapes: none ? this.data.shapes.map((x) => ({ t: x.t, on: false })) : this.data.shapes,
      });
    },
    onDate(e) { const v = e.detail.value; this.setData({ date: v, dateText: dateLabel(v) }); },
    onNote(e) { this.setData({ note: e.detail.value }); },

    onSave() {
      const d = this.data;
      const uploading = d.photos.some((p) => p.up);
      if (uploading) { wx.showToast({ title: '照片还在传，稍等一下', icon: 'none' }); return; }
      const flags = d.flags.filter((x) => x.on).map((x) => x.t);
      const photos = d.photos.map((p) => p.key).filter(Boolean);
      if (!d.shape && !d.none && !flags.length && !photos.length && !String(d.note || '').trim()) {
        wx.showToast({ title: '拍一张，或者点一下是什么样', icon: 'none' });
        return;
      }
      this.triggerEvent('save', {
        date: d.date, shape: d.shape, flags: flags, photos: photos,
        none: d.none, note: String(d.note || '').trim(),
      });
    },
  },
});
