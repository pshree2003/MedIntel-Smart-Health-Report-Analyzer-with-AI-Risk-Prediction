/**
 * MedIntel AI – Rule-Based Fallback Report Extractor (No AI Required)
 * Uses pdf-parse for PDFs and regex pattern matching for all text.
 * Returns the EXACT same JSON schema as the Gemini AI endpoint.
 */

/* global process, Buffer */
import 'dotenv/config';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const port = Number(process.env.FALLBACK_PORT || 3003);

// ─── CORS ────────────────────────────────────────────────────────────────────
const allowedOrigins = (process.env.FRONTEND_ORIGIN || 'http://localhost:5173')
  .split(',').map(o => o.trim()).filter(Boolean);

const getCorsOrigin = (req) => {
  const origin = req.headers.origin;
  if (!origin) return allowedOrigins[0] || '*';
  return allowedOrigins.includes('*') || allowedOrigins.includes(origin) ? origin : null;
};

const setCors = (res, req) => {
  const o = getCorsOrigin(req);
  if (o) res.setHeader('Access-Control-Allow-Origin', o);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
};

const sendJson = (res, req, code, body) => {
  setCors(res, req);
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
};

// ─── Body reader ─────────────────────────────────────────────────────────────
const readBody = (req) => new Promise((resolve, reject) => {
  const chunks = [];
  req.on('data', c => chunks.push(c));
  req.on('end', () => {
    try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
    catch { reject(new Error('Invalid JSON')); }
  });
  req.on('error', reject);
});

