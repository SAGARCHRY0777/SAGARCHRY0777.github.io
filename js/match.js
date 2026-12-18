// ---------------------------------------------------------------------------
// match.js — the JD matcher.
//
// Paste a job description; it is tokenised against the technology vocabulary
// compiled out of profile.json, scored for coverage, and the gaps are named
// out loud. Nothing is claimed that is not in the profile: a term he does not
// have shows up as a GAP, never as a match. That rule is the whole point —
// it is the same rule the resume pipeline runs under.
//
// This runs entirely in the browser. No model call, no network.
// ---------------------------------------------------------------------------

import { DATA } from './data.js';
import { $, $$, clamp, escapeHtml } from './utils.js';
import { highlightVariant, RESUMES } from './render.js';
import { throwLane } from './patchbay.js';

/**
 * Terms a job description might reasonably ask for. Membership here only makes
 * a word a CANDIDATE; whether it counts as a match is decided by DATA.vocab.
 * It is the one list both sides of the score are counted over: a candidate in
 * the JD is a hit if the profile has it and a gap if not, and a word that is
 * not on it (load, schema, monitoring) is neither. Go is listed as 'golang':
 * a bare "go" is a verb.
 */
const LEXICON = [
  'kafka', 'spark', 'flink', 'hadoop', 'airflow', 'dbt', 'snowflake', 'databricks',
  'azure', 'gcp', 'sagemaker', 'vertex ai', 'bedrock', 'terraform', 'ansible',
  'mlflow', 'kubeflow', 'triton', 'tensorrt', 'cuda', 'ray', 'dask',
  'pinecone', 'weaviate', 'milvus', 'qdrant', 'elasticsearch', 'neo4j',
  'rust', 'scala', 'c++', 'java', 'spring', 'kotlin', 'graphql', 'grpc',
  'tableau', 'power bi', 'looker', 'snowpark', 'databricks',
  'opc ua', 'modbus', 'plc', 'scada', 'historian', 'mqtt', 'ignition',
  'kubernetes', 'docker', 'pytorch', 'tensorflow', 'onnx', 'fastapi', 'redis',
  'postgresql', 'mongodb', 'aws', 'langchain', 'langgraph', 'rag', 'mcp',
  'yolo', 'detectron2', 'opencv', 'lstm', 'arima', 'xgboost', 'lightgbm',
  'prometheus', 'opentelemetry', 'websockets', 'microservices', 'golang', 'python',
  'react', 'typescript', 'sql', 'nosql', 'ci/cd', 'git', 'linux',
  'anomaly detection', 'predictive maintenance', 'time series', 'forecasting',
  'computer vision', 'sensor fusion', 'lidar', 'nlp', 'transformers', 'bert',
  'prompt engineering', 'embeddings', 'vector database', 'agentic',
  'distributed systems', 'system design', 'event driven', 'pub/sub', 'streaming',
  'scikit-learn', 'pandas', 'numpy', 'keras', 'openai', 'ollama', 'chromadb',
  'asyncio', 'jwt', 'rbac', 'mysql', 'javascript', 'html', 'css', 'rest apis',
  'github actions', 'keda', 'object detection', 'segmentation', 'point cloud', 'slam',
  'feature engineering', 'transfer learning', 'reranking', 'observability',
  'autoscaling', 'model serving', 'concurrency', 'data structures',
];

// Domain signals decide which of his five resume variants to recommend.
const DOMAIN = {
  industrial: ['industrial', 'manufacturing', 'plant', 'factory', 'ot', 'iiot',
    'iot', 'scada', 'plc', 'sensor', 'telemetry', 'predictive maintenance',
    'test bed', 'engine', 'industry 4.0', 'automation', 'machine health'],
  genai: ['llm', 'genai', 'generative', 'rag', 'agent', 'agentic', 'prompt',
    'chatbot', 'langchain', 'langgraph', 'embedding', 'vector', 'mcp', 'openai'],
  cv: ['computer vision', 'perception', 'detection', 'segmentation', 'lidar',
    'camera', 'adas', 'autonomous', 'image', 'video', 'yolo', 'annotation'],
  mlops: ['mlops', 'platform', 'serving', 'inference', 'kubernetes', 'deploy', 'deployment',
    'observability', 'autoscaling', 'latency', 'throughput', 'ci/cd', 'sre'],
  backend: ['backend', 'api', 'microservice', 'distributed',
    'event driven', 'scalable', 'scalability', 'concurrency', 'golang', 'database',
    'queue', 'broker'],
};
// each entry is matched as a whole word by has() below, plural and compact
// spelling included ("engines", "testbed"), so neither is listed twice.

const VARIANT_LABEL = {
  industrial: 'INDUSTRIAL — IT-OT & sensor-fault detection',
  genai: 'GENAI — RAG & agentic systems',
  cv: 'CV — perception & ADAS',
  mlops: 'MLOPS — platform & model serving',
  backend: 'BACKEND — distributed systems',
  master: 'MASTER — general AI engineer',
};

// Hyphens are collapsed to spaces on BOTH sides, so a job description asking
// for "time series" matches a profile that says "time-series".
const pdfFor = (key) =>
  (RESUMES.find((v) => v.key === key) || RESUMES[0]).file;

