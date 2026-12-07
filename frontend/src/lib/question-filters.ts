import type { Filters } from './state';

/** 语音和打字共享同一组明确的散步偏好，其他问题沿用手动选择。 */
export function filtersForQuestion(text: string, filters: Filters): Filters {
  const water = /水[边邊]|河[边邊]/;
  const avoidWater = /(?:不想|不要|不去|避[开開]|[远遠][离離])[^，。！？]{0,4}(?:水[边邊]|河[边邊])/;
  const wantWater = /(?:想|要|去|走|到|靠|沿)[^，。！？]{0,4}(?:水[边邊]|河[边邊])/;
  const saveEffort = /累了|有[点點]累|省力|少走/;
  const next = { ...filters };
  if (water.test(text)) {
    if (avoidWater.test(text)) next.prefer_water = false;
    else if (wantWater.test(text)) next.prefer_water = true;
  }
  if (saveEffort.test(text)) next.save_effort = true;
  return next;
}
