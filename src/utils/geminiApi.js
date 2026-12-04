const defaultProductionApiBaseUrl = 'https://medintel-ai-backend.onrender.com';
const configuredApiBaseUrl = import.meta.env.VITE_API_BASE_URL;
const apiBaseUrl = (
  configuredApiBaseUrl
  || (import.meta.env.DEV ? '' : defaultProductionApiBaseUrl)
).replace(/\/$/, '');

export const requestGemini = async (path, payload) => {
  try {
    const response = await fetch(`${apiBaseUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });

    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.ok) {
      if (response.status === 404) {
        throw new Error('The configured AI backend endpoint was not found. Check VITE_API_BASE_URL.');
      }
      throw new Error(result.message || 'The AI service is temporarily unavailable.');
    }

    return result.text;
  } catch (error) {
    if (error instanceof TypeError) {
      throw new Error('The AI service is not connected. Please configure the public backend URL.');
    }
    throw error;
  }
};

/**
 * Rule-based fallback: extracts lab values from PDF without using AI.
 * Calls /api/fallback/extract on the same backend.
 */
export const requestFallbackExtract = async (fileData, mimeType) => {
  try {
    const response = await fetch(`${apiBaseUrl}/api/fallback/extract`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ file: { data: fileData, mimeType } })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.ok) {
      throw new Error(result.message || 'Fallback extractor failed.');
    }
    return result.text;
  } catch (error) {
    throw new Error('Fallback extraction also failed: ' + (error.message || 'Unknown error'));
  }
};
