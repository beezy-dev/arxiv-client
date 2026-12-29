export {
  GCS_BUCKET_NAME,
  GCS_BUCKET_URI,
  GCS_HTTP_BASE,
  GCS_JSON_API_DOCS,
  GCS_XML_API_DOCS,
  GSUTIL_DOCS,
  buildBulkGsutilScript,
  buildBulkUriList,
  buildGsutilCommand,
  buildGsutilPrefix,
  buildGsutilPresets,
  encodeArxivIdForPath,
  gcsJsonApiUrl,
  gcsXmlApiUrl,
  getArxivLinks,
  getLatestVersion,
  isValidArxivId,
  localProxyPdfUrl,
  normalizeYearMonthFilter,
  parseArxivId,
  quoteShellArg,
} from '../../server/gcs-utils.ts';

const CATEGORY_LABELS = new Map<string, string>([
  ['cs.AI', 'Artificial Intelligence'],
  ['cs.LG', 'Machine Learning'],
  ['cs.CL', 'Computation & Language'],
  ['cs.CV', 'Computer Vision'],
  ['cs.CG', 'Computational Geometry'],
  ['cs.CR', 'Cryptography & Security'],
  ['cs.DS', 'Data Structures & Algorithms'],
  ['cs.NE', 'Neural & Evolutionary Computing'],
  ['cs.RO', 'Robotics'],
  ['cs.SE', 'Software Engineering'],
  ['stat.ML', 'Machine Learning (Stat)'],
  ['math.CO', 'Combinatorics'],
  ['math.AG', 'Algebraic Geometry'],
  ['math.GR', 'Group Theory'],
  ['math.GN', 'General Topology'],
  ['math.NT', 'Number Theory'],
  ['math.PR', 'Probability'],
  ['hep-ph', 'High Energy Physics — Phenom.'],
  ['hep-th', 'High Energy Physics — Theory'],
  ['hep-ex', 'High Energy Physics — Exp.'],
  ['gr-qc', 'General Relativity & Quantum Cosmol.'],
  ['quant-ph', 'Quantum Physics'],
  ['astro-ph', 'Astrophysics'],
  ['cond-mat', 'Condensed Matter'],
  ['cond-mat.supr-con', 'Superconductivity'],
  ['cond-mat.mes-hall', 'Mesoscale & Nanoscale Physics'],
  ['supr-con', 'Superconductivity (legacy)'],
  ['physics.gen-ph', 'General Physics'],
  ['physics.optics', 'Optics'],
  ['physics.app-ph', 'Applied Physics'],
  ['q-bio', 'Quantitative Biology'],
  ['q-fin', 'Quantitative Finance'],
  ['eess', 'Electrical Engineering & Systems'],
  ['econ', 'Economics'],
]);

export function getCategoryLabel(code: string): string {
  const exact = CATEGORY_LABELS.get(code);
  if (exact) return exact;
  const prefix = code.split('.')[0];
  return CATEGORY_LABELS.get(prefix) ?? code;
}

export function splitCategories(raw: string): string[] {
  return raw
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

export function cleanTextWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unitIdx = 0;
  while (value >= 1024 && unitIdx < units.length - 1) {
    value /= 1024;
    unitIdx += 1;
  }
  return `${value.toFixed(value >= 10 ? 1 : 2)} ${units[unitIdx]}`;
}

export function getPublishedDate(
  paper: Pick<{ versions?: Array<{ created: string }>; update_date?: string }, 'versions' | 'update_date'>,
): string {
  const firstCreated = paper.versions?.[0]?.created;
  if (firstCreated) {
    const ms = Date.parse(firstCreated);
    if (!Number.isNaN(ms)) {
      return new Date(ms).toISOString().slice(0, 10);
    }
  }
  return paper.update_date || '';
}

export function formatDateShort(dateStr: string): string {
  if (!dateStr) return '—';
  const ms = Date.parse(dateStr);
  if (Number.isNaN(ms)) return dateStr;
  return new Intl.DateTimeFormat('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  }).format(new Date(ms));
}

export const KNOWN_GCS_ARCHIVES = [
  { value: 'arxiv', label: 'arxiv (2007–present)' },
  { value: 'hep-ph', label: 'hep-ph (legacy)' },
  { value: 'hep-th', label: 'hep-th (legacy)' },
  { value: 'gr-qc', label: 'gr-qc (legacy)' },
  { value: 'quant-ph', label: 'quant-ph (legacy)' },
  { value: 'cond-mat', label: 'cond-mat (legacy)' },
  { value: 'astro-ph', label: 'astro-ph (legacy)' },
  { value: 'math', label: 'math (legacy)' },
  { value: 'cs', label: 'cs (legacy)' },
  { value: 'physics', label: 'physics (legacy)' },
  { value: 'supr-con', label: 'supr-con (legacy)' },
  { value: 'q-bio', label: 'q-bio (legacy)' },
];
