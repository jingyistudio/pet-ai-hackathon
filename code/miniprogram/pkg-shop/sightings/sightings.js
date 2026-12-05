//   只有主人能看（后台核）；点一条在微信地图里打开。位置 30 天后自动删（后台定时任务）。
//   入口：首页走失条下面那一行、问候页那条（点那条直接开地图，不经过这页）。
const api = require('../../utils/api');
const store = require('../../utils/store');
const { agoText, placeOf, openOnMap } = require('../../utils/sighting');

Page({
  data: {
    loading: true,
    loadError: false,
    items: [],
    retainDays: 30,
    petName: '',
  },

  onLoad(query) {
    this._petId = (query && query.petId) || ((store.getActivePetId && store.getActivePetId()) || '');
    const pet = (store.getMyPet && store.getMyPet()) || {};
    this.setData({ petName: pet.name || 'TA' });
    this.load();
  },
  onPullDownRefresh() { this.load().then(() => wx.stopPullDownRefresh()); },

  load() {
    if (!this._petId) { this.setData({ loading: false, loadError: true }); return Promise.resolve(); }
    this.setData({ loading: true, loadError: false });
    return api.getSightings(this._petId).then((r) => {
      const items = ((r && r.items) || []).map((it) => Object.assign({}, it, { place: placeOf(it), ago: agoText(it.at) }));
      this.setData({ loading: false, items, retainDays: (r && r.retainDays) || 30 });
    }).catch(() => this.setData({ loading: false, loadError: true }));
  },

  onTapItem(e) {
    const it = (this.data.items || [])[e.currentTarget.dataset.i];
    openOnMap(it);
  },
});
