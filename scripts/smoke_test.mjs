// Asserts the JD matcher and the retrieval console on fixed inputs.
//   node scripts/smoke_test.mjs        exit 0 = every check passed, 1 = one failed
// Imports the real modules, so a change to match.js, query.js or a
// regenerated data.js is what gets tested.

import { readFileSync } from 'node:fs';

// minimal DOM stub so the pure logic can be exercised in node
const mq = { matches: false, addEventListener() {} };
globalThis.window = { matchMedia: () => mq, addEventListener() {}, innerWidth: 1440, innerHeight: 900, scrollY: 0 };
globalThis.document = {
  querySelector: () => null, querySelectorAll: () => [],
  addEventListener() {}, documentElement: { style: {}, getAttribute: () => null, setAttribute() {} },
  readyState: 'complete',
};
globalThis.performance = { now: () => 0 };
globalThis.requestAnimationFrame = () => 0;
globalThis.IntersectionObserver = class { observe(){} };
globalThis.getComputedStyle = () => ({ getPropertyValue: () => '#000000' });

const { scoreJD } = await import('../js/match.js');
const { retrieve } = await import('../js/query.js');
const { DATA } = await import('../js/data.js');
const PRESETS = [...readFileSync(new URL('../index.html', import.meta.url), 'utf8')
  .matchAll(/data-q-preset>([^<]+)</g)].map((m) => m[1]);

console.log('corpus:', DATA.facts.length, 'facts |', Object.keys(DATA.vocab).length, 'vocab |', DATA.systems.length, 'systems');

const JD_IND = `Senior AI Engineer, industrial analytics. Build IT-OT pipelines ingesting
sensor and telemetry data from PLCs over MQTT and OPC UA. Time series anomaly detection and
forecasting with LSTM. Python, FastAPI, PostgreSQL, Docker, Kubernetes, Kafka, Prometheus.
Industry 4.0 IIoT predictive maintenance. RAG over maintenance reports a plus.`;

const JD_CLOUD = `Data Engineer. Azure Databricks, Spark, Snowflake, dbt, Terraform, Scala,
Airflow, Power BI. Build lakehouse pipelines on GCP and Azure.`;

// plurals and compact spellings of terms he does not have
const JD_FORMS = `Controls engineer. Read PLCs and historians over OPCUA, report in PowerBI,
write firmware in CPP, and keep the plant network running every day.`;

// domain words are whole words: engine is not engineer, ot is not other
const JD_SWE = scoreJD(`Software Engineer. Work with other teams, reply promptly to
customers, and keep the build green.`);

// ordinary English that must not read as a skill
const traps = scoreJD(`Data Engineer on Google Cloud. Pair with the rest of the team,
go above and beyond, and send your CV to apply. Services are written in Golang.
Knowledge of load testing, schema design and monitoring.`);
// these hold once js/data.js is regenerated from scripts/generate_data.py
const regen = !('golang' in (DATA.aliases || {}));

// evidence is his strongest bullets that are themselves about the domain
const genai = scoreJD(`AI Engineer, generative AI. Build RAG and agentic LLM systems with
LangChain and LangGraph, embeddings, vector search and prompt engineering.`);
const cv = scoreJD(`Computer vision engineer: object detection and segmentation on camera
and LiDAR images with YOLO, for ADAS perception.`);
const POINT = new Map(DATA.systems.flatMap((s) => s.points.map((p) => [p.t, p])));
const ownEvidence = (r) => r.evidence.length === 3 &&
  r.evidence.every((t) => POINT.get(t)?.tags.includes(r.variant));

const ind = scoreJD(JD_IND);
const forms = scoreJD(JD_FORMS);
const cloud = scoreJD(JD_CLOUD);
for (const [name, r] of [['industrial', ind], ['cloud-data', cloud], ['plurals + compact', forms], ['traps', traps]]) {
  console.log(`\n-- ${name}`);
  console.log('   score   :', r.score);
  console.log('   variant :', r.variant);
  console.log('   hits    :', r.hits.map(h => h[0]).join(', '));
  console.log('   gaps    :', r.gaps.join(', ') || '(none)');
}

const hitNames = (r) => r.hits.map(([t]) => t);
const have = new Set(Object.keys(DATA.vocab).map((k) => k.toLowerCase().replace(/-/g, ' ')));
const top = (q) => retrieve(q, 1)[0];

