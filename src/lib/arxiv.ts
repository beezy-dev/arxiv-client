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
  // Computer Science
  ['cs', 'Computer Science'],
  ['cs.AI', 'Artificial Intelligence'],
  ['cs.AR', 'Hardware Architecture'],
  ['cs.CC', 'Computational Complexity'],
  ['cs.CE', 'Computational Engineering'],
  ['cs.CG', 'Computational Geometry'],
  ['cs.CL', 'Computation & Language'],
  ['cs.CR', 'Cryptography & Security'],
  ['cs.CV', 'Computer Vision & Pattern Recognition'],
  ['cs.CY', 'Computers & Society'],
  ['cs.DB', 'Databases'],
  ['cs.DC', 'Distributed & Cluster Computing'],
  ['cs.DL', 'Digital Libraries'],
  ['cs.DM', 'Discrete Mathematics'],
  ['cs.DS', 'Data Structures & Algorithms'],
  ['cs.ET', 'Emerging Technologies'],
  ['cs.FL', 'Formal Languages & Automata'],
  ['cs.GL', 'General Literature'],
  ['cs.GR', 'Computer Graphics'],
  ['cs.GT', 'Game Theory'],
  ['cs.HC', 'Human-Computer Interaction'],
  ['cs.IR', 'Information Retrieval'],
  ['cs.IT', 'Information Theory'],
  ['cs.LG', 'Machine Learning'],
  ['cs.LO', 'Logic in Computer Science'],
  ['cs.MA', 'Multiagent Systems'],
  ['cs.MM', 'Multimedia'],
  ['cs.MS', 'Mathematical Software'],
  ['cs.NA', 'Numerical Analysis'],
  ['cs.NE', 'Neural & Evolutionary Computing'],
  ['cs.NI', 'Networking & Internet Architecture'],
  ['cs.OH', 'Other Computer Science'],
  ['cs.OS', 'Operating Systems'],
  ['cs.PF', 'Performance'],
  ['cs.PL', 'Programming Languages'],
  ['cs.RO', 'Robotics'],
  ['cs.SC', 'Symbolic Computation'],
  ['cs.SD', 'Sound'],
  ['cs.SE', 'Software Engineering'],
  ['cs.SI', 'Social & Information Networks'],
  ['cs.SY', 'Systems & Control'],
  // Statistics
  ['stat', 'Statistics'],
  ['stat.AP', 'Applications (Stat)'],
  ['stat.CO', 'Computation (Stat)'],
  ['stat.ME', 'Methodology (Stat)'],
  ['stat.ML', 'Machine Learning (Stat)'],
  ['stat.OT', 'Other Statistics'],
  ['stat.TH', 'Statistics Theory'],
  // Mathematics
  ['math', 'Mathematics'],
  ['math.AC', 'Commutative Algebra'],
  ['math.AG', 'Algebraic Geometry'],
  ['math.AP', 'Analysis of PDEs'],
  ['math.AT', 'Algebraic Topology'],
  ['math.CA', 'Classical Analysis & ODEs'],
  ['math.CO', 'Combinatorics'],
  ['math.CT', 'Category Theory'],
  ['math.CV', 'Complex Variables'],
  ['math.DG', 'Differential Geometry'],
  ['math.DS', 'Dynamical Systems'],
  ['math.FA', 'Functional Analysis'],
  ['math.GM', 'General Mathematics'],
  ['math.GN', 'General Topology'],
  ['math.GR', 'Group Theory'],
  ['math.GT', 'Geometric Topology'],
  ['math.HO', 'History & Overview'],
  ['math.IT', 'Information Theory (Math)'],
  ['math.KT', 'K-Theory & Homology'],
  ['math.LO', 'Logic (Math)'],
  ['math.MG', 'Metric Geometry'],
  ['math.MP', 'Mathematical Physics'],
  ['math.NA', 'Numerical Analysis (Math)'],
  ['math.NT', 'Number Theory'],
  ['math.OA', 'Operator Algebras'],
  ['math.OC', 'Optimization & Control'],
  ['math.PR', 'Probability'],
  ['math.QA', 'Quantum Algebra'],
  ['math.RA', 'Rings & Algebras'],
  ['math.RT', 'Representation Theory'],
  ['math.SG', 'Symplectic Geometry'],
  ['math.SP', 'Spectral Theory'],
  ['math.ST', 'Statistics Theory (Math)'],
  ['math-ph', 'Mathematical Physics'],
  // Physics
  ['hep-ph', 'High Energy Physics — Phenomenology'],
  ['hep-th', 'High Energy Physics — Theory'],
  ['hep-ex', 'High Energy Physics — Experiment'],
  ['hep-lat', 'High Energy Physics — Lattice'],
  ['gr-qc', 'General Relativity & Quantum Cosmology'],
  ['quant-ph', 'Quantum Physics'],
  ['nucl-th', 'Nuclear Theory'],
  ['nucl-ex', 'Nuclear Experiment'],
  ['nlin', 'Nonlinear Sciences'],
  ['nlin.AO', 'Adaptation & Self-Organizing Systems'],
  ['nlin.CD', 'Chaotic Dynamics'],
  ['nlin.CG', 'Cellular Automata & Lattice Gases'],
  ['nlin.PS', 'Pattern Formation & Solitons'],
  ['nlin.SI', 'Exactly Solvable & Integrable Systems'],
  // Astrophysics
  ['astro-ph', 'Astrophysics'],
  ['astro-ph.CO', 'Cosmology & Nongalactic Astrophysics'],
  ['astro-ph.EP', 'Earth & Planetary Astrophysics'],
  ['astro-ph.GA', 'Astrophysics of Galaxies'],
  ['astro-ph.HE', 'High Energy Astrophysical Phenomena'],
  ['astro-ph.IM', 'Instrumentation & Methods for Astrophysics'],
  ['astro-ph.SR', 'Solar & Stellar Astrophysics'],
  // Condensed Matter
  ['cond-mat', 'Condensed Matter'],
  ['cond-mat.dis-nn', 'Disordered Systems & Neural Networks'],
  ['cond-mat.mes-hall', 'Mesoscale & Nanoscale Physics'],
  ['cond-mat.mtrl-sci', 'Materials Science'],
  ['cond-mat.other', 'Other Condensed Matter'],
  ['cond-mat.quant-gas', 'Quantum Gases'],
  ['cond-mat.soft', 'Soft Condensed Matter'],
  ['cond-mat.stat-mech', 'Statistical Mechanics'],
  ['cond-mat.str-el', 'Strongly Correlated Electrons'],
  ['cond-mat.supr-con', 'Superconductivity'],
  ['supr-con', 'Superconductivity (legacy)'],
  // General Physics
  ['physics', 'Physics'],
  ['physics.acc-ph', 'Accelerator Physics'],
  ['physics.ao-ph', 'Atmospheric & Oceanic Physics'],
  ['physics.app-ph', 'Applied Physics'],
  ['physics.atm-clus', 'Atomic & Molecular Clusters'],
  ['physics.atom-ph', 'Atomic Physics'],
  ['physics.bio-ph', 'Biological Physics'],
  ['physics.chem-ph', 'Chemical Physics'],
  ['physics.class-ph', 'Classical Physics'],
  ['physics.comp-ph', 'Computational Physics'],
  ['physics.data-an', 'Data Analysis, Statistics & Probability'],
  ['physics.ed-ph', 'Physics Education'],
  ['physics.flu-dyn', 'Fluid Dynamics'],
  ['physics.gen-ph', 'General Physics'],
  ['physics.geo-ph', 'Geophysics'],
  ['physics.hist-ph', 'History & Philosophy of Physics'],
  ['physics.ins-det', 'Instrumentation & Detectors'],
  ['physics.med-ph', 'Medical Physics'],
  ['physics.optics', 'Optics'],
  ['physics.plasm-ph', 'Plasma Physics'],
  ['physics.pop-ph', 'Popular Physics'],
  ['physics.soc-ph', 'Physics & Society'],
  ['physics.space-ph', 'Space Physics'],
  // Quantitative Biology, Finance, EESS, Economics
  ['q-bio', 'Quantitative Biology'],
  ['q-bio.BM', 'Biomolecules'],
  ['q-bio.CB', 'Cell Behavior'],
  ['q-bio.GN', 'Genomics'],
  ['q-bio.MN', 'Molecular Networks'],
  ['q-bio.NC', 'Neurons & Cognition'],
  ['q-bio.OT', 'Other Quantitative Biology'],
  ['q-bio.PE', 'Populations & Evolution'],
  ['q-bio.QM', 'Quantitative Methods'],
  ['q-bio.SC', 'Subcellular Processes'],
  ['q-bio.TO', 'Tissues & Organs'],
  ['q-fin', 'Quantitative Finance'],
  ['q-fin.CP', 'Computational Finance'],
  ['q-fin.EC', 'Economics (q-fin)'],
  ['q-fin.GN', 'General Finance'],
  ['q-fin.MF', 'Mathematical Finance'],
  ['q-fin.PM', 'Portfolio Management'],
  ['q-fin.PR', 'Pricing of Securities'],
  ['q-fin.RM', 'Risk Management'],
  ['q-fin.ST', 'Statistical Finance'],
  ['q-fin.TR', 'Trading & Market Microstructure'],
  ['eess', 'Electrical Engineering & Systems Science'],
  ['eess.AS', 'Audio & Speech Processing'],
  ['eess.IV', 'Image & Video Processing'],
  ['eess.SP', 'Signal Processing'],
  ['eess.SY', 'Systems & Control (eess)'],
  ['econ', 'Economics'],
  ['econ.EM', 'Econometrics'],
  ['econ.GN', 'General Economics'],
  ['econ.TH', 'Theoretical Economics'],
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
