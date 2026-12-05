//   不调后台出图：穿上的样子是 ../img 里提前做好的（见 ../demo.js 抬头）。衣橱只存在这台手机里。
const demo = require('../demo');
const api = require('../../utils/api');

Page({
  data: {
    safeTop: 20, g: demo.GARMENTS[0], samples: demo.SAMPLES,
    mine: [], someOff: false, sel: '', done: false, worn: '', orig: '', selName: '', saved: false,
  },
  onLoad(q) {
    if (!demo.guard()) return;
    q = q || {};
    this.setData({ safeTop: demo.safeTop(), g: demo.garment(q.g) || demo.GARMENTS[0] });
    api.getMe().then((me) => {
      const pets = ((me && me.pets) || []).filter((p) => p && p.id);
      const mine = pets.map((p) => ({ id: p.id, name: p.name || '宝贝', avatar: p.avatar || p.imageUrl || '', key: demo.keyForPet(p, pets) }));
      const first = mine.find((x) => x.key);
      this.setData({ mine, someOff: mine.some((x) => !x.key), sel: this.data.sel || (first ? first.id : '') });
    }).catch(() => {});
  },
  onBack() {
    if (this.data.done) { this.setData({ done: false, saved: false }); return; }
    demo.back();
  },
  _picked() {
    const id = this.data.sel;
    const own = this.data.mine.find((x) => x.id === id);
    if (own) return own.key ? { key: own.key, name: own.name } : null;
    const s = demo.SAMPLES.find((x) => x.key === id);
    return s ? { key: s.key, name: s.name } : null;
  },
  onPick(e) {
    const id = e.currentTarget.dataset.id;
    const own = this.data.mine.find((x) => x.id === id);
    if (own && !own.key) { wx.showToast({ title: '演示版只给这几只做好了', icon: 'none' }); return; }
    this.setData({ sel: id });
  },
  onWear() {
    const p = this._picked();
    if (!p) { wx.showToast({ title: '先选一只', icon: 'none' }); return; }
    this.setData({ done: true, saved: false, selName: p.name, worn: demo.wornImg(p.key, this.data.g.id), orig: demo.petImg(p.key) });
  },
  onSave() {
    const p = this._picked();
    if (!p) return;
    demo.closetPut({ id: p.key + '-' + this.data.g.id + '-' + p.name, key: p.key, name: p.name, g: this.data.g.id });
    this.setData({ saved: true });
    wx.showToast({ title: '放进' + p.name + '的衣橱了', icon: 'none' });
  },
  onCloset() { wx.navigateTo({ url: '/pkg-closet/closet/closet' }); },
  onAgain() { wx.redirectTo({ url: '/pkg-closet/list/list' }); },
});
