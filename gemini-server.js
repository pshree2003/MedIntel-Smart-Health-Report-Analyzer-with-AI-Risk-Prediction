/* global process, Buffer */
import 'dotenv/config';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const port = Number(process.env.PORT || 3002);
const allowedOrigins = (process.env.FRONTEND_ORIGIN || 'http://localhost:5173')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);
const geminiApiKey = process.env.GEMINI_API_KEY;
// Supported and tested models for this Google AI key:
const modelNames = ['gemini-2.5-flash', 'gemini-3.8-flash', 'gemini-3.5-flash'];
const maxBodySize = 50 * 1024 * 1024;
const hasUsableGeminiKey = geminiApiKey && !geminiApiKey.startsWith('replace-') && !geminiApiKey.startsWith('your-');

const getCorsOrigin = (requestOrigin) => {
  if (!requestOrigin) return allowedOrigins[0] || '*';
  return allowedOrigins.includes('*') || allowedOrigins.includes(requestOrigin)
    ? requestOrigin
    : null;
};

const sendJson = (res, statusCode, payload, requestOrigin) => {
  const corsOrigin = getCorsOrigin(requestOrigin);
  const headers = {
    'Content-Type': 'application/json',
    'Vary': 'Origin',
    'Access-Control-Allow-Methods': 'POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type'
  };

  if (corsOrigin) headers['Access-Control-Allow-Origin'] = corsOrigin;
  res.writeHead(statusCode, headers);
  res.end(JSON.stringify(payload));
};

const readJsonBody = (req) => new Promise((resolve, reject) => {
  let body = '';
  req.setEncoding('utf8');

  req.on('data', (chunk) => {
    body += chunk;
    if (body.length > maxBodySize) {
      reject(new Error('Request payload is too large.'));
      req.destroy();
    }
  });
  req.on('end', () => {
    try {
      resolve(JSON.parse(body || '{}'));
    } catch {
      reject(new Error('Invalid JSON payload.'));
    }
  });
  req.on('error', reject);
});

const generateContent = async (contents, responseMimeType) => {
  if (!hasUsableGeminiKey) {
    throw new Error('The Gemini backend is not configured. Set GEMINI_API_KEY.');
  }

  let lastError;
  for (const model of modelNames) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 30000); // 30s timeout per model
      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(geminiApiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            contents,
            generationConfig: {
              ...(responseMimeType ? { responseMimeType } : {}),
              maxOutputTokens: 4096,  // cap output to speed up response
              temperature: 0.1        // lower temp = faster, more deterministic
            }
          })
        }
      );
      clearTimeout(timeout);

      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(payload.error?.message || `Gemini request failed with status ${response.status}.`);
      }

      const text = payload.candidates?.[0]?.content?.parts
        ?.map((part) => part.text || '')
        .join('')
        .trim();
      if (!text) throw new Error('Gemini returned an empty response.');
      return text;
    } catch (error) {
      lastError = error;
      console.warn(`${model} request failed: ${error.message}`);
    }
  }

  throw new Error(lastError?.message || 'All Gemini models failed.');
};

const endpointConfig = {
  '/api/ai/chat': { responseMimeType: null },
  '/api/ai/analyze-report': { responseMimeType: 'application/json' },
  '/api/ai/analyze-manual': { responseMimeType: 'application/json' },
  '/api/ai/discover-doctors': { responseMimeType: 'application/json' }
};