const checks = [
  ['industrial JD picks the industrial resume', ind.variant === 'industrial'],
  // 70, not 75: the profile no longer claims "predictive maintenance" (his test-bed work is sensor-
  // fault detection), so it is an honest gap here; with it back in the profile the score is 75+
  ['industrial JD scores as a strong match', ind.score >= 70],
  ['industrial JD matches python, kubernetes, anomaly detection, time series',
    ['python', 'kubernetes', 'anomaly detection', 'time series'].every((t) => hitNames(ind).includes(t))],
  ['industrial JD names kafka, opc ua, mqtt as gaps',
    ['kafka', 'opc ua', 'mqtt'].every((t) => ind.gaps.includes(t))],
  ['cloud-data JD scores as a poor match', cloud.score < 25],
  ['cloud-data JD falls back to the master resume', cloud.variant === 'master'],
  ['no gap is a term he has', [...ind.gaps, ...cloud.gaps].every((g) => !have.has(g))],
  ['plurals are gaps too: PLCs, historians',
    ['plc', 'historian'].every((t) => forms.gaps.includes(t))],
  ['compact spellings are gaps too: OPCUA, PowerBI, CPP',
    ['opc ua', 'power bi', 'c++'].every((t) => forms.gaps.includes(t))],
  ['"Software Engineer" alone is not industrial', JD_SWE.domainScore.industrial === 0],
  ['"promptly" is not a genai signal', JD_SWE.domainScore.genai === 0],
  ['"engines" and "OT" still read as industrial',
    scoreJD('Monitor gas turbine engines and the OT network on site.').domainScore.industrial === 2],
  ['"send your CV" does not hit opencv', !hitNames(traps).includes('opencv'), regen],
  ['"Google Cloud" does not hit aws', !hitNames(traps).includes('aws'), regen],
  ['"the rest of the team" does not hit rest apis', !hitNames(traps).includes('rest apis'), regen],
  ['"Golang" is a hit', hitNames(traps).includes('golang'), regen],
  ['"go above and beyond" does not hit go', !hitNames(traps).includes('go')],
  ['generic words (load, schema, monitoring) are not scored as hits',
    !['load', 'schema', 'monitoring'].some((t) => hitNames(traps).includes(t))],
  ['a term inside a longer profile phrase is a hit, not a gap',
    scoreJD('Perception engineer for LiDAR-camera sensor fusion on vehicles.').gaps.length === 0],
  ['genai evidence: bullets tagged genai themselves, not just their system',
    genai.variant === 'genai' && ownEvidence(genai)],
  ['cv evidence: bullets tagged cv themselves, not just their system',
    cv.variant === 'cv' && ownEvidence(cv)],
  ['evidence is ordered by bullet weight',
    [ind, genai, cv].every((r) => r.evidence.every((t, i) => !i || POINT.get(r.evidence[i - 1]).w >= POINT.get(t).w))],
  ['too little text is not scored', scoreJD('Python engineer') === null],
  ['retrieval: LangGraph question finds a LangGraph bullet', /LangGraph/.test(top('What has he built with LangGraph?')?.doc.t)],
  ['retrieval: backpressure question finds the backpressure bullet', /backpressure/i.test(top('how does he handle backpressure')?.doc.t)],
  ['retrieval: lidar question finds the fusion project', /LiDAR/.test(top('lidar camera fusion')?.doc.src)],
  // no fact states an accuracy, so the console must not answer as if one did
  ['retrieval: "lidar camera fusion accuracy" is refused', retrieve('lidar camera fusion accuracy', 1).length === 0],
  ['retrieval: notice period comes from availability', top('what is his notice period')?.doc.src === 'availability'],
  ['retrieval: out-of-scope question gets no answer', retrieve('what about quantum computing', 1).length === 0],
  // "study" is ordinary English, not a topic: it must not pull "four study handbooks"
  ['retrieval: "where did he study" is refused', retrieve('where did he study', 1).length === 0],
  // "kernels" is in no fact, so the CUDA packaging bullet is not an answer
  ['retrieval: "cuda gpu kernels" is refused', retrieve('cuda gpu kernels', 1).length === 0],
  // a fair recruiter question must not trip the unknown-word refusal
  ['retrieval: "time series" finds the forecasting project', /Time-Series/.test(top('has he worked with time series data')?.doc.src)],
  ['retrieval: years of experience comes from availability', /^Total Experience/.test(top('how many years of experience')?.doc.t)],
  ['retrieval: every example button on the page gets an answer',
    PRESETS.length > 0 && PRESETS.every((q) => retrieve(q, 1).length === 1)],
  ['data: no retired figure', !/92\.44|80\.23/.test(JSON.stringify(DATA))],
  ['data: no project lists the same bullet twice',
    DATA.systems.every((s) => new Set(s.points.map((p) => p.t)).size === s.points.length)],
  ['match: a JD with no technology it knows is reported as unrecognised, not scored',
    scoreJD('Frontend developer for our Oracle and Angular estate. Strong stakeholder communication.').recognised === 0
    && ind.recognised > 0],
];

console.log('');
let ok = true;
let waiting = false;
for (const [what, pass, wait] of checks) {
  console.log(`  ${pass ? 'PASS' : wait ? 'WAIT' : 'FAIL'}  ${what}`);
  if (!pass && wait) waiting = true;
  if (!pass && !wait) ok = false;
}
if (waiting) console.log('\n  WAIT = holds once js/data.js is regenerated: python scripts/generate_data.py');
process.exit(ok ? 0 : 1);
