import { getResortDisplayName } from './displayNames';
import { isInternationalResort, type ManifestData, type ResortId } from './types/resort';

export interface ResortOption {
  id: ResortId;
  short: string;
  nameZh: string;
  tagline: string;
}

export const RESORT_COUNTRIES = [
  { id: 'cn', nameZh: '中国' },
  { id: 'us', nameZh: '美国' },
  { id: 'ca', nameZh: '加拿大' },
] as const;

export type ResortCountryId = (typeof RESORT_COUNTRIES)[number]['id'];

export interface ResortRegionGroup {
  id: string;
  countryId: ResortCountryId;
  nameZh: string;
  subtitle: string;
  resorts: ResortOption[];
}

export const RESORT_REGIONS: ResortRegionGroup[] = [
  {
    id: 'chongli',
    countryId: 'cn',
    nameZh: '崇礼',
    subtitle: '河北张家口',
    resorts: [
      { id: 'wanlong', short: '万龙', nameZh: '万龙度假天堂', tagline: '高级道云集 · 564m落差' },
      { id: 'genting', short: '云顶', nameZh: '云顶滑雪公园', tagline: '冬奥赛场 · 加热防风缆车' },
      { id: 'thaiwoo', short: '太舞', nameZh: '太舞滑雪小镇', tagline: '玉石梁主峰 · 504m落差' },
      { id: 'fulong', short: '富龙', nameZh: '富龙滑雪场', tagline: '紧邻城区 · 招牌夜场灯光' },
      { id: 'xueruyi', short: '雪如意', nameZh: '雪如意滑雪场', tagline: '冬奥跳台地标 · 31km超长雪道' },
    ],
  },
  {
    id: 'chengde',
    countryId: 'cn',
    nameZh: '承德',
    subtitle: '河北滦平 · 京郊',
    resorts: [
      { id: 'jinshanling', short: '金山岭', nameZh: '金山岭滑雪场', tagline: '517m落差 · 银河高级道群' },
    ],
  },
  {
    id: 'jilin',
    countryId: 'cn',
    nameZh: '吉林',
    subtitle: '雾凇粉雪带',
    resorts: [
      { id: 'beidahu', short: '北大湖', nameZh: '北大湖滑雪度假区', tagline: '889m超大落差 · 竞赛级粉雪' },
      { id: 'songhuahu', short: '松花湖', nameZh: '中旅松花湖度假区', tagline: '593m落差 · 罗曼蒂克大道' },
      { id: 'changbaishan', short: '长白山', nameZh: '长白山国际度假区', tagline: '港湾无风雪场 · 9索森林粉雪' },
    ],
  },
  {
    id: 'xinjiang',
    countryId: 'cn',
    nameZh: '新疆',
    subtitle: '阿勒泰 · 天山',
    resorts: [
      { id: 'jikepulin', short: '吉克普林', nameZh: '禾木吉克普林', tagline: '1380m落差 · 禾木粉雪天堂' },
      { id: 'koktokay', short: '可可托海', nameZh: '可可托海国际雪场', tagline: '3077m海拔 · 超长雪季' },
      { id: 'jiangjunshan', short: '将军山', nameZh: '阿勒泰将军山', tagline: '城市中心高山 · 绝美夕阳' },
      { id: 'silkroad', short: '丝绸之路', nameZh: '乌鲁木齐丝绸之路', tagline: '天山阳光雪场 · 艾文大道' },
    ],
  },
  {
    id: 'washington',
    countryId: 'us',
    nameZh: '华盛顿州',
    subtitle: '喀斯喀特山脉',
    resorts: [
      { id: 'snoqualmie', short: 'The Summit at Snoqualmie', nameZh: '斯诺夸尔米滑雪场', tagline: '阿尔彭塔尔与三大雪区 · 山口夜滑' },
      { id: 'stevens-pass', short: 'Stevens Pass', nameZh: '史蒂文斯山口滑雪场', tagline: '喀斯喀特山口 · 双侧地形与夜滑' },
      { id: 'crystal-mountain', short: 'Crystal Mountain', nameZh: '水晶山滑雪场', tagline: '雷尼尔山东侧 · 山顶观景缆车' },
      { id: 'mt-baker', short: 'Mt. Baker Ski Area', nameZh: '贝克山滑雪场', tagline: '北喀斯喀特 · 深雪与山脊地形' },
    ],
  },
  {
    id: 'british-columbia',
    countryId: 'ca',
    nameZh: '不列颠哥伦比亚省',
    subtitle: '海岸山脉',
    resorts: [
      { id: 'whistler-blackcomb', short: 'Whistler Blackcomb', nameZh: '惠斯勒黑梳山', tagline: '惠斯勒与黑梳两座山 · PEAK 2 PEAK 跨谷缆车' },
    ],
  },
];

export const DEFAULT_READY_IDS = new Set<ResortId>(['wanlong', 'genting', 'thaiwoo', 'fulong']);

/** Short name for messages: 万龙 rather than 万龙度假天堂; international resorts use their English name. */
export function getResortShortName(resortId: ResortId, manifest?: ManifestData | null): string {
  const entry = manifest?.resorts.find((r) => r.id === resortId);
  if (entry && isInternationalResort(resortId)) return getResortDisplayName(entry);
  for (const region of RESORT_REGIONS) {
    const option = region.resorts.find((r) => r.id === resortId);
    if (option) return option.short;
  }
  return entry ? getResortDisplayName(entry) : resortId;
}