const norm = (s) => s.toLowerCase()
  .replace(/[^a-z0-9+#./ -]/g, ' ')
  .replace(/-/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();

// normalised lookup: term -> where it is evidenced in the profile
const VOCAB = new Map();
for (const [term, where] of Object.entries(DATA.vocab)) {
  const k = norm(term);
  if (k.length > 1) VOCAB.set(k, where);
}
const ALIASES = new Map(
  Object.entries(DATA.aliases || {}).map(([a, r]) => [norm(a), r ? norm(r) : ''])
);
const TECH = new Set(LEXICON.map(norm));
// each bullet's weight and own tags; a fact also carries its system's tags,
// so on its own it cannot say which bullets are really about a domain
const POINT = new Map(DATA.systems.flatMap((s) => s.points.map((p) => [p.t, p])));

/**
 * Does `text` contain `term` as a whole phrase? Its plural counts ("PLCs",
 * "historians"), and so does its compact spelling ("OPCUA", "PowerBI",
 * "CPP" for c++).
 */
function has(text, term) {
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const compact = term.replace(/ /g, '').replace(/\+/g, 'p');
  return new RegExp(`(^|[^a-z0-9])(${esc(term)}|${esc(compact)})(e?s)?([^a-z0-9]|$)`, 'i').test(text);
}

export function scoreJD(raw) {
  const text = norm(raw);
  if (text.length < 30) return null;

  // ---- 1. every profile term the JD mentions, by any spelling ------------ #
  const found = new Map();
  for (const [term, where] of VOCAB) {
    if (has(text, term)) found.set(term, where);
  }
  // aliases: a JD saying "k8s" is asking for kubernetes. A spelling that is
  // itself a candidate ("sql", "pub/sub") is counted under its own name.
  for (const [alias, real] of ALIASES) {
    if (real && VOCAB.has(real) && has(text, alias)) {
      found.set(TECH.has(alias) ? alias : real, VOCAB.get(real));
    }
  }

  // ---- 2. each candidate the JD asks for is a hit or a gap ---------------- #
  const hits = new Map();
  const gaps = [];
  for (const raw of LEXICON) {
    const term = norm(raw);
    if (found.has(term)) { hits.set(term, found.get(term)); continue; }
    if (!has(text, term)) continue;
    // inside a longer phrase he matched: "lidar" in "lidar camera sensor fusion"
    const longer = [...found.keys()].find((f) => has(f, term));
    if (longer) hits.set(term, found.get(longer));
    else if (!gaps.includes(raw)) gaps.push(raw);
  }

  // ---- 3. domain read ---------------------------------------------------- #
  // whole words (plural allowed): 'ot' must not match 'other',
  // 'engine' must not match 'engineer', 'prompt' must not match 'promptly'
  const domainHit = (w) => has(text, norm(w));
  const domainScore = {};
  for (const [key, words] of Object.entries(DOMAIN)) {
    domainScore[key] = words.reduce((n, w) => n + (domainHit(w) ? 1 : 0), 0);
  }
  const ranked = Object.entries(domainScore).sort((a, b) => b[1] - a[1]);
  const best = ranked[0];
  // a clear winner only: ties or weak signals fall back to the master resume
  const variant = best[1] >= 2 && best[1] > (ranked[1]?.[1] ?? 0) ? best[0] : 'master';

  // ---- 4. coverage ------------------------------------------------------- #
  const h = hits.size;
  const g = gaps.length;
  const coverage = h + g === 0 ? 0 : h / (h + g);
  // depth bonus: a JD he matches on many distinct terms is a better fit than
  // one he matches on three, even at the same ratio.
  const depth = clamp(h / 14);
  const score = Math.round(clamp(coverage * 0.72 + depth * 0.28) * 100);

  // ---- 5. evidence: his strongest bullets in the JD's domain ------------- #
  // by weight, then bullets tagged with the domain themselves before ones
  // that only inherit it from their system
  const tag = variant === 'master' ? 'industrial' : variant;
  const weight = (f) => POINT.get(f.t)?.w ?? 0;
  const own = (f) => (POINT.get(f.t)?.tags.includes(tag) ? 1 : 0);
  const evidence = DATA.facts
    .filter((f) => f.tags.includes(tag))
    .sort((a, b) => weight(b) - weight(a) || own(b) - own(a))
    .slice(0, 3)
    .map((f) => f.t);

  return {
    score,
    // candidates found at all. 0 means the JD asks only for things the lexicon
    // does not know (Oracle, Angular ...), so 0/100 and "no gaps" would both lie.
    recognised: h + g,
    variant,
    variantLabel: VARIANT_LABEL[variant],
    hits: [...hits.entries()].sort((a, b) => b[1].length - a[1].length),
    gaps,
    domainScore,
    evidence,
  };
}

// ---------------------------------------------------------------------------
export function initMatch() {
  const input = $('[data-jd-input]');
  const run   = $('[data-jd-run]');
  const out   = $('[data-jd-out]');
  const clear = $('[data-jd-clear]');
  if (!input || !out) return;

  const idle = `<p class="dim mono">Paste a job description and press ANALYSE. Everything is computed locally in this tab.</p>`;
  out.innerHTML = idle;

  function paint(r) {
    if (!r) {
      out.innerHTML = `<p class="dim mono">Not enough text to score. Paste the full description.</p>`;
      return;
    }
    if (!r.recognised) {
      out.innerHTML = `<p class="dim mono">No technologies this matcher recognises were found in the
        description, so there is nothing to score. It knows ${TECH.size} terms; anything
        else the job asks for (Oracle, Angular ...) can count as neither a match nor a gap.</p>`;
      return;
    }

    out.innerHTML = `
      <div class="gauge">
        <span class="gauge__v" data-count>0</span>
        <span class="label">/ 100 coverage</span>
        <span class="gauge__bar"><i></i></span>
      </div>

      <div class="kv">
        <div class="kv__row">
          <span class="label">Resume</span>
          <span class="stack" style="gap:var(--s-3)">
            <span class="mono">${escapeHtml(r.variantLabel)}</span>
            <a class="btn btn--primary" style="align-self:start"
               href="assets/docs/${escapeHtml(pdfFor(r.variant))}" download data-magnet>
              <span class="btn__dot"></span><span>Download this variant</span>
            </a>
          </span>
        </div>
        <div class="kv__row">
          <span class="label">Matched</span>
          <span class="sys__tags">${
            r.hits.length
              ? r.hits.slice(0, 26).map(([t]) => `<span class="tag is-hit">${escapeHtml(t)}</span>`).join('')
              : '<span class="dim mono">no vocabulary overlap found</span>'
          }</span>
        </div>
        <div class="kv__row">
          <span class="label">Gaps</span>
          <span class="sys__tags">${
            r.gaps.length
              ? r.gaps.map((t) => `<span class="tag">${escapeHtml(t)}</span>`).join('')
              : '<span class="mono" style="color:var(--nominal)">none detected in this description</span>'
          }</span>
        </div>
        <div class="kv__row">
          <span class="label">Evidence</span>
          <span class="stack" style="gap:var(--s-2)">${
            r.evidence.map((e) => `<span class="mono dim">— ${escapeHtml(e)}</span>`).join('')
          }</span>
        </div>
      </div>

      <p class="note" style="margin-top:var(--s-5)">
        Gaps are printed, not hidden. Anything listed on the right is a term the
        job asks for that is not in the profile — it never gets written onto a
        resume to make the number look better.
      </p>`;

    highlightVariant(r.variant);
    if (r.variant !== 'master') throwLane(r.variant);

    // animate the gauge
    const bar = out.querySelector('.gauge__bar i');
    const num = out.querySelector('[data-count]');
    requestAnimationFrame(() => { bar.style.transform = `scaleX(${(r.score / 100).toFixed(3)})`; });

    const t0 = performance.now();
    const tick = (now) => {
      const p = clamp((now - t0) / 1100);
      const eased = 1 - Math.pow(1 - p, 4);
      num.textContent = Math.round(r.score * eased);
      if (p < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  run?.addEventListener('click', () => paint(scoreJD(input.value)));
  clear?.addEventListener('click', () => { input.value = ''; out.innerHTML = idle; });

  input.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') paint(scoreJD(input.value));
  });

  // sample JDs so the console is never empty on a first visit
  $$('[data-jd-sample]').forEach((btn) => {
    btn.addEventListener('click', () => {
      input.value = SAMPLES[btn.dataset.jdSample] || '';
      paint(scoreJD(input.value));
      input.scrollTop = 0;
    });
  });
}

const SAMPLES = {
  industrial: `Senior AI Engineer — Industrial Analytics
We are building the predictive maintenance platform for our manufacturing plants.
You will design IT-OT data pipelines that ingest high-frequency sensor and telemetry
data from PLCs and historians over MQTT and OPC UA, build time series anomaly
detection and forecasting models (LSTM), and deploy them with Docker and Kubernetes.
Experience with Python, FastAPI, PostgreSQL, streaming architectures, event driven
pub/sub, Kafka and observability (Prometheus) required. Industry 4.0 / IIoT
background strongly preferred. Exposure to RAG or LLM assistants over maintenance
reports is a plus.`,

  genai: `AI Engineer — Generative AI Platform
Own our RAG and agentic stack end to end. Design chunking and embedding strategies,
build retrieval with reranking over a vector database, and ship tool-using agents with
LangChain / LangGraph and MCP. Serve LLMs, evaluate prompts, and deploy on Kubernetes
with CI/CD. Python, FastAPI, Redis, PostgreSQL, Docker. Familiarity with Pinecone or
Weaviate and with Azure OpenAI is a plus.`,

  cv: `Computer Vision Engineer — ADAS Perception
Build perception for autonomous driving: 2D and 3D object detection, LiDAR and camera
sensor fusion, calibration, and segmentation. Strong PyTorch, YOLO, Detectron2, OpenCV.
Experience with KITTI-style datasets, annotation pipelines, monocular depth, and
deploying models with TensorRT or ONNX. C++ experience a plus.`,
};