// ─── RULE-BASED FALLBACK EXTRACTOR (no AI) ──────────────────────────────────
const LAB_PATTERNS = [
  { name: 'Hemoglobin',           re: /h[ae]moglobin\s*[:\-]?\s*([\d.]+)/i,              unit: 'g/dL',       normal: '12.0–17.5', low: 12,   high: 17.5 },
  { name: 'RBC Count',            re: /rbc\s*(?:count)?\s*[:\-]?\s*([\d.]+)/i,            unit: 'million/µL', normal: '4.5–6.0',   low: 4.5,  high: 6.0 },
  { name: 'WBC Count',            re: /(?:wbc|total\s+wbc)\s*(?:count)?\s*[:\-]?\s*([\d,]+)/i, unit: 'cells/µL', normal: '4000–11000', low: 4000, high: 11000 },
  { name: 'Platelet Count',       re: /platelet\s*(?:count)?\s*[:\-]?\s*([\d,]+)/i,       unit: 'cells/µL', normal: '150000–450000', low: 150000, high: 450000 },
  { name: 'Hematocrit (PCV)',     re: /(?:hematocrit|pcv)\s*[:\-]?\s*([\d.]+)/i,          unit: '%',         normal: '36–50',     low: 36,   high: 50 },
  { name: 'MCV',                  re: /\bmcv\b\s*[:\-]?\s*([\d.]+)/i,                     unit: 'fL',        normal: '80–100',    low: 80,   high: 100 },
  { name: 'MCH',                  re: /\bmch\b\s*[:\-]?\s*([\d.]+)/i,                     unit: 'pg',        normal: '27–33',     low: 27,   high: 33 },
  { name: 'MCHC',                 re: /\bmchc\b\s*[:\-]?\s*([\d.]+)/i,                    unit: 'g/dL',      normal: '31–37',     low: 31,   high: 37 },
  { name: 'ESR',                  re: /esr\s*[:\-]?\s*([\d.]+)/i,                          unit: 'mm/hr',     normal: '0–20',      low: 0,    high: 20 },
  { name: 'Neutrophils',          re: /neutrophil\s*[:\-]?\s*([\d.]+)/i,                   unit: '%',         normal: '40–70',     low: 40,   high: 70 },
  { name: 'Lymphocytes',          re: /lymphocyte\s*[:\-]?\s*([\d.]+)/i,                   unit: '%',         normal: '20–45',     low: 20,   high: 45 },
  { name: 'Blood Glucose (Fasting)', re: /(?:fasting\s+(?:blood\s+)?glucose|fbg|fbs)\s*[:\-]?\s*([\d.]+)/i, unit: 'mg/dL', normal: '70–100', low: 70, high: 100 },
  { name: 'Blood Glucose (PP)',   re: /(?:pp\s*glucose|ppbs|post\s*prandial)\s*[:\-]?\s*([\d.]+)/i, unit: 'mg/dL', normal: '<140', low: 0, high: 140 },
  { name: 'Random Blood Glucose', re: /(?:random\s+(?:blood\s+)?glucose|rbs)\s*[:\-]?\s*([\d.]+)/i, unit: 'mg/dL', normal: '<200', low: 0, high: 200 },
  { name: 'HbA1c',                re: /(?:hba1c|a1c)\s*[:\-]?\s*([\d.]+)/i,               unit: '%',         normal: '<5.7',      low: 0,    high: 5.7 },
  { name: 'Total Cholesterol',    re: /total\s+cholesterol\s*[:\-]?\s*([\d.]+)/i,          unit: 'mg/dL',     normal: '<200',      low: 0,    high: 200 },
  { name: 'LDL Cholesterol',      re: /ldl\s*(?:cholesterol)?\s*[:\-]?\s*([\d.]+)/i,      unit: 'mg/dL',     normal: '<100',      low: 0,    high: 100 },
  { name: 'HDL Cholesterol',      re: /hdl\s*(?:cholesterol)?\s*[:\-]?\s*([\d.]+)/i,      unit: 'mg/dL',     normal: '>60',       low: 60,   high: 999 },
  { name: 'Triglycerides',        re: /triglycerides?\s*[:\-]?\s*([\d.]+)/i,              unit: 'mg/dL',     normal: '<150',      low: 0,    high: 150 },
  { name: 'SGOT (AST)',           re: /(?:sgot|ast)\s*[:\-]?\s*([\d.]+)/i,                unit: 'U/L',       normal: '10–40',     low: 10,   high: 40 },
  { name: 'SGPT (ALT)',           re: /(?:sgpt|alt)\s*[:\-]?\s*([\d.]+)/i,                unit: 'U/L',       normal: '7–56',      low: 7,    high: 56 },
  { name: 'Alkaline Phosphatase', re: /(?:alkaline\s+phosphatase|alp)\s*[:\-]?\s*([\d.]+)/i, unit: 'U/L',  normal: '44–147',    low: 44,   high: 147 },
  { name: 'Total Bilirubin',      re: /total\s+bilirubin\s*[:\-]?\s*([\d.]+)/i,           unit: 'mg/dL',     normal: '0.2–1.2',   low: 0.2,  high: 1.2 },
  { name: 'Serum Creatinine',     re: /(?:creatinine|s\.?\s*creatinine)\s*[:\-]?\s*([\d.]+)/i, unit: 'mg/dL', normal: '0.6–1.2', low: 0.6, high: 1.2 },
  { name: 'Blood Urea Nitrogen',  re: /(?:bun|urea)\s*[:\-]?\s*([\d.]+)/i,               unit: 'mg/dL',     normal: '7–25',      low: 7,    high: 25 },
  { name: 'Uric Acid',            re: /uric\s+acid\s*[:\-]?\s*([\d.]+)/i,                unit: 'mg/dL',     normal: '3.5–7.2',   low: 3.5,  high: 7.2 },
  { name: 'TSH',                  re: /tsh\s*[:\-]?\s*([\d.]+)/i,                         unit: 'µIU/mL',    normal: '0.4–4.0',   low: 0.4,  high: 4.0 },
  { name: 'T3',                   re: /\bt3\b\s*[:\-]?\s*([\d.]+)/i,                      unit: 'ng/dL',     normal: '80–200',    low: 80,   high: 200 },
  { name: 'T4',                   re: /\bt4\b\s*[:\-]?\s*([\d.]+)/i,                      unit: 'µg/dL',     normal: '5–12',      low: 5,    high: 12 },
  { name: 'Sodium',               re: /(?:sodium|na\+?)\s*[:\-]?\s*([\d.]+)/i,            unit: 'mEq/L',     normal: '135–145',   low: 135,  high: 145 },
  { name: 'Potassium',            re: /(?:potassium|k\+?)\s*[:\-]?\s*([\d.]+)/i,          unit: 'mEq/L',     normal: '3.5–5.0',   low: 3.5,  high: 5.0 },
  { name: 'Calcium',              re: /calcium\s*[:\-]?\s*([\d.]+)/i,                     unit: 'mg/dL',     normal: '8.5–10.5',  low: 8.5,  high: 10.5 },
  { name: 'Vitamin D',            re: /(?:vitamin\s+d|25-?oh-?d)\s*[:\-]?\s*([\d.]+)/i,  unit: 'ng/mL',     normal: '30–100',    low: 30,   high: 100 },
  { name: 'Vitamin B12',          re: /(?:vitamin\s+b12?|b12)\s*[:\-]?\s*([\d.]+)/i,     unit: 'pg/mL',     normal: '200–900',   low: 200,  high: 900 },
  { name: 'Ferritin',             re: /ferritin\s*[:\-]?\s*([\d.]+)/i,                    unit: 'ng/mL',     normal: '12–300',    low: 12,   high: 300 },
];

