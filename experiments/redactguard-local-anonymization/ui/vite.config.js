import { promises as fs } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { summarizeCapabilitySuite } from "./src/v2/capabilitySummary.js";
import { evidence as presentationEvidence } from "./src/presentation/evidence.js";
import { projectMeasuredRun, projectResearchCase } from "./src/presentation/measured-evidence.js";
import { selectResearchCohorts, verifyResearchRow, CASE_PLAN } from "./src/presentation/research-evidence.js";
import { resolveBundledDatasetSource, indexBenchmarkTexts, canCompareOverviewDocuments } from "./src/v2/datasetText.js";

const UI_ROOT = path.dirname(fileURLToPath(import.meta.url));
const RESULTS_ROOT = path.resolve(UI_ROOT, "../results");
const SUITE_CONTAINERS = ["suite", "suites"];
const RESERVED_JSONL = new Set(["history.jsonl"]);
const CURRENT_SCHEMA = "redactguard-evaluation-v3";

async function readJson(filePath, fallback = null) {
  try {
    return JSON.parse(await fs.readFile(filePath, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") return fallback;
    throw error;
  }
}

async function readJsonLines(filePath) {
  try {
    const body = await fs.readFile(filePath, "utf8");
    const rows = [];
    for (const line of body.split("\n")) {
      if (!line.trim()) continue;
      try {
        rows.push(JSON.parse(line));
      } catch {
        // A process interrupted mid-write can leave one truncated trailing line.
        // Preserve all complete JSONL evidence written before it.
      }
    }
    return rows;
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
}

async function listEntries(directory) {
  try {
    return await fs.readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
}

async function listDirectories(directory) {
  const entries = await listEntries(directory);
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
}

async function listModelJsonlFiles(directory) {
  const entries = await listEntries(directory);
  return entries
    .filter(
      (entry) =>
        entry.isFile() &&
        entry.name.endsWith(".jsonl") &&
        !RESERVED_JSONL.has(entry.name),
    )
    .map((entry) => entry.name);
}

function resultKey(directory) {
  return path.relative(RESULTS_ROOT, directory).split(path.sep).join("/");
}

function parseRunDate(name) {
  const match = name.match(/^(\d{8})T(\d{6})Z/);
  if (!match) return null;
  const [, day, clock] = match;
  const iso =
    `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6, 8)}T` +
    `${clock.slice(0, 2)}:${clock.slice(2, 4)}:${clock.slice(4, 6)}Z`;
  return Number.isNaN(Date.parse(iso)) ? null : iso;
}

function ratio(numerator, denominator, empty = 0) {
  return denominator ? numerator / denominator : empty;
}

function percentile(values, q) {
  if (!values.length) return null;
  const ordered = [...values].sort((a, b) => a - b);
  const index = (ordered.length - 1) * q;
  const low = Math.floor(index);
  const high = Math.min(low + 1, ordered.length - 1);
  const fraction = index - low;
  return ordered[low] * (1 - fraction) + ordered[high] * fraction;
}

function aggregatePartial(rows) {
  if (!rows.length) return null;

  const isV3 = rows.some(
    (row) =>
      Object.prototype.hasOwnProperty.call(row, "inference_status") ||
      Object.prototype.hasOwnProperty.call(row, "quality_available"),
  );
  const validRows = rows.filter((row) => row.valid);
  const qualityRows = isV3 ? validRows : rows;
  const sum = (source, key) =>
    source.reduce((total, row) => total + Number(row[key] ?? 0), 0);

  const tp = sum(qualityRows, "tp");
  const fp = sum(qualityRows, "fp");
  const fn = sum(qualityRows, "fn");
  const exactTp = sum(qualityRows, "exact_tp");
  const qualityGoldCount = sum(qualityRows, "gold_count");
  const totalGoldCount = sum(rows, "gold_count");
  const predictedCount = sum(qualityRows, "predicted_count");
  const qualityGoldChars = sum(qualityRows, "gold_chars");
  const leakedChars = sum(qualityRows, "leaked_chars");
  const overredactedChars = sum(qualityRows, "overredacted_chars");
  const nonPiiChars = sum(qualityRows, "non_pii_chars");
  const qualityAvailable = !isV3 || validRows.length > 0;
  const recall = qualityAvailable ? ratio(tp, tp + fn, 1) : null;
  const precision = qualityAvailable
    ? ratio(tp, tp + fp, isV3 ? null : 1)
    : null;
  const spanF1 =
    precision === null || recall === null
      ? null
      : precision + recall
        ? (2 * precision * recall) / (precision + recall)
        : 0;

  const systemTp = isV3 ? sum(rows, "system_tp") : tp;
  const systemFp = isV3 ? sum(rows, "system_fp") : fp;
  const systemFn = isV3 ? sum(rows, "system_fn") : fn;
  const systemGoldChars = sum(rows, "gold_chars");
  const systemLeakedChars = isV3 ? sum(rows, "system_leaked_chars") : leakedChars;
  const systemRecall = ratio(systemTp, systemTp + systemFn, 1);
  const systemLeakage = ratio(systemLeakedChars, systemGoldChars);

  const byTypeCounters = new Map();
  for (const row of qualityRows) {
    for (const [piiType, values] of Object.entries(row.by_type ?? {})) {
      const current = byTypeCounters.get(piiType) ?? {
        gold_count: 0,
        predicted_count: 0,
        tp: 0,
        exact_tp: 0,
        overlap_tp: 0,
        fp: 0,
        fn: 0,
        gold_chars: 0,
        leaked_chars: 0,
      };
      for (const key of Object.keys(current)) {
        current[key] += Number(values[key] ?? 0);
      }
      byTypeCounters.set(piiType, current);
    }
  }

  const byType = {};
  for (const [piiType, counts] of [...byTypeCounters.entries()].sort()) {
    const typeRecall = ratio(counts.tp, counts.tp + counts.fn, 1);
    const typePrecision = ratio(
      counts.tp,
      counts.tp + counts.fp,
      isV3 ? null : 1,
    );
    byType[piiType] = {
      ...counts,
      pii_recall: typeRecall,
      precision: typePrecision,
      span_f1:
        typePrecision === null
          ? null
          : typePrecision + typeRecall
            ? (2 * typePrecision * typeRecall) / (typePrecision + typeRecall)
            : 0,
      exact_match_recall: ratio(counts.exact_tp, counts.gold_count, 1),
      leakage_rate: ratio(counts.leaked_chars, counts.gold_chars),
    };
  }

  const failures = rows
    .filter(
      (row) =>
        !row.valid ||
        Number(row.fn ?? 0) ||
        Number(row.fp ?? 0) ||
        Number(row.leaked_chars ?? 0) ||
        Number(row.overredacted_chars ?? 0) ||
        Number(row.unresolved_item_count ?? 0) ||
        row.error,
    )
    .map((row) => ({
      case_id: row.case_id,
      profile: row.profile,
      quality_available: isV3 ? Boolean(row.valid) : true,
      inference_status: row.inference_status ?? (row.valid ? "success" : "legacy_failure"),
      error_type: row.error_type ?? null,
      pii_recall: row.valid || !isV3 ? row.pii_recall : null,
      precision: row.valid || !isV3 ? row.precision : null,
      leakage_rate: row.valid || !isV3 ? row.leakage_rate : null,
      system_pii_recall: row.system_pii_recall ?? row.pii_recall,
      system_leakage_rate: row.system_leakage_rate ?? row.leakage_rate,
      over_redaction_rate: row.over_redaction_rate,
      fn: row.valid || !isV3 ? row.fn : 0,
      fp: row.valid || !isV3 ? row.fp : 0,
      system_fn: row.system_fn ?? row.fn ?? 0,
      inference_failures: row.valid ? 0 : 1,
      unresolved_item_count: row.unresolved_item_count ?? 0,
      false_negatives: row.valid || !isV3 ? row.false_negatives ?? [] : [],
      false_positives: row.valid || !isV3 ? row.false_positives ?? [] : [],
      error: row.error ?? null,
    }));

  const latencies = validRows
    .map((row) => Number(row.latency_ms))
    .filter((value) => Number.isFinite(value));
  const rawItems = sum(validRows, "raw_item_count");
  const resolvedItems = sum(validRows, "resolved_item_count");
  const unresolvedItems = sum(validRows, "unresolved_item_count");
  const statuses = {};
  for (const row of rows) {
    const status = row.inference_status ?? (row.valid ? "success" : "legacy_failure");
    statuses[status] = (statuses[status] ?? 0) + 1;
  }

  const micro = {
    status: isV3 && !validRows.length ? "no_valid_inference" : "ok",
    quality_available: qualityAvailable,
    cases: rows.length,
    evaluated_cases: isV3 ? validRows.length : rows.length,
    inference_failures: rows.length - validRows.length,
    inference_success_rate: ratio(validRows.length, rows.length),
    evaluated_case_coverage: isV3 ? ratio(validRows.length, rows.length) : 1,
    valid_output_rate: ratio(validRows.length, rows.length),
    contract_valid_rate: ratio(validRows.length, rows.length),
    truncation_rate: ratio(statuses.truncated_output ?? 0, rows.length),
    inference_statuses: statuses,
    gold_count: totalGoldCount,
    quality_gold_count: qualityGoldCount,
    predicted_count: predictedCount,
    raw_item_count: rawItems,
    resolved_item_count: resolvedItems,
    unresolved_item_count: unresolvedItems,
    span_resolution_rate: rawItems ? resolvedItems / rawItems : qualityAvailable ? 1 : null,
    tp,
    exact_tp: exactTp,
    fp,
    fn,
    pii_recall: recall,
    precision,
    span_f1: spanF1,
    exact_match_recall: qualityAvailable
      ? ratio(exactTp, qualityGoldCount, 1)
      : null,
    leakage_rate: qualityAvailable
      ? ratio(leakedChars, qualityGoldChars)
      : null,
    zero_leak_document_rate: qualityAvailable
      ? ratio(
          qualityRows.filter((row) => Boolean(row.zero_leak)).length,
          qualityRows.length,
        )
      : null,
    over_redaction_rate: qualityAvailable
      ? ratio(overredactedChars, nonPiiChars)
      : null,
    leaked_chars: leakedChars,
    gold_chars: qualityGoldChars,
    overredacted_chars: overredactedChars,
    non_pii_chars: nonPiiChars,
    latency_p50_ms: percentile(latencies, 0.5),
    latency_p95_ms: percentile(latencies, 0.95),
    latency_p99_ms: percentile(latencies, 0.99),
    failures: rows.length - validRows.length,
    system_tp: systemTp,
    system_fp: systemFp,
    system_fn: systemFn,
    system_pii_recall: systemRecall,
    system_leakage_rate: systemLeakage,
    system_zero_leak_document_rate: ratio(
      rows.filter(
        (row) =>
          row.valid &&
          Number(row.system_fn ?? row.fn ?? 0) === 0 &&
          Number(row.system_leaked_chars ?? row.leaked_chars ?? 0) === 0,
      ).length,
      rows.length,
    ),
  };

  const byDocument = {};
  for (const row of rows) {
    if (!row.case_id) continue;
    byDocument[row.case_id] = {
      cases: 1,
      valid_output_rate: row.valid ? 1 : 0,
      gold_count: row.gold_count ?? 0,
      predicted_count: row.predicted_count ?? 0,
      tp: row.tp ?? 0,
      exact_tp: row.exact_tp ?? 0,
      fp: row.fp ?? 0,
      fn: row.fn ?? 0,
      pii_recall: row.pii_recall ?? ratio(row.tp, (row.tp ?? 0) + (row.fn ?? 0), 1),
      precision: row.precision ?? ratio(row.tp, (row.tp ?? 0) + (row.fp ?? 0), 1),
      span_f1: row.span_f1 ?? 0,
      exact_match_recall: row.exact_match_recall ?? 0,
      leakage_rate: row.leakage_rate ?? ratio(row.leaked_chars, row.gold_chars),
      zero_leak_document_rate: row.zero_leak ? 1 : 0,
      over_redaction_rate: row.over_redaction_rate ?? 0,
      leaked_chars: row.leaked_chars ?? 0,
      gold_chars: row.gold_chars ?? 0,
      overredacted_chars: row.overredacted_chars ?? 0,
      latency_p50_ms: row.latency_ms ?? null,
      latency_p95_ms: row.latency_ms ?? null,
      profile: row.profile ?? null,
      tags: row.tags ?? [],
      false_negatives: row.false_negatives ?? [],
      false_positives: row.false_positives ?? [],
    };
  }

  return {
    ...micro,
    evaluation_schema: isV3
      ? `${CURRENT_SCHEMA}-partial`
      : "redactguard-evaluation-v2-partial",
    micro,
    macro: {},
    by_type: byType,
    by_profile: {},
    by_document: byDocument,
    dataset_balance: {},
    failure_analysis: failures,
  };
}

async function readPartialEvidence(directory) {
  const files = await listModelJsonlFiles(directory);
  const byModel = {};
  const completedCasesByModel = {};
  const schemaByModel = {};

  for (const file of files) {
    const entries = await readJsonLines(path.join(directory, file));
    const scoredRows = entries
      .map((entry) => entry?.score ?? null)
      .filter(Boolean);
    if (!scoredRows.length) continue;

    const model =
      scoredRows.find((row) => row.model)?.model ??
      entries.find((entry) => entry?.result?.model)?.result?.model ??
      file.replace(/\.jsonl$/, "");

    byModel[model] = scoredRows;
    completedCasesByModel[model] = scoredRows.length;
    schemaByModel[model] = scoredRows.some(
      (row) =>
        Object.prototype.hasOwnProperty.call(row, "inference_status") ||
        Object.prototype.hasOwnProperty.call(row, "quality_available"),
    )
      ? `${CURRENT_SCHEMA}-partial`
      : "redactguard-evaluation-v2-partial";
  }

  return { byModel, completedCasesByModel, schemaByModel };
}

async function summarizeRun(directory, metadata = {}) {
  const manifest = await readJson(path.join(directory, "manifest.json"));
  const metrics = await readJson(path.join(directory, "metrics.json"));
  const complete = Boolean(manifest && metrics);
  const partial = complete
    ? { byModel: {}, completedCasesByModel: {}, schemaByModel: {} }
    : await readPartialEvidence(directory);
  const partialModels = Object.keys(partial.byModel);

  if (!manifest && !metrics && !partialModels.length) return null;

  const key = resultKey(directory);
  const models = Array.isArray(manifest?.models)
    ? manifest.models
    : metrics
      ? Object.keys(metrics)
      : partialModels;

  const evaluationSchema =
    manifest?.evaluation_schema ??
    partial.schemaByModel?.[partialModels[0]] ??
    null;
  const legacy = !String(evaluationSchema ?? "").startsWith(CURRENT_SCHEMA);

  return {
    key,
    runId: manifest?.run_id ?? path.basename(directory),
    createdAt: manifest?.created_at ?? parseRunDate(path.basename(directory)),
    kind: manifest?.kind ?? metadata.kind ?? "quality",
    dataset: manifest?.dataset ?? manifest?.dataset_id ?? null,
    cases:
      manifest?.cases ??
      Math.max(0, ...Object.values(partial.completedCasesByModel)),
    models,
    source: metadata.source ?? "run",
    suiteId: metadata.suiteId ?? null,
    pairedLatencyKey: metadata.pairedLatencyKey ?? null,
    status: complete ? "complete" : "incomplete",
    completedCasesByModel: partial.completedCasesByModel,
    evaluationSchema,
    contractVersion: manifest?.redactguard_contract?.version ?? null,
    legacy,
  };
}

async function discoverRuns() {
  const runs = [];
  const rootDirectories = await listDirectories(RESULTS_ROOT);

  for (const name of rootDirectories) {
    if (SUITE_CONTAINERS.includes(name) || name.endsWith(".backup") || name.startsWith(".")) continue;
    const run = await summarizeRun(path.join(RESULTS_ROOT, name), { source: "run" });
    if (run) runs.push(run);
  }

  for (const containerName of SUITE_CONTAINERS) {
    const container = path.join(RESULTS_ROOT, containerName);
    const suiteIds = await listDirectories(container);

    for (const suiteId of suiteIds) {
      const suiteRoot = path.join(container, suiteId);
      const qualityDir = path.join(suiteRoot, "quality");
      const latencyDir = path.join(suiteRoot, "latency");

      const latency = await summarizeRun(latencyDir, {
        kind: "latency",
        source: "suite-latency",
        suiteId,
      });

      const quality = await summarizeRun(qualityDir, {
        kind: "quality",
        source: "suite",
        suiteId,
        pairedLatencyKey: latency?.key ?? null,
      });

      if (quality) runs.push(quality);
      else if (latency) runs.push(latency);
    }
  }

  return runs.sort((left, right) => {
    const leftTime = Date.parse(left.createdAt ?? "") || 0;
    const rightTime = Date.parse(right.createdAt ?? "") || 0;
    if (leftTime !== rightTime) return rightTime - leftTime;
    return right.key.localeCompare(left.key);
  });
}

// Dataset-level capability reports are read-only and summary-only: the
// response cannot expose document texts, annotation values or original files.
// Hash only a normalized evidence identity. Never return gold PII or model
// completions to the capability dashboard. A missing hash is "unverified",
// NOT proof that two independently executed suites had identical inputs.
function capabilityInputFingerprints(rows, models) {
  const byModel=new Map(models.map(id=>[id, []]));
  for(const row of rows??[]){
    const id=row?.model;
    if(!byModel.has(id))continue;
    const hash=row?.semantic_content_sha256;
    if(typeof hash!=="string" || !/^[0-9a-f]{64}$/i.test(hash))continue;
    byModel.get(id).push([String(row.case_id??""),hash,row.gold_count??null]);
  }
  const out={};
  for(const [model, cases] of byModel){
    // We need every scored case, not just a subset of the available hashes.
    const scored=(rows??[]).filter(x=>x?.model===model).length;
    if(!scored || cases.length!==scored || cases.some(x=>!x[0]))continue;
    cases.sort((a,b)=>a[0].localeCompare(b[0]));
    out[model]=createHash("sha256").update(JSON.stringify(cases)).digest("hex");
  }
  return out;
}

// Only measurements from the *same managed suite* and an explicitly
// cache-disabled runtime can enter the efficiency frontier. Never infer
// CPU/GPU equivalence or recombine a latency-only run with another suite.
async function pairedCapabilityLatency(qualityRoot, status, qualityManifest, models) {
  if (status?.quality_only || status?.inference_cache_max_entries !== 0) return {};
  const latencyRoot=path.join(path.dirname(qualityRoot),"latency");
  const [manifest,metrics]=await Promise.all([
    readJson(path.join(latencyRoot,"manifest.json")),
    readJson(path.join(latencyRoot,"metrics.json")),
  ]);
  if (manifest?.kind!=="latency" || !Array.isArray(manifest?.models)) return {};
  const caseIds=Array.isArray(manifest.case_ids) ? manifest.case_ids : null;
  if(!caseIds?.length) return {};
  const protocol=createHash("sha256").update(JSON.stringify({
    datasetId:status.dataset_id,
    caseIds:[...caseIds].sort(),
    repeats:manifest.repeats_per_case??null,
    cache:0,
    runtime:status.runtime_strategy??null,
    evaluation:qualityManifest?.evaluation_schema??null,
  })).digest("hex");
  const output={};
  for(const model of models){
    const stats=metrics?.[model]?.micro ?? metrics?.[model] ?? null;
    if(!manifest.models.includes(model) || !stats) continue;
    const p50=stats.latency_p50_ms;
    const samples=stats.cases??stats.evaluated_cases??null;
    if(typeof p50!=="number" || !Number.isFinite(p50) || p50<=0 ||
       typeof samples!=="number" || samples<2)continue;
    output[model]={
      latencyVerified:true,p50Ms:p50,p95Ms:stats.latency_p95_ms??null,
      latencySamples:samples,latencyProtocol:protocol,
      latencyWorkloadCases:caseIds.length,
    };
  }
  return output;
}

async function buildCapabilities() {
  const qualityRuns = (await discoverRuns()).filter(run =>
    run.source === "suite" && run.kind === "quality" && run.status === "complete");
  const entries = await Promise.all(qualityRuns.map(async run => {
    const root = path.resolve(RESULTS_ROOT, ...run.key.split("/"));
    const status = await readJson(path.join(path.dirname(root), "suite.json"));
    if (status?.status !== "completed" || status.benchmark_scope === "smoke") return null;
    const [metrics, manifest, rows] = await Promise.all([
      readJson(path.join(root,"metrics.json")),
      readJson(path.join(root,"manifest.json")),
      readJson(path.join(root,"rows.json"), []),
    ]);
    const latencyByModel=await pairedCapabilityLatency(
      root,status,manifest,Object.keys(metrics??{}));
    return summarizeCapabilitySuite({
      key:run.key, suiteId:run.suiteId,
      datasetId:status.dataset_id ?? run.dataset,
      createdAt:status.completed_at ?? run.createdAt,
      models:run.models,
      contractSnapshot:manifest?.redactguard_contract?.snapshot_sha256 ?? null,
      evaluationSchema:manifest?.evaluation_schema ?? null,
      modelFingerprints:capabilityInputFingerprints(
        rows,Object.keys(metrics??{})),
      latencyByModel,
      providerKind:status.backend==="openai_api"?"cloud":"local",
    }, metrics);
  }));
  return {capabilities: entries.filter(Boolean)};
}

const CANONICAL_DIR = path.resolve(UI_ROOT, "../data/realistic/canonical");
const ANNOTATIONS_DIR = path.resolve(UI_ROOT, "../data/realistic/annotations");
const STRUCTURE_MARKER_RE = /^\s*<!--\s*(page|sheet|slide|embedded-image)\s*:\s*(.*?)\s*-->\s*$/;

function stripStructureMarkers(text) {
  const lines = text.split(/\r?\n/);
  return lines.filter((line) => !STRUCTURE_MARKER_RE.test(line.trim())).join("\n");
}

async function loadDocumentSpans(directory, datasetId = null, manifestDataset = null) {
  const docSpans = {};
  const sourcePath = resolveBundledDatasetSource(datasetId, manifestDataset);
  const sourceTexts = sourcePath
    ? indexBenchmarkTexts(await readJsonLines(path.resolve(UI_ROOT, "..", sourcePath)))
    : new Map();
  const observedSourceHashes = new Map();
  const embeddedCaseTexts = new Map();
  const conflictingSources = new Set();
  const sha256 = text => createHash("sha256").update(text, "utf8").digest("hex");
  try {
    const dirents = await fs.readdir(directory, { withFileTypes: true });
    for (const dirent of dirents) {
      if (!dirent.isFile() || !dirent.name.endsWith(".jsonl") || RESERVED_JSONL.has(dirent.name)) {
        continue;
      }
      const model = dirent.name.replace(".jsonl", "");
      const rows = await readJsonLines(path.join(directory, dirent.name));
      for (const row of rows) {
        const caseId = row.case?.id ?? row.case_id;
        if (!caseId) continue;
        const digest = row.score?.semantic_content_sha256;
        if (typeof digest === "string" && /^[0-9a-f]{64}$/i.test(digest)) {
          const previous = observedSourceHashes.get(caseId);
          if (previous && previous !== digest) conflictingSources.add(caseId);
          observedSourceHashes.set(caseId, digest);
        }
        // Recent runs can embed the exact inference input. Historical suites
        // use the versioned local dataset, verified against the run digest.
        if (typeof row.case?.text === "string") {
          const previous = embeddedCaseTexts.get(caseId);
          if (previous !== undefined && previous !== row.case.text) {
            conflictingSources.add(caseId);
          }
          embeddedCaseTexts.set(caseId, row.case.text);
        }
        if (!docSpans[caseId]) {
          docSpans[caseId] = {
            gold: (row.case?.gold || []).map((g) => ({
              pii_type: g.pii_type,
              value: g.value,
              start: g.start,
              end: g.end,
            })),
            models: {},
          };
        } else if ((row.case?.gold?.length || 0) > docSpans[caseId].gold.length) {
          docSpans[caseId].gold = (row.case.gold || []).map((g) => ({
            pii_type: g.pii_type,
            value: g.value,
            start: g.start,
            end: g.end,
          }));
        }

        const missed = (row.score?.false_negatives || []).map((f) => ({
          pii_type: f.pii_type,
          value: f.value,
          start: f.start,
          end: f.end,
        }));
        const overRedacted = (row.score?.false_positives || []).map((f) => ({
          pii_type: f.pii_type,
          value: f.value,
          start: f.start,
          end: f.end,
        }));
        const missedKeys = new Set(
          missed.map((m) => `${m.start}:${m.end}:${m.pii_type}:${m.value}`),
        );
        const identified = docSpans[caseId].gold.filter(
          (g) => !missedKeys.has(`${g.start}:${g.end}:${g.pii_type}:${g.value}`),
        );

        // Actual PII redactions performed by the model
        const redactions = (row.result?.findings || []).map((f) => ({
          pii_type: f.pii_type,
          value: f.value,
          start: f.start,
          end: f.end,
        }));

        docSpans[caseId].models[model] = {
          valid: row.score?.valid ?? false,
          status: row.score?.inference_status ?? (row.score?.valid ? "success" : "failed"),
          error: row.result?.error || row.score?.error || null,
          recall: row.score?.pii_recall ?? null,
          pii_recall: row.score?.pii_recall ?? null,
          precision: row.score?.precision ?? null,
          leakage: row.score?.leakage_rate ?? null,
          leakage_rate: row.score?.leakage_rate ?? null,
          identifiedCount: identified.length,
          missedCount: missed.length,
          overRedactedCount: overRedacted.length,
          redactionsCount: redactions.length,
          identified,
          missed,
          overRedacted,
          redactions,
        };
      }
    }

    // Attach canonical inference text and fallback gold annotations
    for (const caseId of Object.keys(docSpans)) {
      // 1. Exact text provenance is essential for correct PII offsets.
      // Do not confuse unavailable text with a corrupt gold annotation.
      let text = embeddedCaseTexts.get(caseId) ?? sourceTexts.get(caseId) ?? null;
      if (text === null && !sourcePath) {
        // Legacy realistic suites kept canonical Markdown separately.
        // Only use this fallback for named file cases, never synthetic IDs.
        if (/\.(?:txt|csv|xlsx|xls|docx?|pdf|pptx?|eml)$/i.test(caseId)) {
          try {
            let raw;
            try {
              raw = await fs.readFile(path.join(CANONICAL_DIR, `${caseId}.md`), "utf-8");
            } catch {
              raw = await fs.readFile(path.join(CANONICAL_DIR, caseId), "utf-8");
            }
            text = stripStructureMarkers(raw);
          } catch {
            text = null;
          }
        }
      }
      const expectedHash = observedSourceHashes.get(caseId);
      if (conflictingSources.has(caseId)) {
        docSpans[caseId].text = null;
        docSpans[caseId].textStatus = "source_conflict";
      } else if (text === null) {
        docSpans[caseId].text = null;
        docSpans[caseId].textStatus = "missing_source";
      } else if (expectedHash && sha256(text) !== expectedHash) {
        docSpans[caseId].text = null;
        docSpans[caseId].textStatus = "source_hash_mismatch";
      } else {
        docSpans[caseId].text = text;
        docSpans[caseId].textStatus = expectedHash ? "verified" : "unverified";
      }

      // 2. Fallback gold if missing or empty
      if (!docSpans[caseId].gold || docSpans[caseId].gold.length === 0) {
        try {
          const annPath = path.join(ANNOTATIONS_DIR, `${caseId}.json`);
          const ann = await readJson(annPath);
          if (ann && Array.isArray(ann.spans)) {
            docSpans[caseId].gold = ann.spans.map((s) => ({
              pii_type: s.pii_type,
              value: s.value,
              start: s.start,
              end: s.end,
            }));
          }
        } catch {
          // ignore fallback failure
        }
      }
    }
  } catch (err) {
    console.error("Error reading document spans:", err);
  }
  return docSpans;
}

async function loadRunFromSummary(summary) {
  const key = summary.key;
  const directory = path.resolve(RESULTS_ROOT, ...key.split("/"));
  const storedMetrics = await readJson(path.join(directory, "metrics.json"));
  const manifest = await readJson(path.join(directory, "manifest.json"), {});
  const storedFailures = await readJson(path.join(directory, "failures.json"));
  const partial = storedMetrics
    ? { byModel: {}, completedCasesByModel: {}, schemaByModel: {} }
    : await readPartialEvidence(directory);

  const metrics = storedMetrics ?? Object.fromEntries(
    Object.entries(partial.byModel)
      .map(([model, rows]) => [model, aggregatePartial(rows)])
      .filter(([, aggregate]) => aggregate),
  );

  const failures = storedFailures ?? Object.fromEntries(
    Object.entries(metrics).map(([model, aggregate]) => [
      model,
      aggregate?.failure_analysis ?? [],
    ]),
  );

  // A paired run only measures real speed if the parent suite explicitly
  // disabled Korgis's whole-response cache. Keep this machine-readable.
  const suiteMeta = summary.suiteId && summary.source === "suite"
    ? await readJson(path.join(RESULTS_ROOT, "suites", summary.suiteId, "suite.json"),
        await readJson(path.join(RESULTS_ROOT, "suite", summary.suiteId, "suite.json")))
    : null;

  let latency = null;
  if (summary.pairedLatencyKey) {
    const latencyDirectory = path.resolve(
      RESULTS_ROOT,
      ...summary.pairedLatencyKey.split("/"),
    );
    latency = {
      key: summary.pairedLatencyKey,
      manifest: await readJson(path.join(latencyDirectory, "manifest.json"), {}),
      metrics: await readJson(path.join(latencyDirectory, "metrics.json"), {}),
    };
  }

  const preflight = await readJson(path.join(directory, "preflight.json"), {});
  const docSpans = await loadDocumentSpans(directory, suiteMeta?.dataset_id, manifest?.dataset);
  return { summary, manifest, metrics, failures, latency, preflight, docSpans, suiteMeta };
}

async function loadRun(key) {
  const runs = await discoverRuns();
  const summary = runs.find((item) => item.key === key);
  if (!summary) return null;
  return loadRunFromSummary(summary);
}

function evidenceCases(summary, model, metrics) {
  return (
    summary.completedCasesByModel?.[model] ??
    metrics?.micro?.cases ??
    metrics?.cases ??
    summary.cases ??
    null
  );
}

async function buildOverview() {
  const runs = await discoverRuns();
  const bestByModel = new Map();

  function candidateTier(run) {
    if (!run.legacy && run.status === "complete") return 0;
    if (!run.legacy && run.status === "incomplete") return 1;
    if (run.legacy && run.status === "complete") return 2;
    return 3;
  }

  function isBetterCandidate(candidate, current) {
    if (!current) return true;
    const tierCand = candidateTier(candidate.run);
    const tierCurr = candidateTier(current.run);
    if (tierCand !== tierCurr) return tierCand < tierCurr;

    // Prefer run with higher evaluated cases coverage
    const candCases =
      candidate.metrics?.micro?.evaluated_cases ?? candidate.metrics?.cases ?? 0;
    const currCases =
      current.metrics?.micro?.evaluated_cases ?? current.metrics?.cases ?? 0;
    if (candCases !== currCases) return candCases > currCases;

    // If tier and coverage are identical, prefer the more recent run
    const timeCand = Date.parse(candidate.run.createdAt ?? "") || 0;
    const timeCurr = Date.parse(current.run.createdAt ?? "") || 0;
    return timeCand > timeCurr;
  }

  for (const run of runs) {
    if (run.kind === "latency") continue;
    const detail = await loadRunFromSummary(run);

    for (const [model, metrics] of Object.entries(detail.metrics ?? {})) {
      if (!metrics) continue;

      const candidate = {
        run,
        metrics,
        failures: detail.failures?.[model] ?? [],
        latencyMetrics: detail.latency?.metrics?.[model] ?? null,
        preflight: detail.preflight?.[model] ?? metrics?.preflight ?? null,
        docSpans: detail.docSpans,
      };
      const current = bestByModel.get(model);
      if (isBetterCandidate(candidate, current)) {
        bestByModel.set(model, candidate);
      }
    }
  }

  const modelNames = [...bestByModel.keys()].sort();
  const metrics = {};
  const failures = {};
  const latencyMetrics = {};
  const evidence = {};

  for (const model of modelNames) {
    const candidate = bestByModel.get(model);
    if (!candidate) continue;

    metrics[model] = candidate.metrics;
    failures[model] = candidate.failures;
    if (candidate.latencyMetrics) latencyMetrics[model] = candidate.latencyMetrics;

    const modelMicro = candidate.metrics?.micro ?? candidate.metrics ?? {};
    evidence[model] = {
      runKey: candidate.run.key,
      runId: candidate.run.runId,
      suiteId: candidate.run.suiteId,
      createdAt: candidate.run.createdAt,
      status: candidate.run.status,
      dataset: candidate.run.dataset,
      source: candidate.run.source,
      cases: evidenceCases(candidate.run, model, candidate.metrics),
      evaluatedCases: modelMicro.evaluated_cases ?? null,
      latencySource: candidate.latencyMetrics ? "dedicated" : "quality-run",
      evaluationSchema: candidate.run.evaluationSchema,
      contractVersion: candidate.run.contractVersion,
      legacy: candidate.run.legacy,
      contractStatus:
        modelMicro.status === "contract_failed"
          ? "failed"
          : candidate.run.legacy
            ? "legacy"
            : "passed",
      qualityAvailable: modelMicro.quality_available ?? !candidate.run.legacy,
      preflight: candidate.preflight,
    };
  }

  const statuses = Object.values(evidence);
  const datasets = [...new Set(
    statuses.map((item) => item.dataset).filter(Boolean),
  )];
  // A caseId from Healthcare must never be merged with a caseId from
  // Financial/Realistic just because the strings match. Compare document
  // evidence only within a single explicit benchmark suite.
  const mixedDocuments = !canCompareOverviewDocuments(datasets);
  const docSpans = {};
  if (!mixedDocuments) {
    for (const [model, candidate] of bestByModel.entries()) {
      // Already loaded using the candidate's own suite dataset provenance.
      const candidateDocSpans = candidate.docSpans ?? {};
      for (const [caseId, data] of Object.entries(candidateDocSpans)) {
        if (!docSpans[caseId]) {
          docSpans[caseId] = {
            gold: data.gold, text: data.text,
            textStatus: data.textStatus,
            models: {},
          };
        } else if (docSpans[caseId].text && data.text &&
                   docSpans[caseId].text !== data.text) {
          docSpans[caseId].text = null;
          docSpans[caseId].textStatus = "source_conflict";
        } else if (!docSpans[caseId].text && data.text &&
                   docSpans[caseId].textStatus !== "source_conflict") {
          docSpans[caseId].text = data.text;
          docSpans[caseId].textStatus = data.textStatus;
        }
        if ((data.gold?.length || 0) > (docSpans[caseId].gold?.length || 0)) {
          docSpans[caseId].gold = data.gold;
        }
        if (data.models[model]) docSpans[caseId].models[model] = data.models[model];
      }
    }
  }

  return {
    summary: {
      key: "__overview__",
      runId: "Unified overview",
      createdAt: runs[0]?.createdAt ?? null,
      kind: "overview",
      dataset: datasets.length === 1 ? datasets[0] : null,
      models: modelNames,
      source: "overview",
      status: statuses.some((item) => item.status === "incomplete")
        ? "mixed"
        : "complete",
      completeModels: statuses.filter((item) => item.status === "complete").length,
      partialModels: statuses.filter((item) => item.status === "incomplete").length,
      legacyModels: statuses.filter((item) => item.legacy).length,
      contractFailedModels: statuses.filter(
        (item) => item.contractStatus === "failed",
      ).length,
      sourceRuns: new Set(statuses.map((item) => item.runKey)).size,
      datasets,
      documentsRequireSingleRun: mixedDocuments,
    },
    manifest: {},
    metrics,
    failures,
    latency: { metrics: latencyMetrics },
    evidence,
    docSpans,
  };
}

function sendJson(response, status, payload) {
  response.statusCode = status;
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  response.setHeader("Cache-Control", "no-store");
  response.end(JSON.stringify(payload));
}

function resultsApi() {
  const middleware = async (request, response, next) => {
    try {
      const url = new URL(request.url, "http://localhost");

      if (url.pathname === "/api/research-presentation") {
        if(request.method!=="GET"){sendJson(response,405,{error:"GET only"});return;}
        try{
          const inventory=await readJson(path.join(RESULTS_ROOT,"research-inventory-01.json"));
          const research=selectResearchCohorts(inventory);
          const runs=await discoverRuns(), loaded=new Map(), docs=new Map();
          const fixturePins={
            healthcare:"11a17c40a5db3b1d0d24b99cb7de61acb0455484",
            ambiguous:"fb0bc0360df8cb60f4da427b4d30f567364c6ad3",
            challenge:"245efb6699ffb9e93046d3a625be675ed6250c0b",
          };
          for(const group of research.groups){
            for(const row of group.rows){
              if(!loaded.has(row.runId)){
                const run=runs.find(r=>r.runId===row.runId&&r.status==="complete"&&r.kind==="quality");
                if(!run)throw Error("Restore local run "+row.runId);
                const directory=path.resolve(RESULTS_ROOT,...run.key.split("/"));
                const manifest=await readJson(path.join(directory,"manifest.json"));
                const metrics=await readJson(path.join(directory,"metrics.json"));
                loaded.set(row.runId,{run,manifest,metrics});
              }
              const record=loaded.get(row.runId);
              verifyResearchRow(row,record.manifest,record.metrics);
              if(fixturePins[group.family]&&!docs.has(row.runId)){
                const detail=await loadRunFromSummary(record.run);
                docs.set(row.runId,detail.docSpans);
              }
            }
          }
          const fixtures=new Map();
          for(const [family,pin] of Object.entries(fixturePins)){
            const bytes=await fs.readFile(path.resolve(UI_ROOT,"../data",family,"cases.jsonl"));
            const blob=createHash("sha1").update("blob "+bytes.length+"\0").update(bytes).digest("hex");
            if(blob!==pin)throw Error("Public synthetic fixture revision changed: "+family);
            fixtures.set(family,bytes.toString("utf8").split("\n").filter(x=>x.trim()).map(JSON.parse));
          }
          const cases=[];
          for(const slot of CASE_PLAN){
            const group=research.groups.find(g=>g.family===slot.family);
            const candidates=fixtures.get(slot.family).filter(f=>f.profile===slot.profile&&
              Boolean(f.entities.length)===(slot.kind==="private")).map(f=>{
                const records=group.rows.map(r=>({model:r.model,runId:r.runId,doc:docs.get(r.runId)?.[f.id]}));
                return projectResearchCase(f,records,group.version);
              }).filter(Boolean).sort((a,b)=>b.score-a.score||a.text.length-b.text.length||a.id.localeCompare(b.id));
            if(!candidates.length)throw Error("No common verified synthetic case for "+slot.title);
            cases.push({...candidates[0],family:slot.family,title:slot.title,fixtureBlob:fixturePins[slot.family]});
          }
          sendJson(response,200,{version:1,...research,cases});
        }catch(error){sendJson(response,422,{error:error.message});}
        return;
      }

      if (url.pathname === "/api/presentation-evidence") {
        // Only a fixed public synthetic dataset and the exact reviewed quality run.
        // Never allow arbitrary run IDs, paths, or raw benchmark output here.
        if (request.method !== "GET") { sendJson(response, 405, {error:"GET only"}); return; }
        try {
          const runs = await discoverRuns();
          const run = runs.find(r => r.runId === presentationEvidence.runId && r.source === "suite" && r.status === "complete");
          if (!run) throw Error("Reviewed Hard Cases run missing locally: " + presentationEvidence.runId);
          const bytes = await fs.readFile(path.resolve(UI_ROOT, "../data/challenge/cases.jsonl"));
          const blob = createHash("sha1").update("blob "+bytes.length+"\0").update(bytes).digest("hex");
          if (blob !== "245efb6699ffb9e93046d3a625be675ed6250c0b") throw Error("Synthetic fixture revision does not match the reviewed run");
          const fixtures = bytes.toString("utf8").split("\n").filter(x=>x.trim()).map(JSON.parse);
          const detail = await loadRunFromSummary(run);
          sendJson(response, 200, projectMeasuredRun(detail, fixtures));
        } catch (error) {
          sendJson(response, 422, {error:error.message});
        }
        return;
      }

      if (url.pathname === "/api/runs") {
        sendJson(response, 200, { runs: await discoverRuns() });
        return;
      }

      if (url.pathname === "/api/capabilities") {
        sendJson(response, 200, await buildCapabilities());
        return;
      }

      if (url.pathname === "/api/overview") {
        sendJson(response, 200, await buildOverview());
        return;
      }

      if (url.pathname === "/api/run") {
        const key = url.searchParams.get("key");
        if (!key) {
          sendJson(response, 400, { error: "Missing run key" });
          return;
        }
        const run = await loadRun(key);
        if (!run) {
          sendJson(response, 404, { error: "Run not found" });
          return;
        }
        sendJson(response, 200, run);
        return;
      }

      next();
    } catch (error) {
      sendJson(response, 500, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  return {
    name: "redact-bench-results-api",
    configureServer(server) {
      server.middlewares.use(middleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware);
    },
  };
}

export default defineConfig({
  plugins: [react(), resultsApi()],
  build: { rollupOptions: { input: { main: path.resolve(UI_ROOT, 'index.html'), presentation: path.resolve(UI_ROOT, 'presentation.html') } } },
});
