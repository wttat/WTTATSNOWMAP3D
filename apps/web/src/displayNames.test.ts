import { describe, expect, it } from 'vitest';
import { getResortDisplayName, getRunDisplayNames } from './displayNames';

describe('display names', () => {
  it.each([
    ['6A', '6A 芍药花', 'Saxophone', '芍药花', 'Saxophone'],
    ['D13', 'D13 亲子道', 'D13 Family Trail', '亲子道', 'Family Trail'],
    ['C3', 'C3 流行', 'C3', '流行', undefined],
    ['A1', 'A1', 'A1', '未命名雪道', undefined],
    ['A3', 'A3 A6', 'A6', '未命名雪道', undefined],
    ['1', '1 号道', '', '未命名雪道', undefined],
    ['', '连接雪道 1', 'Connector Trail 1', '连接雪道', 'Connector Trail'],
    ['', '小帅（S1）', '', '小帅', undefined],
    ['', '直9', '', '直9', undefined],
  ] as const)('does not display the Chinese trail identifier in %s %s', (code, nameZh, nameEn, title, subtitle) => {
    expect(getRunDisplayNames({ code, nameZh, nameEn }, 'wanlong')).toEqual({ title, subtitle });
  });

  it.each([
    ['7T', '7T h Avenue', 'h Avenue', '7th Avenue'],
    ['7T', '7T h Avenue', '7th Avenue', '7th Avenue'],
    ['4', '4 .6', '.6', '4.6'],
    ['360', '360 Bowl', 'Bowl', '360 Bowl'],
    ['K2', 'K2', 'K2', 'K2'],
    ['', 'Cloud 9', 'Cloud 9', 'Cloud 9'],
    ['', '连接雪道 4', 'Connector Trail 4', 'Connector Trail'],
  ])('preserves the original English name for %s %s', (code, nameZh, nameEn, title) => {
    expect(getRunDisplayNames({ code, nameZh, nameEn }, 'whistler-blackcomb')).toEqual({ title });
  });

  it('uses the English resort name only for international resorts', () => {
    expect(getResortDisplayName({ id: 'wanlong', nameZh: '万龙度假天堂', nameEn: 'Wanlong Paradise Resort' }))
      .toBe('万龙度假天堂');
    expect(getResortDisplayName({ id: 'snoqualmie', nameZh: '斯诺夸尔米滑雪场', nameEn: 'The Summit at Snoqualmie' }))
      .toBe('The Summit at Snoqualmie');
  });
});
