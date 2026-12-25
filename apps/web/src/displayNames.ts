import { isInternationalResort, type ResortData, type ResortId, type SkiRun } from './types/resort';

type RunNames = Pick<SkiRun, 'code' | 'nameZh' | 'nameEn'>;

const NUMBER_ONLY = /^(?:[A-Z]?\d+[A-Z]?(?:\s+[A-Z]?\d+[A-Z]?)*|(?:\d+\s*)?号(?:雪?道|线))$/i;

export function getResortDisplayName(resort: Pick<ResortData, 'id' | 'nameZh' | 'nameEn'>): string {
  return isInternationalResort(resort.id) && resort.nameEn ? resort.nameEn : resort.nameZh;
}

function getNameWithoutCode(name: string, code: string): string {
  const text = name.trim().replace(/\s*[（(]\s*[A-Z]?\d+[A-Z]?\s*[）)]$/i, '');
  const prefix = `${code.toUpperCase()} `;
  const label = code && text.toUpperCase().startsWith(prefix) ? text.slice(prefix.length).trimStart() : text;
  return NUMBER_ONLY.test(label) || (code && label.toUpperCase() === code.toUpperCase()) ? '' : label;
}

function getEnglishRunName(run: RunNames): string {
  if (!run.nameEn || !run.code || run.nameZh !== `${run.code} ${run.nameEn}`) {
    return run.nameEn || run.nameZh;
  }

  // Older bundles split leading numbers from English names, including ordinals and decimals.
  const ordinal = /^(\d+)([SNRT])$/i.exec(run.code);
  if (ordinal) {
    const tail = ordinal[2].toLowerCase() + run.nameEn;
    if (/^(st|nd|rd|th)\b/.test(tail)) return ordinal[1] + tail;
  }
  if (/^\d+$/.test(run.code) && /^\.\d/.test(run.nameEn)) return run.code + run.nameEn;
  return run.nameZh;
}

export function getRunDisplayNames(run: RunNames, resortId: ResortId): { title: string; subtitle?: string } {
  const english = isInternationalResort(resortId);
  const synthetic = !run.code && /^(连接雪道|地形公园) \d+$/.exec(run.nameZh);
  if (synthetic) {
    const en = synthetic[1] === '地形公园' ? 'Terrain Park' : 'Connector Trail';
    return english ? { title: en } : { title: synthetic[1], subtitle: en };
  }

  if (english) return { title: getEnglishRunName(run) || 'Unnamed Run' };

  const nameZh = getNameWithoutCode(run.nameZh, run.code);
  const nameEn = getNameWithoutCode(run.nameEn, run.code);
  return {
    title: nameZh || nameEn || '未命名雪道',
    subtitle: nameZh && nameEn !== nameZh ? nameEn || undefined : undefined,
  };
}