// ─── MEDICAL REGEX PATTERNS ──────────────────────────────────────────────────
const PATTERNS = {
  // Patient info
  patientName: [
    /(?:patient(?:'s)?\s+name|name)\s*[:\-]?\s*([A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,3})/i,
    /(?:Mr\.|Mrs\.|Ms\.|Dr\.)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,3})/i,
  ],
  age: [
    /(?:age|dob|date\s+of\s+birth)\s*[:\-]?\s*(\d{1,3})\s*(?:yrs?|years?)?/i,
    /(\d{1,3})\s*(?:yrs?|years?)\s*(?:old|\/)/i,
  ],
  gender: [/(?:sex|gender)\s*[:\-]?\s*(male|female|m|f)\b/i],
  reportDate: [
    /(?:date|collected|reported|test\s+date)\s*[:\-]?\s*(\d{1,2}[\/\-\.]\d{1,2}[\/\-\.]\d{2,4})/i,
    /(\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{2,4})/i,
  ],
  referredDoctor: [
    /(?:referred\s+by|doctor|physician|consultant|dr\.)\s*[:\-]?\s*([A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,2})/i,
  ],
  address: [
    /(?:address|addr)\s*[:\-]?\s*(.{10,80})/i,
  ],

  // ── Lab values: name + number + optional unit ─────────────────────────────
  labValues: [
    // Haematology
    { name: 'Hemoglobin',         re: /h[ae]moglobin\s*[:\-]?\s*([\d.]+)\s*(g\/?dl|g%)?/i, unit: 'g/dL', normal: '12.0–17.5 g/dL' },
    { name: 'RBC Count',          re: /rbc\s*(?:count)?\s*[:\-]?\s*([\d.]+)\s*(million\/[uμ]l)?/i, unit: 'million/µL', normal: '4.5–6.0 million/µL' },
    { name: 'WBC Count',          re: /(?:wbc|leuco?cyte|total\s+wbc)\s*(?:count)?\s*[:\-]?\s*([\d,]+)\s*([\/\d]*cells?\/[uμ]l)?/i, unit: 'cells/µL', normal: '4,000–11,000 cells/µL' },
    { name: 'Platelet Count',     re: /platelet\s*(?:count)?\s*[:\-]?\s*([\d,]+)\s*([\/\d]*cells?\/[uμ]l)?/i, unit: 'cells/µL', normal: '1,50,000–4,50,000 cells/µL' },
    { name: 'Hematocrit (PCV)',   re: /(?:hematocrit|pcv|packed\s+cell)\s*[:\-]?\s*([\d.]+)\s*(%)?/i, unit: '%', normal: '36–50%' },
    { name: 'MCV',                re: /\bmcv\b\s*[:\-]?\s*([\d.]+)\s*(fl)?/i, unit: 'fL', normal: '80–100 fL' },
    { name: 'MCH',                re: /\bmch\b\s*[:\-]?\s*([\d.]+)\s*(pg)?/i, unit: 'pg', normal: '27–33 pg' },
    { name: 'MCHC',               re: /\bmchc\b\s*[:\-]?\s*([\d.]+)\s*(g\/?dl)?/i, unit: 'g/dL', normal: '31–37 g/dL' },
    { name: 'Neutrophils',        re: /neutrophil\s*[:\-]?\s*([\d.]+)\s*(%)?/i, unit: '%', normal: '40–70%' },
    { name: 'Lymphocytes',        re: /lymphocyte\s*[:\-]?\s*([\d.]+)\s*(%)?/i, unit: '%', normal: '20–45%' },
    { name: 'Eosinophils',        re: /eosinophil\s*[:\-]?\s*([\d.]+)\s*(%)?/i, unit: '%', normal: '1–6%' },
    { name: 'Monocytes',          re: /monocyte\s*[:\-]?\s*([\d.]+)\s*(%)?/i, unit: '%', normal: '2–10%' },
    { name: 'Basophils',          re: /basophil\s*[:\-]?\s*([\d.]+)\s*(%)?/i, unit: '%', normal: '0–1%' },
    { name: 'ESR',                re: /esr\s*[:\-]?\s*([\d.]+)\s*(mm\/hr)?/i, unit: 'mm/hr', normal: 'M: 0–15, F: 0–20 mm/hr' },

    // Glucose & Diabetes
    { name: 'Blood Glucose (Fasting)', re: /(?:fasting\s+(?:blood\s+)?glucose|fbg|fbs)\s*[:\-]?\s*([\d.]+)\s*(mg\/?dl)?/i, unit: 'mg/dL', normal: '70–100 mg/dL' },
    { name: 'Blood Glucose (PP)',      re: /(?:pp\s*(?:blood\s+)?glucose|ppbs|post\s*prandial)\s*[:\-]?\s*([\d.]+)\s*(mg\/?dl)?/i, unit: 'mg/dL', normal: '<140 mg/dL' },
    { name: 'Random Blood Glucose',    re: /(?:random\s+(?:blood\s+)?glucose|rbs)\s*[:\-]?\s*([\d.]+)\s*(mg\/?dl)?/i, unit: 'mg/dL', normal: '<200 mg/dL' },
    { name: 'HbA1c',               re: /(?:hba1c|glycated\s+hemoglobin|a1c)\s*[:\-]?\s*([\d.]+)\s*(%)?/i, unit: '%', normal: '<5.7%' },

    // Lipid Profile
    { name: 'Total Cholesterol',   re: /total\s+cholesterol\s*[:\-]?\s*([\d.]+)\s*(mg\/?dl)?/i, unit: 'mg/dL', normal: '<200 mg/dL' },
    { name: 'LDL Cholesterol',     re: /ldl\s*(?:cholesterol)?\s*[:\-]?\s*([\d.]+)\s*(mg\/?dl)?/i, unit: 'mg/dL', normal: '<100 mg/dL' },
    { name: 'HDL Cholesterol',     re: /hdl\s*(?:cholesterol)?\s*[:\-]?\s*([\d.]+)\s*(mg\/?dl)?/i, unit: 'mg/dL', normal: '>60 mg/dL' },
    { name: 'Triglycerides',       re: /triglycerides?\s*[:\-]?\s*([\d.]+)\s*(mg\/?dl)?/i, unit: 'mg/dL', normal: '<150 mg/dL' },
    { name: 'VLDL',                re: /vldl\s*[:\-]?\s*([\d.]+)\s*(mg\/?dl)?/i, unit: 'mg/dL', normal: '2–30 mg/dL' },

    // Liver Function
    { name: 'SGOT (AST)',          re: /(?:sgot|ast|aspartate)\s*[:\-]?\s*([\d.]+)\s*(u\/l|iu\/l)?/i, unit: 'U/L', normal: '10–40 U/L' },
    { name: 'SGPT (ALT)',          re: /(?:sgpt|alt|alanine)\s*[:\-]?\s*([\d.]+)\s*(u\/l|iu\/l)?/i, unit: 'U/L', normal: '7–56 U/L' },
    { name: 'Alkaline Phosphatase',re: /(?:alkaline\s+phosphatase|alp|alkp)\s*[:\-]?\s*([\d.]+)\s*(u\/l|iu\/l)?/i, unit: 'U/L', normal: '44–147 U/L' },
    { name: 'Total Bilirubin',     re: /total\s+bilirubin\s*[:\-]?\s*([\d.]+)\s*(mg\/?dl)?/i, unit: 'mg/dL', normal: '0.2–1.2 mg/dL' },
    { name: 'Direct Bilirubin',    re: /direct\s+bilirubin\s*[:\-]?\s*([\d.]+)\s*(mg\/?dl)?/i, unit: 'mg/dL', normal: '0–0.3 mg/dL' },
    { name: 'Indirect Bilirubin',  re: /indirect\s+bilirubin\s*[:\-]?\s*([\d.]+)\s*(mg\/?dl)?/i, unit: 'mg/dL', normal: '0.2–0.9 mg/dL' },
    { name: 'Total Protein',       re: /total\s+protein\s*[:\-]?\s*([\d.]+)\s*(g\/?dl)?/i, unit: 'g/dL', normal: '6–8 g/dL' },
    { name: 'Albumin',             re: /albumin\s*[:\-]?\s*([\d.]+)\s*(g\/?dl)?/i, unit: 'g/dL', normal: '3.5–5.0 g/dL' },
    { name: 'Globulin',            re: /globulin\s*[:\-]?\s*([\d.]+)\s*(g\/?dl)?/i, unit: 'g/dL', normal: '2.0–3.5 g/dL' },

    // Kidney Function
    { name: 'Blood Urea Nitrogen', re: /(?:bun|blood\s+urea\s+nitrogen|urea)\s*[:\-]?\s*([\d.]+)\s*(mg\/?dl)?/i, unit: 'mg/dL', normal: '7–25 mg/dL' },
    { name: 'Serum Creatinine',    re: /(?:creatinine|s\.?\s*creatinine)\s*[:\-]?\s*([\d.]+)\s*(mg\/?dl)?/i, unit: 'mg/dL', normal: '0.6–1.2 mg/dL' },
    { name: 'Uric Acid',           re: /uric\s+acid\s*[:\-]?\s*([\d.]+)\s*(mg\/?dl)?/i, unit: 'mg/dL', normal: '3.5–7.2 mg/dL' },
    { name: 'eGFR',                re: /egfr\s*[:\-]?\s*([\d.]+)/i, unit: 'mL/min/1.73m²', normal: '>60 mL/min/1.73m²' },

    // Thyroid
    { name: 'TSH',                 re: /(?:tsh|thyroid\s+stimulating)\s*[:\-]?\s*([\d.]+)\s*([uμ]iu\/ml)?/i, unit: 'µIU/mL', normal: '0.4–4.0 µIU/mL' },
    { name: 'T3',                  re: /\bt3\b\s*[:\-]?\s*([\d.]+)\s*(ng\/?dl)?/i, unit: 'ng/dL', normal: '80–200 ng/dL' },
    { name: 'T4',                  re: /\bt4\b\s*[:\-]?\s*([\d.]+)\s*([uμ]g\/?dl)?/i, unit: 'µg/dL', normal: '5–12 µg/dL' },
    { name: 'Free T3',             re: /free\s+t3\s*[:\-]?\s*([\d.]+)\s*(pg\/?ml)?/i, unit: 'pg/mL', normal: '2.3–4.2 pg/mL' },
    { name: 'Free T4',             re: /free\s+t4\s*[:\-]?\s*([\d.]+)\s*(ng\/?dl)?/i, unit: 'ng/dL', normal: '0.8–1.8 ng/dL' },

    // Electrolytes
    { name: 'Sodium',              re: /(?:sodium|na\+?)\s*[:\-]?\s*([\d.]+)\s*(meq\/l|mmol\/l)?/i, unit: 'mEq/L', normal: '135–145 mEq/L' },
    { name: 'Potassium',           re: /(?:potassium|k\+?)\s*[:\-]?\s*([\d.]+)\s*(meq\/l|mmol\/l)?/i, unit: 'mEq/L', normal: '3.5–5.0 mEq/L' },
    { name: 'Chloride',            re: /chloride\s*[:\-]?\s*([\d.]+)\s*(meq\/l|mmol\/l)?/i, unit: 'mEq/L', normal: '96–106 mEq/L' },
    { name: 'Calcium',             re: /(?:calcium|ca\+?2?)\s*[:\-]?\s*([\d.]+)\s*(mg\/?dl)?/i, unit: 'mg/dL', normal: '8.5–10.5 mg/dL' },
    { name: 'Phosphorus',          re: /phosphorus\s*[:\-]?\s*([\d.]+)\s*(mg\/?dl)?/i, unit: 'mg/dL', normal: '2.5–4.5 mg/dL' },
    { name: 'Magnesium',           re: /magnesium\s*[:\-]?\s*([\d.]+)\s*(mg\/?dl)?/i, unit: 'mg/dL', normal: '1.7–2.2 mg/dL' },

    // Vitamins
    { name: 'Vitamin D',           re: /(?:vitamin\s+d|vit\.?\s+d|25-?oh-?d)\s*[:\-]?\s*([\d.]+)\s*(ng\/?ml)?/i, unit: 'ng/mL', normal: '30–100 ng/mL' },
    { name: 'Vitamin B12',         re: /(?:vitamin\s+b12?|vit\.?\s+b12?|cobalamin)\s*[:\-]?\s*([\d.]+)\s*(pg\/?ml)?/i, unit: 'pg/mL', normal: '200–900 pg/mL' },
    { name: 'Ferritin',            re: /ferritin\s*[:\-]?\s*([\d.]+)\s*(ng\/?ml)?/i, unit: 'ng/mL', normal: '12–300 ng/mL' },
    { name: 'Serum Iron',          re: /(?:serum\s+iron|s\.?\s*iron)\s*[:\-]?\s*([\d.]+)\s*([uμ]g\/?dl)?/i, unit: 'µg/dL', normal: '60–170 µg/dL' },
  ]
};