const classifyStatus = (value, low, high) => {
  const v = parseFloat(String(value).replace(/,/g, ''));
  if (isNaN(v)) return 'Not Applicable';
  const span = high - low || 1;
  if (v < low - span * 0.2) return 'Low';
  if (v < low)              return 'Slightly Low';
  if (v > high + span * 0.2) return 'High';
  if (v > high)             return 'Slightly High';
  return 'Normal';
};

const extractTextFromPdf = async (buffer) => {
  try {
    const pdfPkg = require('pdf-parse');
    if (typeof pdfPkg === 'function') {
      const data = await pdfPkg(buffer);
      return data.text || '';
    }
    if (pdfPkg?.PDFParse) {
      const parser = new pdfPkg.PDFParse({ data: buffer });
      const result = await parser.getText();
      await parser.destroy?.();
      return result?.text || '';
    }
    return '';
  } catch (e) {
    console.warn('pdf-parse fallback failed:', e.message);
    return '';
  }
};

const extractField = (text, patternsArr) => {
  for (const re of patternsArr) {
    const m = text.match(re);
    if (m && m[1]) return m[1].trim();
  }
  return null;
};

const ruleBasedExtract = async (fileBase64, mimeType) => {
  const buffer = Buffer.from(fileBase64, 'base64');
  let text = '';
  if (mimeType === 'application/pdf') text = await extractTextFromPdf(buffer);

  const patientName    = extractField(text, [/(?:patient(?:'s)?\s+name|name)\s*[:\-]?\s*([A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,3})/i, /(?:Mr\.|Mrs\.|Ms\.)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,2})/i]) || 'Unknown Patient';
  const age            = extractField(text, [/(?:age)\s*[:\-]?\s*(\d{1,3})/i, /(\d{1,3})\s*(?:yrs?|years?)/i]) || 'N/A';
  const genderRaw      = extractField(text, [/(?:sex|gender)\s*[:\-]?\s*(male|female|m|f)\b/i]) || 'N/A';
  const gender         = /^m$/i.test(genderRaw) ? 'Male' : /^f$/i.test(genderRaw) ? 'Female' : genderRaw;
  const reportDate     = extractField(text, [/(?:date|collected|reported)\s*[:\-]?\s*(\d{1,2}[\/\-\.]\d{1,2}[\/\-\.]\d{2,4})/i]) || new Date().toLocaleDateString('en-IN');
  const referredDoctor = extractField(text, [/(?:referred\s+by|doctor|dr\.)\s*[:\-]?\s*([A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,2})/i]) || 'N/A';

  const medicalValues = [];
  for (const { name, re, unit, normal, low, high } of LAB_PATTERNS) {
    const m = text.match(re);
    if (m && m[1]) {
      const value = m[1].replace(/,/g, '');
      medicalValues.push({ name, value, unit, normal, status: classifyStatus(value, low, high) });
    }
  }

  const statusScore = { Normal: 100, 'Slightly High': 72, 'Slightly Low': 72, High: 45, Low: 45, Critical: 20, 'Not Applicable': 80 };
  const healthScore = medicalValues.length
    ? Math.round(medicalValues.reduce((a, v) => a + (statusScore[v.status] ?? 80), 0) / medicalValues.length)
    : 60;

  const abnormals = medicalValues.filter(v => v.status !== 'Normal' && v.status !== 'Not Applicable');
  const summary = medicalValues.length === 0
    ? 'No recognizable lab values could be extracted. For images upload, the AI mode is required (image OCR needs Gemini). This fallback works best with PDF reports.'
    : `Rule-based extraction found ${medicalValues.length} value(s). ${abnormals.length ? `${abnormals.length} outside normal range: ${abnormals.map(v => v.name).join(', ')}.` : 'All values within normal range.'} Health score: ${healthScore}/100.`;

  return JSON.stringify({
    isGenuineReport: true,
    fakeReportWarning: '',
    analysisMode: 'laboratory',
    analysisCategory: 'Core Laboratory Reports (Rule-Based Fallback)',
    analysisSummary: summary,
    layoutType: 'rule-based extraction – no AI used',
    documentType: 'lab',
    handwrittenDetected: false,
    handwritingConfidence: 'low',
    patientName, age, gender, address: 'N/A', referredDoctor, healthScore, reportDate,
    medicalValues,
    radiologyFindings: [], measurementSummary: [], handwrittenDigitAnalysis: [], prescriptionMedications: [],
    riskFlags: abnormals.map(v => ({ category: v.name, level: v.status === 'High' || v.status === 'Low' ? 'High' : 'Moderate', description: `${v.name} is ${v.status} (${v.value} ${v.unit}). Normal: ${v.normal}.` })),
    recommendations: abnormals.length ? abnormals.slice(0, 5).map(v => `Consult your doctor about ${v.name} (${v.status}).`) : ['All checked values appear normal. Maintain a healthy lifestyle.'],
    specialistRequired: abnormals.length > 3 ? 'General Physician' : 'None',
    followUpTests: [], dietaryAdvice: 'Follow a balanced diet as advised by your physician.', exerciseRecommendation: 'Moderate activity recommended.', medicationNotes: '',
    reportSource: 'fallback-rule-based'
  });
};

const server = createServer(async (req, res) => {
  const requestOrigin = req.headers.origin;

  if (req.method === 'OPTIONS') {
    const corsOrigin = getCorsOrigin(requestOrigin);
    if (corsOrigin) res.setHeader('Access-Control-Allow-Origin', corsOrigin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'POST,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.method === 'GET' && req.url === '/health') {
    sendJson(res, 200, { ok: true, service: 'medintel-ai-backend' }, requestOrigin);
    return;
  }

  const config = endpointConfig[req.url];

  // ── Rule-based fallback route ──
  if (req.method === 'POST' && req.url === '/api/fallback/extract') {
    try {
      const payload = await readJsonBody(req);
      if (!payload.file?.data || !payload.file?.mimeType) {
        sendJson(res, 400, { ok: false, message: 'file.data and file.mimeType are required.' }, requestOrigin);
        return;
      }
      const text = await ruleBasedExtract(payload.file.data, payload.file.mimeType);
      sendJson(res, 200, { ok: true, text }, requestOrigin);
    } catch (err) {
      sendJson(res, 500, { ok: false, message: err.message }, requestOrigin);
    }
    return;
  }

  if (req.method !== 'POST' || !config) {
    sendJson(res, 404, { ok: false, message: 'Not found.' }, requestOrigin);
    return;
  }

  try {
    const payload = await readJsonBody(req);
    const prompt = typeof payload.prompt === 'string' ? payload.prompt.trim() : '';
    if (!prompt) {
      sendJson(res, 400, { ok: false, message: 'A prompt is required.' }, requestOrigin);
      return;
    }

    const parts = [{ text: prompt }];
    if (payload.file) {
      const { data, mimeType } = payload.file;
      if (typeof data !== 'string' || !data || typeof mimeType !== 'string' || !mimeType) {
        sendJson(res, 400, { ok: false, message: 'A valid file payload is required.' }, requestOrigin);
        return;
      }
      parts.push({ inline_data: { data, mime_type: mimeType } });
    }

    const text = await generateContent([{ parts }], config.responseMimeType);
    sendJson(res, 200, { ok: true, text }, requestOrigin);
  } catch (error) {
    console.error('Gemini API error:', error.message);
    const isBadRequest = error.message.includes('payload') || error.message.includes('prompt') || error.message.includes('file');
    const isConfigurationError = !hasUsableGeminiKey || /api key|backend is not configured|authentication|permission/i.test(error.message);
    const statusCode = isBadRequest ? 400 : isConfigurationError ? 503 : 502;
    sendJson(res, statusCode, {
      ok: false,
      message: isBadRequest
        ? error.message
        : isConfigurationError
          ? 'The AI backend is not configured correctly. Set a valid GEMINI_API_KEY on the server.'
          : 'The AI service is temporarily unavailable. Please try again.'
    }, requestOrigin);
  }
});

server.listen(port, () => {
  console.log(`Gemini API server running at http://localhost:${port}`);
  console.log(`Allowed frontend origins: ${allowedOrigins.join(', ')}`);
});