// ─── STATUS CLASSIFIER ───────────────────────────────────────────────────────
const normalRanges = {
  'Hemoglobin':              { low: 12.0, high: 17.5 },
  'RBC Count':               { low: 4.5,  high: 6.0 },
  'WBC Count':               { low: 4000, high: 11000 },
  'Platelet Count':          { low: 150000, high: 450000 },
  'Hematocrit (PCV)':        { low: 36, high: 50 },
  'MCV':                     { low: 80, high: 100 },
  'MCH':                     { low: 27, high: 33 },
  'MCHC':                    { low: 31, high: 37 },
  'ESR':                     { low: 0, high: 20 },
  'Blood Glucose (Fasting)': { low: 70, high: 100 },
  'Blood Glucose (PP)':      { low: 0,  high: 140 },
  'Random Blood Glucose':    { low: 0,  high: 200 },
  'HbA1c':                   { low: 0,  high: 5.7 },
  'Total Cholesterol':       { low: 0,  high: 200 },
  'LDL Cholesterol':         { low: 0,  high: 100 },
  'HDL Cholesterol':         { low: 60, high: 999 },
  'Triglycerides':           { low: 0,  high: 150 },
  'SGOT (AST)':              { low: 10, high: 40 },
  'SGPT (ALT)':              { low: 7,  high: 56 },
  'Total Bilirubin':         { low: 0.2, high: 1.2 },
  'Blood Urea Nitrogen':     { low: 7,  high: 25 },
  'Serum Creatinine':        { low: 0.6, high: 1.2 },
  'Uric Acid':               { low: 3.5, high: 7.2 },
  'TSH':                     { low: 0.4, high: 4.0 },
  'Sodium':                  { low: 135, high: 145 },
  'Potassium':               { low: 3.5, high: 5.0 },
  'Calcium':                 { low: 8.5, high: 10.5 },
  'Vitamin D':               { low: 30, high: 100 },
  'Vitamin B12':             { low: 200, high: 900 },
};

const classifyStatus = (name, value) => {
  const v = parseFloat(String(value).replace(/,/g, ''));
  if (isNaN(v)) return 'Not Applicable';
  const range = normalRanges[name];
  if (!range) return 'Normal';
  const { low, high } = range;
  const span = high - low;
  if (v < low - span * 0.2)  return 'Low';
  if (v < low)               return 'Slightly Low';
  if (v > high + span * 0.2) return 'High';
  if (v > high)              return 'Slightly High';
  return 'Normal';
};

// ─── HEALTH SCORE ────────────────────────────────────────────────────────────
const computeHealthScore = (medicalValues) => {
  if (!medicalValues.length) return 60;
  const statusScore = { Normal: 100, 'Slightly High': 72, 'Slightly Low': 72, High: 45, Low: 45, Critical: 20, 'Not Applicable': 80 };
  const scores = medicalValues.map(v => statusScore[v.status] ?? 80);
  return Math.round(scores.reduce((a, b) => a + b, 0) / scores.length);
};

// ─── EXTRACT TEXT FROM PDF ───────────────────────────────────────────────────
const extractTextFromPdf = async (buffer) => {
  try {
    const pdfParse = require('pdf-parse');
    const data = await pdfParse(buffer);
    return data.text || '';
  } catch (e) {
    console.warn('pdf-parse not available or failed:', e.message);
    return '';
  }
};

// ─── MAIN EXTRACTION ─────────────────────────────────────────────────────────
const extractField = (text, patternsArr) => {
  for (const re of patternsArr) {
    const m = text.match(re);
    if (m && m[1]) return m[1].trim();
  }
  return null;
};

const extractReport = async (fileBase64, mimeType) => {
  const buffer = Buffer.from(fileBase64, 'base64');
  let text = '';

  if (mimeType === 'application/pdf' || mimeType === 'application/octet-stream') {
    text = await extractTextFromPdf(buffer);
  } else {
    // For images – we cannot OCR without Python/Tesseract, so return a template
    text = '';
  }

  // ── Patient info ──
  const patientName   = extractField(text, PATTERNS.patientName)   || 'Unknown Patient';
  const age           = extractField(text, PATTERNS.age)           || 'N/A';
  const genderRaw     = extractField(text, PATTERNS.gender)        || 'N/A';
  const gender        = /^m$/i.test(genderRaw) ? 'Male' : /^f$/i.test(genderRaw) ? 'Female' : genderRaw;
  const reportDate    = extractField(text, PATTERNS.reportDate)    || new Date().toLocaleDateString('en-IN');
  const referredDoctor= extractField(text, PATTERNS.referredDoctor)|| 'N/A';
  const address       = extractField(text, PATTERNS.address)       || 'N/A';

  // ── Lab values ──
  const medicalValues = [];
  for (const { name, re, unit, normal } of PATTERNS.labValues) {
    const m = text.match(re);
    if (m && m[1]) {
      const value = m[1].replace(/,/g, '');
      const status = classifyStatus(name, value);
      medicalValues.push({ name, value, unit, normal, status });
    }
  }

  const healthScore = computeHealthScore(medicalValues);

  // ── Summary ──
  const abnormals = medicalValues.filter(v => v.status !== 'Normal' && v.status !== 'Not Applicable');
  const summary = medicalValues.length === 0
    ? 'No recognizable lab values could be extracted from this document. The document may be an image — image OCR requires the AI mode.'
    : `Extracted ${medicalValues.length} lab value(s) using rule-based analysis. ${
        abnormals.length
          ? `${abnormals.length} value(s) outside normal range: ${abnormals.map(v => v.name).join(', ')}.`
          : 'All extracted values appear within normal reference ranges.'
      } Health score estimated at ${healthScore}/100.`;

  return {
    isGenuineReport: medicalValues.length > 0 || text.length > 100,
    fakeReportWarning: '',
    analysisMode: 'laboratory',
    analysisCategory: 'Core Laboratory Reports',
    analysisSummary: summary,
    layoutType: 'rule-based extraction (no AI)',
    documentType: mimeType === 'application/pdf' ? 'lab' : 'unknown',
    handwrittenDetected: false,
    handwritingConfidence: 'low',
    patientName,
    age,
    gender,
    address,
    referredDoctor,
    healthScore,
    reportDate,
    medicalValues,
    radiologyFindings: [],
    measurementSummary: [],
    handwrittenDigitAnalysis: [],
    prescriptionMedications: [],
    riskFlags: abnormals.map(v => ({
      category: v.name,
      level: v.status === 'High' || v.status === 'Low' ? 'High' : 'Moderate',
      description: `${v.name} is ${v.status.toLowerCase()} (${v.value} ${v.unit}). Normal: ${v.normal}.`
    })),
    recommendations: abnormals.length
      ? abnormals.slice(0, 5).map(v => `Consult your doctor about ${v.name} (${v.status}).`)
      : ['All checked values appear normal. Maintain a healthy lifestyle.'],
    specialistRequired: abnormals.length > 3 ? 'General Physician' : 'None required',
    followUpTests: [],
    dietaryAdvice: 'Follow a balanced diet as advised by your physician.',
    exerciseRecommendation: 'Moderate activity recommended.',
    medicationNotes: '',
    reportSource: 'fallback-rule-based'
  };
};

// ─── HTTP SERVER ─────────────────────────────────────────────────────────────
const server = createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    setCors(res, req);
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.method !== 'POST' || req.url !== '/api/fallback/extract') {
    sendJson(res, req, 404, { ok: false, message: 'Not found.' });
    return;
  }

  try {
    const body = await readBody(req);
    const { file } = body;

    if (!file?.data || !file?.mimeType) {
      sendJson(res, req, 400, { ok: false, message: 'file.data and file.mimeType are required.' });
      return;
    }

    const report = await extractReport(file.data, file.mimeType);
    sendJson(res, req, 200, { ok: true, text: JSON.stringify(report) });
  } catch (err) {
    console.error('Fallback extractor error:', err.message);
    sendJson(res, req, 500, { ok: false, message: err.message });
  }
});

server.listen(port, () => {
  console.log(`🔬 MedIntel Fallback Extractor running at http://localhost:${port}`);
  console.log(`   Endpoint: POST /api/fallback/extract`);
});
